/**
 * Sales attribution: the setup, not the complaint.
 *
 * Until now the diagnosis engine could say "conversions were not measured"
 * and stop there, which is a true statement and a useless product. Nothing
 * downstream works without this: with no conversions, a bid cannot be priced
 * from what a click returned, cost per order cannot be compared to
 * contribution, and every recommendation falls back to an assumption. Sales
 * attribution is the input that turns the whole system from opinion into
 * measurement.
 *
 * So this generates the actual artifacts — the pixel snippet, the purchase
 * event, the URL parameter template, the capture code that carries ad IDs into
 * the order, the server-side payload, and a verification procedure that fails
 * loudly. Every string is built from a checked `PlatformFact`, never from
 * memory, because a wrong SDK URL or a mis-scaled amount fails silently: the
 * page loads, nothing errors, and no sale is ever recorded.
 *
 * Three rules it will not bend on:
 *
 * 1. **The API key never reaches the browser.** The server-side snippet reads
 *    it from the environment and the UI shows a placeholder.
 * 2. **Raw email and phone never leave the shop.** The API takes
 *    `email_sha256`; the snippet hashes, and says why.
 * 3. **Money is an integer in minor units.** The published example sends 2599
 *    for USD 25.99. Sending 25.99 under-reports revenue a hundredfold and
 *    makes a profitable campaign look dead.
 */

import {
  ATTRIBUTION_IDENTIFIERS,
  ATTRIBUTION_WINDOW_NOT_PUBLISHED,
  CAPI_USER_FIELDS_ARE_HASHED,
  CAPI_TIMESTAMP_WINDOW,
  CONVERSIONS_API_ENDPOINT,
  EVENT_AMOUNT_IS_MINOR_UNITS,
  EVENT_DEDUPLICATION_KEY,
  PIXEL_GLOBAL,
  PIXEL_SDK_URL,
  PURCHASE_EVENT,
  QUERY_PARAM_TEMPLATE_VALUES,
  STANDARD_CONVERSION_EVENTS,
} from "@/lib/platform/openai-ads-facts";

/** Where a step is carried out. Determines who the instruction is written for. */
export type Surface = "ads_manager" | "site_head" | "thank_you_page" | "server" | "ad_url";

export type SetupStep = {
  id: string;
  /** What the client is trying to achieve, in their words. */
  title: string;
  surface: Surface;
  /** Exactly where to put it, phrased for their shop platform. */
  whereToPaste: string | null;
  /** Why this step exists — what breaks without it. */
  why: string;
  /** Paste-ready, or null when the step is a decision rather than code. */
  code: string | null;
  language: "html" | "js" | "bash" | "text" | null;
  /** How to prove it worked. Never "it should now be working". */
  verify: string;
  /** The specific way this step fails silently. */
  failsSilentlyWhen: string;
  /** True when the step must be done before a conversion campaign can run. */
  blocking: boolean;
  source: string;
};

export type AttributionPlan = {
  pixelIdKnown: boolean;
  steps: SetupStep[];
  /** Standard events available as an optimisation goal. */
  standardEvents: readonly string[];
  /** Stated plainly because a guess here silently mis-attributes revenue. */
  caveats: string[];
};

export type AttributionInput = {
  /** From Ads Manager. A placeholder is used when absent, and flagged. */
  pixelId?: string | undefined;
  /** Where the ad sends people, so the URL template can be shown complete. */
  landingUrl?: string | undefined;
  currency?: string | undefined;
  /** Platform where the store runs, only to phrase the "where to paste" line. */
  platform?: "shopify" | "woocommerce" | "custom" | undefined;
  /**
   * How the tags get onto the site. Most shops already run Google Tag Manager
   * and their marketing team cannot edit theme code, so GTM is the default:
   * it needs no developer, no deploy, and it can be rolled back by unpublishing
   * a version.
   */
  installVia?: InstallMethod | undefined;
};

/** Where the tags live. */
export type InstallMethod = "gtm" | "theme_code";

const PLACEHOLDER = "<YOUR-PIXEL-ID>";

/**
 * The URL parameter template for the ad.
 *
 * `oppref` is the one that matters: the pixel reads it from the landing URL to
 * tie the sale back to the click. The three ID macros are what let an order
 * export be joined to a campaign, ad group and ad by ID rather than by name —
 * names change, IDs do not.
 */
export function queryParameterTemplate(): string {
  const macros = QUERY_PARAM_TEMPLATE_VALUES.value;
  return macros
    .filter((m) => m !== "ad_account_id")
    .map((m) => `qk_${m}={${m}}`)
    .join("&");
}

export function landingUrlWithTemplate(landingUrl: string): string {
  const joiner = landingUrl.includes("?") ? "&" : "?";
  return `${landingUrl}${joiner}${queryParameterTemplate()}`;
}

function pixelSnippet(pixelId: string): string {
  return `<script>
  (function (w, d, s, u) {
    if (w.${PIXEL_GLOBAL.value}) return;
    var q = function () { q.q.push(arguments); };
    q.q = [];
    w.${PIXEL_GLOBAL.value} = q;
    var js = d.createElement(s);
    js.async = true;
    js.src = u;
    var f = d.getElementsByTagName(s)[0];
    f.parentNode.insertBefore(js, f);
  })(window, document, "script", "${PIXEL_SDK_URL.value}");

  ${PIXEL_GLOBAL.value}("init", { pixelId: "${pixelId}" });
</script>`;
}

/**
 * Capture the ad identifiers on arrival and keep them until checkout.
 *
 * Without this the sale is attributable only through `oppref`, which the pixel
 * handles for itself. With it, the order record carries the campaign, ad group
 * and ad IDs, so revenue can be joined back per ad group from an ordinary
 * order export — no pixel, no API, no platform integration required. That is
 * the path that keeps working when tracking breaks, and it is the only one
 * that survives a client changing shop platforms.
 */
function captureSnippetGtm(): string {
  const p = ATTRIBUTION_IDENTIFIERS.value;
  return `<script>
  // GTM Custom HTML tag, All Pages, fires after the pixel tag.
  // Writes the ad identifiers to a first-party cookie so they survive the
  // jump to a checkout on another domain -- which sessionStorage does not.
  (function () {
    var keys = ["qk_campaign_id", "qk_ad_group_id", "qk_ad_id", "${p.urlParam}"];
    var url = new URLSearchParams(window.location.search);
    var found = {};
    keys.forEach(function (k) { var v = url.get(k); if (v) found[k] = v; });
    if (!Object.keys(found).length) return;

    // 30 days. Not an attribution window -- OpenAI publishes none. It is how
    // long this browser remembers which ad it arrived from, and you can shorten
    // it freely.
    var d = new Date();
    d.setTime(d.getTime() + 30 * 24 * 60 * 60 * 1000);
    document.cookie = "qk_attr=" + encodeURIComponent(JSON.stringify(found)) +
      ";expires=" + d.toUTCString() + ";path=/;SameSite=Lax";
  })();
</script>`;
}

function captureSnippet(): string {
  const p = ATTRIBUTION_IDENTIFIERS.value;
  return `<script>
  // Keep the ad identifiers from the landing URL until the order is placed.
  // sessionStorage, not a third-party cookie: this is first-party data the
  // shop already holds about its own visit.
  (function () {
    var keep = ["qk_campaign_id", "qk_ad_group_id", "qk_ad_id", "${p.urlParam}"];
    var url = new URLSearchParams(window.location.search);
    keep.forEach(function (k) {
      var v = url.get(k);
      if (v) {
        try { sessionStorage.setItem(k, v); } catch (e) { /* private mode */ }
      }
    });
  })();

  // Read them back at checkout and attach to the order. On Shopify these
  // become cart attributes and appear as columns in the orders export.
  function qwickAttribution() {
    var out = {};
    ["qk_campaign_id", "qk_ad_group_id", "qk_ad_id", "${p.urlParam}"].forEach(function (k) {
      try { var v = sessionStorage.getItem(k); if (v) out[k] = v; } catch (e) {}
    });
    return out;
  }
</script>`;
}

function purchaseEventSnippetGtm(currency: string): string {
  return `<script>
  // GTM Custom HTML tag. Values come from Data Layer Variables you define in
  // GTM (Variables -> New -> Data Layer Variable), so nothing is hard-coded.
  // amount is an INTEGER in minor units: ${currency} 25.99 is 2599, not 25.99.
  (function () {
    var total = {{DLV - order total}};       // e.g. ecommerce.value
    var orderId = {{DLV - order id}};        // e.g. ecommerce.transaction_id
    if (!orderId) return;                    // never fire without a key to dedupe on

    ${PIXEL_GLOBAL.value}("measure", "${PURCHASE_EVENT.value}", {
      type: "contents",
      amount: Math.round(Number(total) * 100),
      currency: "${currency}",
    }, {
      ${EVENT_DEDUPLICATION_KEY.value.pixel}: String(orderId),
    });
  })();
</script>`;
}

function purchaseEventSnippet(currency: string): string {
  return `<script>
  // Fire ONE event per order, on the confirmation page only.
  // amount is an INTEGER in minor units: ${currency} 25.99 is 2599, not 25.99.
  // orderId doubles as the deduplication key -- the same string must be the
  // API's "id" if you also send this order server-side, or it counts twice.
  ${PIXEL_GLOBAL.value}("measure", "${PURCHASE_EVENT.value}", {
    type: "contents",
    amount: Math.round(orderTotal * 100),
    currency: "${currency}",
    contents: lineItems.map(function (li) {
      return { id: li.sku, name: li.title, content_type: "product", quantity: li.quantity };
    }),
  }, {
    ${EVENT_DEDUPLICATION_KEY.value.pixel}: orderId,
  });
</script>`;
}

function serverSnippet(pixelId: string, currency: string): string {
  const u = CAPI_USER_FIELDS_ARE_HASHED.value;
  return `// Server-side. Runs where the order is confirmed -- never in the browser.
// The API key is a secret: read it from the environment, never inline it,
// never ship it to the client, never put it in an export.
import crypto from "node:crypto";

const sha256 = (v) => crypto.createHash("sha256").update(v.trim().toLowerCase()).digest("hex");

await fetch("${CONVERSIONS_API_ENDPOINT.value.replace("<PIXEL-ID>", pixelId)}", {
  method: "POST",
  headers: {
    "Authorization": \`Bearer \${process.env.OPENAI_ADS_API_KEY}\`,
    "Content-Type": "application/json",
  },
  body: JSON.stringify({
    // Flip to true to check the payload without recording anything.
    validate_only: false,
    events: [{
      // Same string as the pixel's ${EVENT_DEDUPLICATION_KEY.value.pixel}, or this order counts twice.
      ${EVENT_DEDUPLICATION_KEY.value.api}: order.id,
      type: "${PURCHASE_EVENT.value}",
      timestamp_ms: Date.now(),
      // Captured from the landing URL and stored with the order.
      ${ATTRIBUTION_IDENTIFIERS.value.apiEventField}: order.attributes.${ATTRIBUTION_IDENTIFIERS.value.urlParam},
      source_url: order.confirmationUrl,
      action_source: "web",
      user: {
        // Hashed, always. The raw address must not leave your systems.
        ${u.email}: sha256(order.email),
        ${u.externalId}: sha256(order.customerId),
        ${ATTRIBUTION_IDENTIFIERS.value.apiUserField}: order.attributes.${ATTRIBUTION_IDENTIFIERS.value.browserCookie},
      },
      data: {
        type: "contents",
        amount: Math.round(order.total * 100), // minor units
        currency: "${currency}",
      },
    }],
  }),
});`;
}

export function attributionPlan(input: AttributionInput = {}): AttributionPlan {
  const pixelId = input.pixelId?.trim() || PLACEHOLDER;
  const currency = input.currency?.trim() || "USD";
  const known = pixelId !== PLACEHOLDER;
  const platform = input.platform ?? "custom";
  // GTM is the default because most shops already have it and their marketing
  // team can publish a tag without a developer or a deploy.
  const viaGtm = (input.installVia ?? "gtm") === "gtm";

  const whereHead = viaGtm
    ? 'Google Tag Manager → Tags → New → Custom HTML. Trigger: All Pages. Leave "Support document.write" unchecked.'
    : platform === "shopify"
      ? "Shopify: Online Store → Themes → Edit code → theme.liquid, immediately before </head>."
      : platform === "woocommerce"
        ? "WooCommerce: your theme's header.php before </head>, or a header-scripts plugin so a theme update does not wipe it."
        : "In the site's <head>, on every page — not just the landing page. The visit that starts on a blog post and ends in a sale still needs it.";

  const whereCapture = viaGtm
    ? "Same GTM container, a second Custom HTML tag on All Pages, firing after the pixel tag (set Tag Sequencing, or give it a higher priority number)."
    : platform === "shopify"
      ? "Shopify: same theme.liquid, after the pixel. At add-to-cart, pass the values as cart attributes so they survive the jump to Shopify's checkout domain."
      : platform === "woocommerce"
        ? "WooCommerce: same header, after the pixel. Write the values into hidden checkout fields so they land in order meta."
        : "Same place as the pixel, after it. At checkout, attach the values to the order record.";

  const whereThankYou = viaGtm
    ? platform === "shopify"
      ? "GTM → new Custom HTML tag. Trigger: Custom Event named `purchase` — Shopify pushes it to the data layer on the order status page. Read the values from Data Layer Variables rather than hard-coding them."
      : "GTM → new Custom HTML tag. Trigger: Custom Event on your checkout's purchase event, or a Page View trigger limited to the confirmation URL. Read the values from Data Layer Variables."
    : platform === "shopify"
      ? "Shopify: Settings → Checkout → Order status page additional scripts. It renders once per order, which is what you want."
      : platform === "woocommerce"
        ? "WooCommerce: the woocommerce_thankyou hook, in your child theme's functions.php."
        : "The order confirmation page, and only there. A page that can be reloaded will fire it twice unless you guard on the order ID.";

  const whereServer =
    platform === "shopify"
      ? "Shopify: an app webhook on orders/paid, or a serverless function you call from the order webhook."
      : platform === "woocommerce"
        ? "WooCommerce: the woocommerce_payment_complete hook, server-side in PHP — the JavaScript below is the shape, not the language."
        : "Wherever your backend confirms payment. Never in the browser.";

  const steps: SetupStep[] = [
    {
      id: "pixel_id",
      title: "Get the pixel ID from Ads Manager",
      surface: "ads_manager",
      whereToPaste: "Ads Manager, under measurement / conversion sources. Copy the pixel ID.",
      why: "Every other step needs it. It identifies which advertiser the sale belongs to; without it the events go nowhere.",
      code: null,
      language: null,
      verify:
        "You have a value to paste. Until then everything below carries a placeholder and will not record anything.",
      failsSilentlyWhen:
        "You paste a pixel ID from a different ad account. The page loads, the network call succeeds, and the conversions land in someone else's reporting.",
      blocking: true,
      source: "Ads Manager → measurement / conversion sources",
    },
    {
      id: "ad_url_params",
      title: "Put the ad identifiers on the ad's destination URL",
      surface: "ad_url",
      whereToPaste:
        "The Query parameters field on the ad group (or the ad), in Ads Manager. Not the destination URL field itself.",
      why: `This is what ties a sale back to a specific ad group. \`${ATTRIBUTION_IDENTIFIERS.value.urlParam}\` is what the pixel reads for click attribution; the ID macros are what let an order export be joined back to campaigns and ad groups by ID rather than by name. Names change over time, IDs do not.`,
      code: input.landingUrl ? landingUrlWithTemplate(input.landingUrl) : queryParameterTemplate(),
      language: "text",
      verify:
        "Click your own ad, or open the destination URL with the parameters filled in manually. Every parameter should still be in the address bar after the page settles — a redirect that strips the query string is the most common way this silently fails.",
      failsSilentlyWhen:
        "The site redirects (www → apex, http → https, or a locale prefix) and drops the query string. Everything downstream then attributes nothing, with no error anywhere.",
      blocking: true,
      source: `Query parameters field, ad and ad-group forms. Supported macros: ${QUERY_PARAM_TEMPLATE_VALUES.value.map((m) => `{${m}}`).join(", ")}`,
    },
    {
      id: "pixel_install",
      title: "Install the measurement pixel",
      surface: "site_head",
      whereToPaste: whereHead,
      why: "It records the visit and stores the click reference so a later order can be matched to it.",
      code: pixelSnippet(pixelId),
      language: "html",
      verify: viaGtm
        ? `Use GTM Preview. Load any page and confirm the tag shows under Tags Fired. Then confirm a \`${ATTRIBUTION_IDENTIFIERS.value.pixelCookie}\` cookie exists after arriving via a URL carrying \`${ATTRIBUTION_IDENTIFIERS.value.urlParam}\`. Preview mode is the whole point of GTM here — you can see it work before anyone else does.`
        : `Load any page and check the network tab for a request to ${PIXEL_SDK_URL.value}. Then confirm a \`${ATTRIBUTION_IDENTIFIERS.value.pixelCookie}\` cookie is set after arriving via a URL carrying \`${ATTRIBUTION_IDENTIFIERS.value.urlParam}\`.`,
      failsSilentlyWhen: viaGtm
        ? "The tag is created but the container version is never published, so it works perfectly in Preview and does nothing in production. This is the single most common GTM mistake. A consent banner blocking the container has the same effect for anyone who does not accept — legitimate, but it makes measured conversions a subset and cost per order read worse than it is."
        : "A consent banner blocks the script until acceptance, so visitors who never accept are invisible. That is legitimate — but it means your measured conversions are a subset, and cost per order will read worse than it is.",
      blocking: true,
      source: `${PIXEL_SDK_URL.source}`,
    },
    {
      id: "capture_ids",
      title: "Carry the ad identifiers into the order",
      surface: "site_head",
      whereToPaste: whereCapture,
      why: "This is the part that keeps working when everything else breaks. With the IDs stored on the order, revenue can be attributed per ad group from an ordinary order export — no pixel, no API, nothing to go wrong at checkout.",
      code: viaGtm ? captureSnippetGtm() : captureSnippet(),
      language: "html",
      verify:
        "Arrive with the parameters on the URL, browse to another page, then check sessionStorage still holds them. Place a test order and confirm the values appear on the order record.",
      failsSilentlyWhen:
        "Checkout runs on a different domain (many hosted checkouts do), so sessionStorage is not shared and the values are lost between cart and confirmation. Pass them as cart attributes at add-to-cart instead.",
      blocking: false,
      source: "First-party capture. Not a platform feature.",
    },
    {
      id: "purchase_event",
      title: `Fire ${PURCHASE_EVENT.value} on the confirmation page`,
      surface: "thank_you_page",
      whereToPaste: whereThankYou,
      why: `This is the sale. \`${PURCHASE_EVENT.value}\` is a standard event, which matters because only a standard event can be a conversion campaign's optimisation goal — a custom event cannot.`,
      code: viaGtm ? purchaseEventSnippetGtm(currency) : purchaseEventSnippet(currency),
      language: "html",
      verify: viaGtm
        ? "Place one real test order with GTM Preview open. Confirm the tag fires exactly once, and read the amount it sent — a 25.99 order must send 2599. Then confirm it appears once in Ads Manager. Firing twice on a reloaded confirmation page is the usual fault, and the order-ID guard in the code above is what prevents it."
        : "Place one real test order. The event should appear in Ads Manager, once, with the correct amount. Check the amount especially: if a 25.99 order shows as 25.99 rather than 2599 somewhere, the scaling is wrong.",
      failsSilentlyWhen:
        "The amount is sent as a decimal instead of minor units. Nothing errors. Revenue reads a hundred times too low, every campaign looks unprofitable, and the recommendation engine tells you to cut bids that were fine.",
      blocking: true,
      source: `${PURCHASE_EVENT.source}. ${EVENT_AMOUNT_IS_MINOR_UNITS.source}`,
    },
    {
      id: "server_side",
      title: "Send the same order server-side (optional, and worth it)",
      surface: "server",
      whereToPaste: whereServer,
      why: "Browser events are lost to ad blockers, consent refusals and abandoned tabs. The server sees every order. Sending both, deduplicated, is the difference between measuring most sales and measuring all of them.",
      code: serverSnippet(pixelId, currency),
      language: "js",
      verify: `Send one order with \`${CAPI_VALIDATE_ONLY_NAME}\` set to true first — it checks the payload without recording. Then send it for real and confirm Ads Manager shows one conversion for that order, not two.`,
      failsSilentlyWhen: `The deduplication key differs between the two paths, so every order is counted twice. Cost per order then reads half what it is, and the system recommends bidding up on a campaign that is losing money.`,
      blocking: false,
      source: `${CONVERSIONS_API_ENDPOINT.source}`,
    },
    ...(viaGtm
      ? [
          {
            id: "gtm_publish",
            title: "Publish the container",
            surface: "site_head" as const,
            whereToPaste:
              'GTM → Submit → Publish. Name the version something you will recognise, e.g. "ChatGPT Ads measurement v1".',
            why: "Nothing above is live until the container version is published. Preview mode only affects your own browser.",
            code: null,
            language: null,
            verify:
              "Open the site in a normal window — not Preview, not incognito with Preview — and confirm the pixel cookie appears. If it only works in Preview, the version is not published.",
            failsSilentlyWhen:
              "Everything is verified in Preview and then left unpublished. The setup looks complete, the reporting stays empty, and the cause is invisible for weeks.",
            blocking: true,
            source: "Google Tag Manager version publishing.",
          },
        ]
      : []),
    {
      id: "campaign_event",
      title: "Point the campaign at the event",
      surface: "ads_manager",
      whereToPaste:
        "The campaign's conversion event setting in Ads Manager. Exactly one active standard event.",
      why: "A conversion campaign optimises toward exactly one active standard event. Until it is selected, the campaign has nothing to optimise for.",
      code: null,
      language: null,
      verify:
        "The campaign shows one active conversion event setting, and it is the event your test order fired.",
      failsSilentlyWhen:
        "The event exists but has never fired, so the campaign optimises toward something that has no data and delivery stays limited with no explanation.",
      blocking: true,
      source:
        "https://developers.openai.com/ads/conversion-optimized-campaigns — exactly one active standard conversion event setting",
    },
  ];

  const caveats = [
    `Attribution windows are not published. Qwick will not state how long after a click an order still counts, because ${ATTRIBUTION_WINDOW_NOT_PUBLISHED.source.split("—")[0]?.trim()} does not say. Any number here would be invented.`,
    `Server-side events must be no more than ${CAPI_TIMESTAMP_WINDOW.value.maxAgeDays} days old and no more than ${CAPI_TIMESTAMP_WINDOW.value.maxFutureMinutes} minutes in the future, so a historical backfill has a hard horizon.`,
    "Raw email addresses and phone numbers must never be sent — the API takes SHA-256 hashes, and the snippet hashes before sending.",
    "The API key belongs on the server only. It must never appear in browser code, in a CSV export, or in a screenshot.",
  ];

  if (!known) {
    caveats.unshift(
      `No pixel ID supplied, so every snippet above carries ${PLACEHOLDER}. Pasting them as-is installs tracking that records nothing.`,
    );
  }

  return {
    pixelIdKnown: known,
    steps,
    standardEvents: STANDARD_CONVERSION_EVENTS.value,
    caveats,
  };
}

const CAPI_VALIDATE_ONLY_NAME = "validate_only";

/** Blocking steps, in the order they must be done. */
export function blockingSteps(plan: AttributionPlan): SetupStep[] {
  return plan.steps.filter((s) => s.blocking);
}
