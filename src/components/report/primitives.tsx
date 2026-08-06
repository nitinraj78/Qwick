import { cn } from "@/lib/utils";

export function Stars({ value, className }: { value: number; className?: string }) {
  const filled = Math.max(0, Math.min(5, Math.round(value)));
  return (
    <span className={cn("font-mono text-sm tracking-widest text-primary", className)}>
      {"★".repeat(filled)}
      <span className="text-muted-foreground">{"☆".repeat(5 - filled)}</span>
    </span>
  );
}

export function Meter({ label, value }: { label: string; value: number }) {
  const pct = Math.max(0, Math.min(100, Math.round(value)));
  return (
    <div>
      <div className="flex items-baseline justify-between">
        <span className="label-mono">{label}</span>
        <span className="font-mono text-sm text-foreground">{pct}%</span>
      </div>
      <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-secondary">
        <div className="h-full rounded-full bg-primary" style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

export function Panel({
  agent,
  title,
  subtitle,
  children,
  className,
}: {
  agent?: string;
  title: string;
  subtitle?: string;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <section className={cn("panel p-6 md:p-8", className)}>
      <header className="mb-6 border-b border-border pb-4">
        {agent ? <div className="label-mono mb-2 text-primary">{agent}</div> : null}
        <h2 className="text-xl font-semibold md:text-2xl">{title}</h2>
        {subtitle ? <p className="mt-1 text-sm text-muted-foreground">{subtitle}</p> : null}
      </header>
      {children}
    </section>
  );
}

export function Chip({ children }: { children: React.ReactNode }) {
  return (
    <span className="rounded-md border border-border bg-surface-2 px-2.5 py-1 text-xs text-foreground">
      {children}
    </span>
  );
}

export function Field({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="border-t border-border py-3 first:border-t-0 first:pt-0">
      <div className="label-mono">{label}</div>
      <div className="mt-1.5 text-sm leading-relaxed text-foreground">{value}</div>
    </div>
  );
}

/**
 * The only way an absent value reaches the screen.
 *
 * A blocked panel must teach, not just refuse: every reason names the input
 * that would unlock it. This replaces the previous behaviour, where a missing
 * measurement was filled in by the model and rendered identically to a real
 * one.
 */
export function NotEnoughData({
  agent,
  title,
  reason,
  unlocks,
}: {
  agent?: string;
  title: string;
  reason: string;
  unlocks?: string;
}) {
  return (
    <section className="panel border-dashed p-6 md:p-8">
      <header className="mb-4 border-b border-border pb-4">
        {agent ? <div className="label-mono mb-2 text-muted-foreground">{agent}</div> : null}
        <div className="flex flex-wrap items-center gap-3">
          <h2 className="text-xl font-semibold text-muted-foreground md:text-2xl">{title}</h2>
          <span className="label-mono rounded-md border border-border bg-surface-2 px-2 py-1">
            Not enough data
          </span>
        </div>
      </header>
      <p className="text-sm leading-relaxed text-muted-foreground">{reason}</p>
      {unlocks ? (
        <p className="mt-3 text-sm leading-relaxed text-foreground">
          <span className="label-mono text-primary">To unlock</span>
          <br />
          {unlocks}
        </p>
      ) : null}
    </section>
  );
}

/** A single signal inside a panel that has no measurement behind it. */
export function NotMeasured({ label, reason }: { label: string; reason: string }) {
  return (
    <div>
      <div className="flex items-baseline justify-between gap-4">
        <span className="label-mono">{label}</span>
        <span className="label-mono text-muted-foreground">Not measured</span>
      </div>
      <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">{reason}</p>
    </div>
  );
}
