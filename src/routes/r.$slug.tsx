import { createFileRoute, Link, notFound } from "@tanstack/react-router";
import { getSharedReport } from "@/lib/analyze.functions";
import { ReportView } from "@/components/report/ReportView";

export const Route = createFileRoute("/r/$slug")({
  loader: async ({ params }) => {
    const saved = await getSharedReport({ data: { slug: params.slug } });
    if (!saved) throw notFound();
    return saved;
  },
  head: ({ loaderData }) => {
    const name = loaderData?.report.business.companyName ?? "This business";
    const score = loaderData?.report.score.total ?? 0;
    const title = `${name} scores ${Math.round(score)}/100 inside AI conversations`;
    const description = `ZeroClick AI report for ${name}: measured AI mention rate, competitor share, opportunities and sponsored-ad simulations inside AI assistant answers.`;
    return {
      meta: [
        { title },
        { name: "description", content: description },
        { property: "og:title", content: title },
        { property: "og:description", content: description },
        { property: "og:type", content: "article" },
        { name: "twitter:card", content: "summary_large_image" },
      ],
    };
  },
  errorComponent: () => (
    <Shell>
      <div className="panel p-8">
        <h1 className="text-xl font-semibold text-destructive">Report unavailable</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          This report could not be loaded. It may have been removed.
        </p>
      </div>
    </Shell>
  ),
  notFoundComponent: () => (
    <Shell>
      <div className="panel p-8">
        <h1 className="text-xl font-semibold">Report not found</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          That share link does not point to a saved report.
        </p>
        <Link
          to="/"
          className="mt-6 inline-flex h-11 items-center rounded-lg bg-primary px-6 font-display text-sm font-semibold text-primary-foreground"
        >
          Run a new analysis
        </Link>
      </div>
    </Shell>
  ),
  component: SharedReportPage,
});

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <main className="relative min-h-screen">
      <div className="pointer-events-none absolute inset-x-0 top-0 h-80 grid-backdrop opacity-60" />
      <div className="relative mx-auto max-w-7xl px-6 pb-24">
        <nav className="flex flex-wrap items-center justify-between gap-4 py-8">
          <Link to="/" className="flex items-center gap-2.5">
            <span className="grid size-8 place-items-center rounded-md bg-primary font-display text-sm font-bold text-primary-foreground">
              0
            </span>
            <span className="font-display text-lg font-semibold">ZeroClick AI</span>
          </Link>
          <Link
            to="/"
            className="h-10 rounded-lg bg-primary px-5 font-display text-sm font-semibold leading-10 text-primary-foreground"
          >
            Analyze your site
          </Link>
        </nav>
        {children}
      </div>
    </main>
  );
}

function SharedReportPage() {
  const saved = Route.useLoaderData();

  return (
    <Shell>
      <header className="mb-8">
        <div className="label-mono">Shared intelligence report</div>
        <h1 className="mt-2 break-all text-3xl font-bold md:text-4xl">{saved.report.url}</h1>
      </header>
      <ReportView report={saved.report} />
    </Shell>
  );
}
