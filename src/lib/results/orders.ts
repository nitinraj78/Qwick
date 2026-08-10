/**
 * Revenue attribution from an order export.
 *
 * The platform's own conversion count answers "how many". It does not answer
 * "how much, and from which ad group" unless every event carried a value, and
 * it never answers "what did that customer actually keep" — refunds happen
 * after the pixel has fired and the platform never hears about them.
 *
 * An order export does. If the ad identifiers were captured onto the order —
 * the `capture_ids` step of the attribution plan — then an ordinary CSV from
 * Shopify, WooCommerce or a database query can be joined back to campaigns and
 * ad groups **by ID**, and that join produces the one number the whole system
 * is missing: contribution per ad group, net of refunds.
 *
 * This path is deliberately independent of the pixel. It keeps working when a
 * consent banner blocks the script, when an ad blocker eats the request, and
 * when the client changes shop platform. When both exist they are reconciled
 * against each other rather than summed, because summing them double-counts
 * every order.
 */

import { parseCsvWithHeader, type CsvParseError } from "@/lib/export/csv";
import { decimalStringToMicros } from "@/lib/platform/openai-ads-facts";

export type AttributedOrder = {
  orderId: string;
  /** Null when the order carried no ad identifiers — an unattributed sale. */
  externalCampaignId: string | null;
  externalAdGroupId: string | null;
  externalAdId: string | null;
  oppref: string | null;
  totalMicros: number | null;
  refundedMicros: number;
  currency: string | null;
  date: string | null;
};

export type OrdersImport = {
  orders: AttributedOrder[];
  /** Orders that carried no ad identifier at all. */
  unattributed: number;
  currencies: string[];
  problems: string[];
  notes: string[];
};

/**
 * Header aliases.
 *
 * The `qk_` names are what Qwick's own capture snippet writes. The rest are
 * what Shopify and WooCommerce call the same things, so a client who exports
 * without reading any instructions still gets a usable import.
 */
const FIELDS: { key: keyof AttributedOrder; aliases: string[] }[] = [
  { key: "orderId", aliases: ["order_id", "id", "name", "order", "order_number", "order_name"] },
  { key: "externalCampaignId", aliases: ["qk_campaign_id", "campaign_id", "utm_campaign_id"] },
  {
    key: "externalAdGroupId",
    aliases: ["qk_ad_group_id", "ad_group_id", "adgroup_id", "utm_adgroup_id"],
  },
  { key: "externalAdId", aliases: ["qk_ad_id", "ad_id", "utm_ad_id"] },
  { key: "oppref", aliases: ["oppref", "qk_oppref", "__oppref"] },
  {
    key: "totalMicros",
    aliases: [
      "total",
      "total_price",
      "order_total",
      "amount",
      "subtotal",
      "grand_total",
      "revenue",
    ],
  },
  {
    key: "refundedMicros",
    aliases: ["refunded_amount", "refund_total", "total_refunded", "refunds", "refunded"],
  },
  { key: "currency", aliases: ["currency", "currency_code", "order_currency"] },
  { key: "date", aliases: ["created_at", "date", "order_date", "processed_at", "paid_at"] },
];

const norm = (h: string) =>
  h
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_")
    .replace(/^"|"$/g, "");

function mapHeaders(header: readonly string[]): Map<keyof AttributedOrder, string> {
  const out = new Map<keyof AttributedOrder, string>();
  const normalized = header.map((h) => [norm(h), h] as const);
  for (const f of FIELDS) {
    for (const alias of f.aliases) {
      const hit = normalized.find(([n]) => n === alias);
      if (hit) {
        out.set(f.key, hit[1]);
        break;
      }
    }
  }
  return out;
}

function money(raw: string | undefined): number | null {
  if (raw === undefined) return null;
  const cleaned = raw.replace(/[^0-9.,-]/g, "").replace(/,(?=\d{3}\b)/g, "");
  if (cleaned.trim() === "" || cleaned === "-") return null;
  try {
    return decimalStringToMicros(cleaned);
  } catch {
    return null;
  }
}

export function importOrders(csv: string): OrdersImport {
  const problems: string[] = [];
  const notes: string[] = [];

  if (csv.trim() === "") {
    return { orders: [], unattributed: 0, currencies: [], problems: ["The file is empty."], notes };
  }

  let parsed;
  try {
    parsed = parseCsvWithHeader(csv, { stripBom: true });
  } catch (e) {
    const err = e as CsvParseError;
    return {
      orders: [],
      unattributed: 0,
      currencies: [],
      problems: [err.message ?? "That file is not valid CSV."],
      notes,
    };
  }

  const cols = mapHeaders(parsed.header);

  if (!cols.has("totalMicros")) {
    problems.push(
      "No order total column found. Without a value per order this file cannot say what the advertising earned — only how many orders happened, which the platform already reports.",
    );
  }

  const hasAnyAdId =
    cols.has("externalAdGroupId") || cols.has("externalCampaignId") || cols.has("externalAdId");
  if (!hasAnyAdId) {
    problems.push(
      "No ad identifier column found. Orders cannot be attributed to a campaign or ad group without one. Add the capture step from the attribution setup, then re-export — matching on customer name or date instead would invent attribution that is not in the data.",
    );
  }

  const orders: AttributedOrder[] = [];
  let unattributed = 0;

  for (const rec of parsed.records) {
    const get = (k: keyof AttributedOrder) => {
      const col = cols.get(k);
      return col === undefined ? undefined : rec[col];
    };
    const val = (k: keyof AttributedOrder) => {
      const v = get(k);
      return v === undefined || v.trim() === "" ? null : v.trim();
    };

    const order: AttributedOrder = {
      orderId: val("orderId") ?? `row_${orders.length + 1}`,
      externalCampaignId: val("externalCampaignId"),
      externalAdGroupId: val("externalAdGroupId"),
      externalAdId: val("externalAdId"),
      oppref: val("oppref"),
      totalMicros: money(get("totalMicros")),
      refundedMicros: money(get("refundedMicros")) ?? 0,
      currency: val("currency"),
      date: val("date"),
    };

    if (!order.externalAdGroupId && !order.externalCampaignId && !order.externalAdId) {
      unattributed++;
    }
    orders.push(order);
  }

  if (orders.length === 0) {
    problems.push("The file has a header but no rows.");
  }

  const currencies = [...new Set(orders.map((o) => o.currency).filter((c): c is string => !!c))];
  if (currencies.length > 1) {
    problems.push(
      `Orders are in more than one currency (${currencies.join(", ")}). Totals across currencies are not comparable, so they are not summed. Filter the export to one currency and re-import.`,
    );
  }

  if (orders.length > 0 && unattributed === orders.length) {
    notes.push(
      "Every order in this file is unattributed — none carried an ad identifier. That is what an export looks like before the capture step is installed, not evidence that advertising produced nothing.",
    );
  } else if (unattributed > 0) {
    notes.push(
      `${unattributed} of ${orders.length} orders carry no ad identifier. They are counted separately rather than spread across ad groups, because dividing them up would manufacture attribution the file does not contain.`,
    );
  }

  const withRefunds = orders.filter((o) => o.refundedMicros > 0).length;
  notes.push(
    cols.has("refundedMicros")
      ? `Refunds are in this export (${withRefunds} order${withRefunds === 1 ? "" : "s"} refunded), so revenue below is net. The platform's own conversion reporting never sees a refund, which is why its numbers will read higher.`
      : "No refund column in this export, so revenue below is gross. If refunds are material, include them — a campaign can look profitable right up until the returns land.",
  );

  return { orders, unattributed, currencies, problems, notes };
}

export type AttributedRevenue = {
  externalAdGroupId: string | null;
  externalCampaignId: string | null;
  orders: number;
  grossMicros: number;
  refundedMicros: number;
  /** Gross minus refunds. The only revenue figure worth bidding against. */
  netMicros: number;
  averageOrderValueMicros: number | null;
};

/**
 * Roll orders up to whichever level they were tagged at.
 *
 * Ad group when present, campaign otherwise. Never below the level the data
 * carries — an order tagged only with a campaign ID cannot be assigned to one
 * of its ad groups, and guessing would be indistinguishable from making it up.
 */
export function revenueByEntity(orders: readonly AttributedOrder[]): AttributedRevenue[] {
  const buckets = new Map<string, AttributedRevenue>();

  for (const o of orders) {
    const adGroup = o.externalAdGroupId;
    const campaign = o.externalCampaignId;
    if (!adGroup && !campaign) continue;

    const key = adGroup ? `ag:${adGroup}` : `c:${campaign}`;
    const b =
      buckets.get(key) ??
      ({
        externalAdGroupId: adGroup,
        externalCampaignId: campaign,
        orders: 0,
        grossMicros: 0,
        refundedMicros: 0,
        netMicros: 0,
        averageOrderValueMicros: null,
      } satisfies AttributedRevenue);

    b.orders += 1;
    b.grossMicros += o.totalMicros ?? 0;
    b.refundedMicros += o.refundedMicros;
    buckets.set(key, b);
  }

  for (const b of buckets.values()) {
    b.netMicros = b.grossMicros - b.refundedMicros;
    b.averageOrderValueMicros = b.orders > 0 ? Math.round(b.grossMicros / b.orders) : null;
  }

  return [...buckets.values()];
}

export type Reconciliation = {
  externalAdGroupId: string | null;
  platformConversions: number;
  orderFileConversions: number;
  difference: number;
  verdict: "match" | "platform_higher" | "orders_higher" | "no_platform_data";
  explanation: string;
};

/**
 * Compare what the platform counted against what the shop actually recorded.
 *
 * These two numbers are almost never identical and the gap is diagnostic, so
 * they are shown side by side rather than reconciled into one figure. Summing
 * them would double-count every order that appears in both.
 */
export function reconcile(
  platform: readonly { externalAdGroupId: string | null; conversions: number }[],
  fromOrders: readonly AttributedRevenue[],
): Reconciliation[] {
  const ids = new Set<string | null>([
    ...platform.map((p) => p.externalAdGroupId),
    ...fromOrders.map((o) => o.externalAdGroupId),
  ]);

  return [...ids].map((id) => {
    const p = platform.find((x) => x.externalAdGroupId === id);
    const o = fromOrders.find((x) => x.externalAdGroupId === id);
    const pc = p?.conversions ?? 0;
    const oc = o?.orders ?? 0;
    const difference = pc - oc;

    if (!p) {
      return {
        externalAdGroupId: id,
        platformConversions: 0,
        orderFileConversions: oc,
        difference: -oc,
        verdict: "no_platform_data" as const,
        explanation:
          "Your shop recorded orders against this ad group and the platform reported none. Either the pixel is not firing, or its events are not reaching the account — the sales are real, the measurement is not.",
      };
    }
    if (difference === 0) {
      return {
        externalAdGroupId: id,
        platformConversions: pc,
        orderFileConversions: oc,
        difference,
        verdict: "match" as const,
        explanation: "Both sources agree. Tracking is working and the numbers can be trusted.",
      };
    }
    if (difference > 0) {
      return {
        externalAdGroupId: id,
        platformConversions: pc,
        orderFileConversions: oc,
        difference,
        verdict: "platform_higher" as const,
        explanation: `The platform counted ${difference} more than your shop recorded. Usually the event fires more than once per order — a confirmation page that reloads, or the pixel and the server both sending without a shared deduplication key. Every duplicate makes cost per order look better than it is.`,
      };
    }
    return {
      externalAdGroupId: id,
      platformConversions: pc,
      orderFileConversions: oc,
      difference,
      verdict: "orders_higher" as const,
      explanation: `Your shop recorded ${-difference} more orders than the platform counted. Usually consent banners, ad blockers or people who close the tab before the confirmation page finishes loading. These sales are real and unmeasured, so the campaign is doing better than the platform's reporting suggests — sending the same orders server-side closes most of this gap.`,
    };
  });
}
