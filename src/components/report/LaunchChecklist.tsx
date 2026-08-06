import { useMemo, useState } from "react";
import {
  GROUP_ORDER,
  buildChecklist,
  progressOf,
  type ChecklistGroup,
  type ChecklistItem,
} from "@/lib/campaign/launch-checklist";
import type { Verdict } from "@/lib/campaign/budget-planner";

/**
 * The checklist, in the product rather than in a download.
 *
 * Each row is a task the user ticks, and each row opens to the question a
 * client asks about it and the answer. A downloaded file could do neither, and
 * a half-finished checklist is the only thing here that gives someone a reason
 * to come back next week.
 */
export function LaunchChecklist(props: {
  verdict: Verdict;
  currency: string;
  budgetLabel: string;
  bidLabel: string;
  adGroupCount: number;
  hasConversionEvent: boolean;
  mentionRate: number | null;
  probeCount: number;
}) {
  const items = useMemo(() => buildChecklist(props), [props]);
  const [ticked, setTicked] = useState<Set<string>>(new Set());
  const [open, setOpen] = useState<string | null>(null);

  const progress = progressOf(items, ticked);
  const pct = Math.round((progress.done / progress.total) * 100);

  const toggle = (id: string) =>
    setTicked((s) => {
      const next = new Set(s);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const byGroup = (g: ChecklistGroup) => items.filter((i) => i.group === g);

  return (
    <div className="space-y-5">
      {/* One number, not ten. */}
      <div
        className={`rounded-xl border p-5 ${
          progress.canGoLive ? "border-primary/40 bg-primary/10" : "border-accent/40 bg-accent/10"
        }`}
      >
        <div className="flex flex-wrap items-baseline justify-between gap-3">
          <div className="label-mono">{progress.canGoLive ? "Ready to go live" : "Not ready"}</div>
          <div className="font-mono text-sm text-muted-foreground">
            {progress.done} of {progress.total}
          </div>
        </div>
        <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-secondary">
          <div
            className={progress.canGoLive ? "h-full bg-primary" : "h-full bg-accent"}
            style={{ width: `${pct}%` }}
          />
        </div>
        <p className="mt-3 text-sm">
          {progress.canGoLive
            ? "Everything that must be done before spend is done. Unpause when you are ready."
            : `${progress.blockersRemaining} thing${
                progress.blockersRemaining === 1 ? "" : "s"
              } must be done before this campaign can safely spend.`}
        </p>
      </div>

      {GROUP_ORDER.map((group) => {
        const rows = byGroup(group);
        if (rows.length === 0) return null;
        return (
          <section key={group}>
            <div className="label-mono mb-2">{group}</div>
            <ul className="overflow-hidden rounded-xl border border-border">
              {rows.map((item) => (
                <Row
                  key={item.id}
                  item={item}
                  ticked={ticked.has(item.id) || item.status === "done"}
                  expanded={open === item.id}
                  onToggle={() => toggle(item.id)}
                  onExpand={() => setOpen(open === item.id ? null : item.id)}
                />
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}

function Verify({ item }: { item: ChecklistItem }) {
  const [value, setValue] = useState("");
  const v = item.verify;
  if (!v) return null;
  const result = value.trim() ? v.check(value) : null;

  const Input = v.multiline ? "textarea" : "input";
  return (
    <div className="mt-3 rounded-lg border border-border bg-surface-2 p-3">
      <label className="label-mono block text-[10px]">{v.label}</label>
      <Input
        value={value}
        onChange={(e: { target: { value: string } }) => setValue(e.target.value)}
        placeholder={v.placeholder}
        aria-label={v.label}
        rows={v.multiline ? 2 : undefined}
        className="mt-1.5 w-full rounded-md border border-input bg-surface px-2 py-2 font-mono text-xs outline-none focus:border-primary"
      />
      {result ? (
        <p className={`mt-2 text-xs leading-relaxed ${result.ok ? "text-primary" : "text-accent"}`}>
          {result.ok ? "Passes — " : "Would fail — "}
          {result.message}
        </p>
      ) : null}
    </div>
  );
}

function Row({
  item,
  ticked,
  expanded,
  onToggle,
  onExpand,
}: {
  item: ChecklistItem;
  ticked: boolean;
  expanded: boolean;
  onToggle: () => void;
  onExpand: () => void;
}) {
  return (
    <li className="border-b border-border bg-surface last:border-b-0">
      <div className="flex items-start gap-3 p-4">
        <input
          type="checkbox"
          checked={ticked}
          onChange={onToggle}
          disabled={item.status === "done"}
          aria-label={item.task}
          className="mt-0.5 size-4 shrink-0 accent-[var(--color-primary)]"
        />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className={`text-sm ${ticked ? "text-muted-foreground line-through" : ""}`}>
              {item.task}
            </span>
            {item.status === "blocked" ? (
              <span className="label-mono rounded border border-accent/50 bg-accent/10 px-1.5 py-0.5 text-accent">
                Blocked
              </span>
            ) : item.blocking && !ticked ? (
              <span className="label-mono rounded border border-border px-1.5 py-0.5">
                Required
              </span>
            ) : null}
          </div>
          {item.statusNote ? (
            <p className="mt-1 text-xs text-muted-foreground">{item.statusNote}</p>
          ) : null}
          {item.verify ? <Verify item={item} /> : null}
          <button
            onClick={onExpand}
            aria-expanded={expanded}
            className="mt-2 text-left font-display text-xs font-semibold text-primary hover:underline"
          >
            {expanded ? "Hide" : `“${item.clientQuestion}”`}
          </button>
          {expanded ? (
            <p className="mt-2 max-w-2xl text-sm leading-relaxed text-muted-foreground">
              {item.answer}
            </p>
          ) : null}
        </div>
      </div>
    </li>
  );
}
