/**
 * Component harness.
 *
 * The report screens only mount once a real report exists, which needs API
 * credentials the sandbox does not have — so until this existed every UI
 * change shipped on a typecheck and a hope. This mounts one component against
 * the real stylesheet and the real design tokens, so a browser can be pointed
 * at it and asked whether the thing actually works.
 *
 * Which component is chosen by ?c= so one rig serves every screen.
 * It is a test rig, not a route. It is never bundled into the application.
 */
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "../../../src/styles.css";
import { ResultsImport } from "../../../src/components/report/ResultsImport";
import { SalesAttribution } from "../../../src/components/report/SalesAttribution";
import { adGroupSeedsFromReport } from "../../../src/lib/results/pack";

const which = new URLSearchParams(window.location.search).get("c") ?? "results";

/**
 * A report stub carrying only what the results screen reads: the context
 * hints Qwick's own research produced. The screen used to say "No ad groups
 * to write" on an account that had a full opportunity map one screen away,
 * so the rig now proves the ad groups reach it.
 */
const REPORT = {
  url: "https://www.dermasuri.com/",
  business: { companyName: "Dermasuri" },
  adsReadiness: {
    contextHints: [
      { hint: "how do i prep skin for streak-free self tanner", audience: "Self-Tanning Enthusiasts", strength: 4 },
      { hint: "where can i buy a keratosis mitt", audience: "Ready to buy", strength: 5 },
      { hint: "exfoliating mitt vs scrub", audience: "Sustainable Beauty Shoppers", strength: 3 },
    ],
  },
  adSimulations: [],
} as never;

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <main className="mx-auto max-w-4xl p-8">
      {which === "attribution" ? (
        <SalesAttribution
          platformConversions={[
            // Deliberately mismatched, so the rig exercises both diagnoses:
            // the platform over-counting (duplicate events) and under-counting
            // (blocked tracking). Agreement is the uninteresting case.
            { externalAdGroupId: "ag_decision", conversions: 4 },
            { externalAdGroupId: "ag_awareness", conversions: 0 },
          ]}
        />
      ) : (
        <ResultsImport report={REPORT} adGroups={adGroupSeedsFromReport(REPORT)} />
      )}
    </main>
  </StrictMode>,
);
