import { useMemo, useState } from "react";
import { attributionPlan, type SetupStep } from "@/lib/measurement/attribution";
import { importOrders, reconcile, revenueByEntity } from "@/lib/results/orders";
import { microsToDecimalString } from "@/lib/platform/openai-ads-facts";

/**
 * Sales attribution — setup, then proof.
 *
 * Two halves, in the order a client needs them. First the setup: paste-ready
 * code with somewhere to put it, a way to check it worked, and the specific
 * way each step fails silently. Then the proof: drop an order export in and
 * see revenue per ad group, net of refunds, reconciled against what the
 * platform thinks happened.
 *
 * The second half is what makes the first half worth doing, and it is also
 * the honest one — an order export is the shop's own record, so it is true
 * whether or not the pixel ever fired.
 */

const SURFACE_LABEL: Record<SetupStep["surface"], string> = {
  ads_manager: "In Ads Manager",
  ad_url: "On the ad",
  site_head: "On every page",
  thank_you_page: "On the confirmation page",
  server: "On your server",
};

function CodeBlock({ code }: { code: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="relative mt-3">
      <button
        type="button"
        className="absolute right-2 top-2 rounded-md border border-border bg-surface px-2 py-1 text-[11px] text-muted-foreground hover:border-primary hover:text-foreground"
        onClick={() => {
          void navigator.clipboard?.writeText(code);
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        }}
      >
        {copied ? "copied" : "copy"}
      </button>
      <pre className="max-h-80 overflow-auto rounded-md border border-border bg-surface p-3 font-mono text-[11px] leading-relaxed">
        {code}
      </pre>
    </div>
  );
}

function Step({ step, index }: { step: SetupStep; index: number }) {
  const [open, setOpen] = useState(step.blocking);
  return (
    <div className="rounded-lg border border-border bg-surface-2 p-4">
      <button
        type="button"
        className="flex w-full items-start justify-between gap-4 text-left"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
      >
        <span>
          <span className="label-mono text-muted-foreground">Step {index + 1}</span>
          <span className="mt-1 block font-display text-sm font-semibold">{step.title}</span>
          <span className="mt-1 block text-xs text-muted-foreground">
            {SURFACE_LABEL[step.surface]}
            {step.whereToPaste ? ` — ${step.whereToPaste}` : ""}
          </span>
        </span>
        <span
          className={`label-mono shrink-0 rounded-md border px-2 py-1 ${
            step.blocking ? "border-primary text-primary" : "border-border text-muted-foreground"
          }`}
        >
          {step.blocking ? "required" : "recommended"}
        </span>
      </button>

      {open ? (
        <div className="mt-4 space-y-3 border-t border-border pt-4 text-sm leading-relaxed">
          <div>
            <div className="label-mono">Why</div>
            <p className="mt-1 text-muted-foreground">{step.why}</p>
          </div>
          {step.code ? <CodeBlock code={step.code} /> : null}
          <div>
            <div className="label-mono text-primary">How to prove it worked</div>
            <p className="mt-1 text-foreground">{step.verify}</p>
          </div>
          <div>
            <div className="label-mono">How this fails without telling you</div>
            <p className="mt-1 text-muted-foreground">{step.failsSilentlyWhen}</p>
          </div>
          <p className="text-[11px] text-muted-foreground">Source: {step.source}</p>
        </div>
      ) : null}
    </div>
  );
}

const input =
  "mt-1 h-10 w-full rounded-md border border-input bg-surface px-2 font-mono text-xs outline-none focus:border-primary";

export function SalesAttribution({
  platformConversions,
}: {
  /** Per-ad-group conversions the platform reported, for reconciliation. */
  platformConversions?: readonly { externalAdGroupId: string | null; conversions: number }[];
}) {
  const [pixelId, setPixelId] = useState("");
  const [landingUrl, setLandingUrl] = useState("");
  const [currency, setCurrency] = useState("USD");
  const [platform, setPlatform] = useState<"shopify" | "woocommerce" | "custom">("shopify");
  // GTM first: most shops already run a container, and a marketing team can
  // publish a tag without a developer or a deploy.
  const [installVia, setInstallVia] = useState<"gtm" | "theme_code">("gtm");
  const [ordersCsv, setOrdersCsv] = useState<{ name: string; text: string } | null>(null);

  const plan = useMemo(
    () =>
      attributionPlan({
        pixelId: pixelId || undefined,
        landingUrl: landingUrl || undefined,
        currency,
        platform,
        installVia,
      }),
    [pixelId, landingUrl, currency, platform, installVia],
  );

  const orders = useMemo(() => (ordersCsv ? importOrders(ordersCsv.text) : null), [ordersCsv]);
  const revenue = useMemo(() => (orders ? revenueByEntity(orders.orders) : null), [orders]);
  const checks = useMemo(
    () => (revenue ? reconcile(platformConversions ?? [], revenue) : null),
    [revenue, platformConversions],
  );

  return (
    <section className="panel p-6 md:p-8">
      <header className="mb-6 border-b border-border pb-4">
        <div className="label-mono mb-2 text-primary">Sales attribution</div>
        <h2 className="text-xl font-semibold md:text-2xl">Connect spend to actual sales</h2>
        <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
          Without this, everything else on this page is an assumption: a bid cannot be priced from
          what a click returned, and cost per order cannot be compared to what an order is worth.
          The code below is generated from the current published specification, not from memory.
        </p>
      </header>

      <div className="grid gap-3 sm:grid-cols-4">
        <label className="block sm:col-span-1">
          <span className="label-mono text-[10px]">Pixel ID</span>
          <input
            className={input}
            value={pixelId}
            placeholder="from Ads Manager"
            aria-label="Pixel ID"
            onChange={(e) => setPixelId(e.target.value)}
          />
        </label>
        <label className="block sm:col-span-2">
          <span className="label-mono text-[10px]">Landing URL</span>
          <input
            className={input}
            value={landingUrl}
            placeholder="https://yoursite.com/product"
            aria-label="Landing URL"
            onChange={(e) => setLandingUrl(e.target.value)}
          />
        </label>
        <label className="block">
          <span className="label-mono text-[10px]">Shop platform</span>
          <select
            className={input}
            value={platform}
            aria-label="Shop platform"
            onChange={(e) => setPlatform(e.target.value as typeof platform)}
          >
            <option value="shopify">Shopify</option>
            <option value="woocommerce">WooCommerce</option>
            <option value="custom">Something else</option>
          </select>
        </label>
      </div>
      <div className="mt-3 grid gap-3 sm:grid-cols-4">
        <label className="block sm:col-span-2">
          <span className="label-mono text-[10px]">Install via</span>
          <select
            className={input}
            value={installVia}
            aria-label="Install via"
            onChange={(e) => setInstallVia(e.target.value as typeof installVia)}
          >
            <option value="gtm">Google Tag Manager (no developer needed)</option>
            <option value="theme_code">Theme code, by a developer</option>
          </select>
        </label>
      </div>
      <label className="mt-3 block max-w-[8rem]">
        <span className="label-mono text-[10px]">Currency</span>
        <input
          className={input}
          value={currency}
          aria-label="Currency"
          onChange={(e) => setCurrency(e.target.value)}
        />
      </label>

      <div className="mt-6 space-y-3">
        {plan.steps.map((s, i) => (
          <Step key={s.id} step={s} index={i} />
        ))}
      </div>

      <div className="mt-6 rounded-lg border border-border bg-surface-2 p-4">
        <div className="label-mono">What Qwick will not tell you</div>
        <ul className="mt-2 space-y-2">
          {plan.caveats.map((c) => (
            <li key={c} className="text-xs leading-relaxed text-muted-foreground">
              {c}
            </li>
          ))}
        </ul>
      </div>

      {/* ------------------ proof ------------------ */}

      <div className="mt-8 border-t border-border pt-6">
        <h3 className="font-display text-base font-semibold">Now prove it with real sales</h3>
        <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
          Export your orders and drop the file here. Because the ad identifiers travel with the
          order, this works even when the pixel does not — a consent banner, an ad blocker or a
          closed tab all break the pixel and none of them touch your order records. Refunds are
          netted out, which the platform's own reporting never does.
        </p>

        <label className="mt-4 block cursor-pointer rounded-lg border border-dashed border-border bg-surface-2 p-5 text-center transition-colors hover:border-primary">
          <input
            type="file"
            accept=".csv,text/csv"
            className="sr-only"
            aria-label="Orders export"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void f.text().then((text) => setOrdersCsv({ name: f.name, text }));
            }}
          />
          <span className="text-sm font-semibold">
            {ordersCsv ? ordersCsv.name : "Choose your orders export"}
          </span>
        </label>

        {orders ? (
          <div className="mt-4 space-y-3">
            {orders.problems.map((p) => (
              <p key={p} className="text-sm leading-relaxed text-foreground">
                {p}
              </p>
            ))}
            {orders.notes.map((n) => (
              <p key={n} className="text-xs leading-relaxed text-muted-foreground">
                {n}
              </p>
            ))}
          </div>
        ) : null}

        {revenue && revenue.length > 0 ? (
          <table className="mt-4 w-full text-left font-mono text-xs">
            <thead>
              <tr className="text-muted-foreground">
                <th className="py-1 pr-3 font-normal">ad group</th>
                <th className="py-1 pr-3 font-normal">orders</th>
                <th className="py-1 pr-3 font-normal">gross</th>
                <th className="py-1 pr-3 font-normal">refunded</th>
                <th className="py-1 pr-3 font-normal">net</th>
                <th className="py-1 font-normal">avg order</th>
              </tr>
            </thead>
            <tbody>
              {revenue.map((r) => (
                <tr
                  key={r.externalAdGroupId ?? r.externalCampaignId ?? "?"}
                  className="border-t border-border"
                >
                  <td className="py-1.5 pr-3">
                    {r.externalAdGroupId ?? `${r.externalCampaignId} (campaign only)`}
                  </td>
                  <td className="py-1.5 pr-3">{r.orders}</td>
                  <td className="py-1.5 pr-3">{microsToDecimalString(r.grossMicros)}</td>
                  <td className="py-1.5 pr-3 text-muted-foreground">
                    {microsToDecimalString(r.refundedMicros)}
                  </td>
                  <td className="py-1.5 pr-3 text-primary">{microsToDecimalString(r.netMicros)}</td>
                  <td className="py-1.5">
                    {r.averageOrderValueMicros === null
                      ? "—"
                      : microsToDecimalString(r.averageOrderValueMicros)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : null}

        {checks && checks.length > 0 ? (
          <div className="mt-6">
            <div className="label-mono">Does the platform agree with your shop?</div>
            <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
              Shown side by side, never added together — an order that appears in both would
              otherwise be counted twice. The gap is the diagnosis.
            </p>
            <div className="mt-3 space-y-2">
              {checks.map((c) => (
                <div
                  key={c.externalAdGroupId ?? "?"}
                  className="rounded-md border border-border bg-surface-2 p-3"
                >
                  <div className="flex flex-wrap items-baseline justify-between gap-2 font-mono text-xs">
                    <span>{c.externalAdGroupId ?? "unattributed"}</span>
                    <span className="text-muted-foreground">
                      platform {c.platformConversions} · your shop {c.orderFileConversions}
                    </span>
                  </div>
                  <p className="mt-2 text-xs leading-relaxed text-muted-foreground">
                    {c.explanation}
                  </p>
                </div>
              ))}
            </div>
          </div>
        ) : null}
      </div>
    </section>
  );
}
