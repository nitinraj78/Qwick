import { useState } from "react";

function formatDate(iso: string) {
  const d = new Date(iso);
  const months = [
    "Jan",
    "Feb",
    "Mar",
    "Apr",
    "May",
    "Jun",
    "Jul",
    "Aug",
    "Sep",
    "Oct",
    "Nov",
    "Dec",
  ];
  return `${d.getUTCDate()} ${months[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

export function ShareBar({
  slug,
  cached,
  generatedAt,
  running,
  status,
  onRerun,
}: {
  slug: string | null;
  cached: boolean;
  generatedAt: string | null;
  running: boolean;
  status: string;
  onRerun: () => void;
}) {
  const [copied, setCopied] = useState(false);

  const copy = async () => {
    if (!slug || typeof window === "undefined") return;
    await navigator.clipboard.writeText(`${window.location.origin}/r/${slug}`);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <div className="panel flex flex-wrap items-center gap-x-6 gap-y-3 p-4">
      <div className="flex items-center gap-2">
        <span
          className={`size-2 rounded-full ${running ? "animate-pulse bg-accent" : "bg-primary"}`}
        />
        <span className="label-mono">
          {running ? status || "Running" : cached ? "Saved report" : "Analysis complete"}
        </span>
      </div>

      {generatedAt ? (
        <span className="font-mono text-xs text-muted-foreground">
          Generated {formatDate(generatedAt)}
        </span>
      ) : null}

      <div className="ml-auto flex flex-wrap items-center gap-2">
        {slug ? (
          <>
            <code className="rounded-md border border-border bg-surface-2 px-3 py-1.5 font-mono text-xs text-muted-foreground">
              /r/{slug}
            </code>
            <button
              onClick={copy}
              className="h-9 rounded-lg border border-border px-4 font-display text-xs font-semibold hover:border-primary hover:text-primary"
            >
              {copied ? "Link copied" : "Copy share link"}
            </button>
          </>
        ) : null}
        <button
          onClick={onRerun}
          disabled={running}
          className="h-9 rounded-lg bg-primary px-4 font-display text-xs font-semibold text-primary-foreground disabled:opacity-40"
        >
          Re-run analysis
        </button>
      </div>
    </div>
  );
}
