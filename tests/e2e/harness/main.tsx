/**
 * Component harness.
 *
 * The report screens only mount once a real report exists, which needs API
 * credentials the sandbox does not have — so until now every UI change was
 * shipped on a typecheck and a hope. This mounts one component against the
 * real stylesheet and the real design tokens, so a browser can be pointed at
 * it and asked whether the thing actually works.
 *
 * It is a test rig, not a route. It is never bundled into the application.
 */
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "../../../src/styles.css";
import { ResultsImport } from "../../../src/components/report/ResultsImport";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <main className="mx-auto max-w-4xl p-8">
      <ResultsImport />
    </main>
  </StrictMode>,
);
