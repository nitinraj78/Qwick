import { describe, expect, it } from "vitest";
import {
  attributionPlan,
  blockingSteps,
  landingUrlWithTemplate,
  queryParameterTemplate,
} from "./attribution";
import {
  ATTRIBUTION_IDENTIFIERS,
  CONVERSIONS_API_ENDPOINT,
  PIXEL_SDK_URL,
  PURCHASE_EVENT,
} from "@/lib/platform/openai-ads-facts";

const REAL = {
  pixelId: "px_dermasuri_001",
  landingUrl: "https://dermasuri.com/products/exfoliating-mitt",
  currency: "USD",
  platform: "shopify" as const,
};

describe("the URL template", () => {
  it("carries the click reference the pixel actually reads", () => {
    expect(queryParameterTemplate()).toContain(`{${ATTRIBUTION_IDENTIFIERS.value.urlParam}}`);
  });

  it("carries the IDs an order export can be joined on", () => {
    const t = queryParameterTemplate();
    expect(t).toContain("{campaign_id}");
    expect(t).toContain("{ad_group_id}");
    expect(t).toContain("{ad_id}");
  });

  it("only uses macros the platform documents", () => {
    const used = [...queryParameterTemplate().matchAll(/\{(\w+)\}/g)].map((m) => m[1]!);
    const allowed = ["campaign_id", "ad_group_id", "ad_id", "ad_account_id", "oppref"];
    for (const u of used) expect(allowed).toContain(u);
  });

  it("appends to a URL that already has a query string", () => {
    expect(landingUrlWithTemplate("https://x.com/p?variant=1")).toMatch(/\?variant=1&qk_/);
    expect(landingUrlWithTemplate("https://x.com/p")).toMatch(/\?qk_/);
  });
});

describe("the generated code", () => {
  const plan = attributionPlan(REAL);
  const code = plan.steps.map((s) => s.code ?? "").join("\n");

  it("uses the published SDK url rather than a remembered one", () => {
    expect(code).toContain(PIXEL_SDK_URL.value);
  });

  it("fires the standard purchase event, not a custom one", () => {
    expect(code).toContain(`"${PURCHASE_EVENT.value}"`);
    expect(plan.standardEvents).toContain(PURCHASE_EVENT.value);
  });

  it("sends money as integer minor units", () => {
    expect(code).toContain("Math.round(orderTotal * 100)");
    expect(code).toMatch(/minor units/i);
  });

  it("uses one deduplication key across browser and server", () => {
    expect(code).toContain("event_id: orderId");
    expect(code).toContain("id: order.id");
  });

  it("never puts the API key in the browser", () => {
    const browser = plan.steps
      .filter((s) => s.surface !== "server")
      .map((s) => s.code ?? "")
      .join("\n");
    expect(browser).not.toMatch(/api[_-]?key/i);
    expect(browser).not.toMatch(/Bearer/);
  });

  it("reads the API key from the environment on the server", () => {
    const server = plan.steps.find((s) => s.surface === "server")!;
    expect(server.code).toContain("process.env.OPENAI_ADS_API_KEY");
    expect(server.code).toMatch(/never inline it/i);
  });

  it("hashes the email instead of sending it", () => {
    const server = plan.steps.find((s) => s.surface === "server")!;
    expect(server.code).toContain("email_sha256: sha256(order.email)");
    expect(server.code).not.toMatch(/email:\s*order\.email/);
  });

  it("posts to the documented endpoint with the pixel id substituted", () => {
    const server = plan.steps.find((s) => s.surface === "server")!;
    expect(server.code).toContain(
      CONVERSIONS_API_ENDPOINT.value.replace("<PIXEL-ID>", REAL.pixelId),
    );
    expect(server.code).not.toContain("<PIXEL-ID>");
  });
});

describe("the plan", () => {
  it("substitutes a real pixel id everywhere", () => {
    const plan = attributionPlan(REAL);
    expect(plan.pixelIdKnown).toBe(true);
    expect(plan.steps.map((s) => s.code ?? "").join("")).not.toContain("<YOUR-PIXEL-ID>");
  });

  it("warns loudly when there is no pixel id, rather than shipping a placeholder quietly", () => {
    const plan = attributionPlan({});
    expect(plan.pixelIdKnown).toBe(false);
    expect(plan.caveats[0]).toMatch(/records nothing/i);
  });

  it("orders the blocking steps so nothing depends on a later one", () => {
    const ids = blockingSteps(attributionPlan(REAL)).map((s) => s.id);
    expect(ids.indexOf("pixel_id")).toBeLessThan(ids.indexOf("pixel_install"));
    expect(ids.indexOf("pixel_install")).toBeLessThan(ids.indexOf("purchase_event"));
    expect(ids.indexOf("purchase_event")).toBeLessThan(ids.indexOf("campaign_event"));
  });

  it("gives every step a way to prove it worked", () => {
    for (const s of attributionPlan(REAL).steps) {
      expect(s.verify.length).toBeGreaterThan(20);
      expect(s.verify).not.toMatch(/should now be working/i);
    }
  });

  it("names how each step fails silently, which is the only way these fail", () => {
    for (const s of attributionPlan(REAL).steps) {
      expect(s.failsSilentlyWhen.length).toBeGreaterThan(20);
    }
  });

  it("refuses to state an attribution window nobody has published", () => {
    const c = attributionPlan(REAL).caveats.join(" ");
    expect(c).toMatch(/attribution windows are not published/i);
    expect(c).toMatch(/would be invented/i);
  });

  it("warns about the two mistakes that corrupt every downstream number", () => {
    const plan = attributionPlan(REAL);
    const all = plan.steps.map((s) => s.failsSilentlyWhen).join(" ");
    expect(all).toMatch(/hundred times too low/i); // decimal instead of minor units
    expect(all).toMatch(/counted twice/i); // deduplication key mismatch
  });

  it("tells a Shopify user where to paste it, and a WooCommerce user somewhere else", () => {
    const a = attributionPlan({ ...REAL, platform: "shopify" });
    const b = attributionPlan({ ...REAL, platform: "woocommerce" });
    const where = (p: typeof a, id: string) => p.steps.find((s) => s.id === id)!.whereToPaste!;

    expect(where(a, "pixel_install")).toMatch(/theme\.liquid/i);
    expect(where(b, "pixel_install")).toMatch(/header\.php|plugin/i);
    expect(where(a, "purchase_event")).toMatch(/order status page/i);
    expect(where(b, "purchase_event")).toMatch(/woocommerce_thankyou/i);

    // The code itself is platform-independent -- only the instruction moves.
    expect(a.steps.find((s) => s.id === "pixel_install")!.code).toBe(
      b.steps.find((s) => s.id === "pixel_install")!.code,
    );
  });

  it("warns a Shopify user about the checkout domain, which is where this usually breaks", () => {
    const a = attributionPlan({ ...REAL, platform: "shopify" });
    expect(a.steps.find((s) => s.id === "capture_ids")!.whereToPaste).toMatch(/cart attributes/i);
  });

  it("gives every step somewhere to put it", () => {
    for (const s of attributionPlan(REAL).steps) {
      expect(s.whereToPaste).toBeTruthy();
    }
  });
});
