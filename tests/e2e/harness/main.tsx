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

const which = new URLSearchParams(window.location.search).get("c") ?? "results";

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
        <ResultsImport />
      )}
    </main>
  </StrictMode>,
);
