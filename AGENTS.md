# Working in this repository

## Verify before you claim

`npm run typecheck && npm test && npm run build` must all pass before anything
is described as done. A build exit code proves compilation, nothing more.

For changes that touch the running app, also run the browser regression check
in `tests/e2e/` against `main` and against your branch and diff the two JSON
outputs. Behaviour that differs is a regression to explain.

For schema changes, `supabase/tests/run.sh` applies every migration to a
throwaway Postgres and asserts the model's invariants with real inserts.

## Show nothing you cannot evidence

`src/lib/report/evidence-gate.ts` is the single gate. A number reaches the
screen only if something measured it; everything else renders as "not enough
data" with a reason that names the input which would unlock it.

Do not add a required field to a model-facing Zod schema for a value nothing
measures. That is how the fabricated ROI figures, competitor scores and ad
scorecards got in: the schema demanded a number and the prompt forbade an empty
answer, so the model supplied one.

## Platform facts

`src/lib/platform/openai-ads-facts.ts` is the only place a platform field name,
enum or limit may be written down, and each carries its evidence tier and
source. Assumptions that are not verified are values in that file with
`verified: false`, so an adapter can report its own readiness honestly.

## Money and identifiers

Money is an integer number of micros plus an explicit currency. Never a float.
Internal Qwick IDs and Ads Manager IDs never share a column.
