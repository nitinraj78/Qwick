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
