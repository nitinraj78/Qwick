# End-to-end cross-check

`audit-crosscheck.py` drives the running app with Playwright. It does two jobs:

1. **Regression.** Run it against `main` and against a feature branch, then diff
   the two JSON outputs. Behaviour that differs is a regression to explain.
2. **Audit verification.** Several claims in `QWICK_IMPLEMENTATION_AUDIT.md`
   were made by reading source. This script confirms them against the DOM the
   user actually sees, so the audit is evidence-backed rather than
   inference-backed.

No Supabase or model credentials are needed. Their absence is part of what is
tested: the app must fail into a visible, retryable error state rather than a
blank page or a hang.

```bash
python3 <skills>/webapp-testing/scripts/with_server.py \
  --server "npx vite dev --port 5190 --host 127.0.0.1 --strictPort" --port 5190 \
  -- python3 tests/e2e/audit-crosscheck.py http://127.0.0.1:5190 main /tmp/main.json
```

Then `diff <(jq -S .checks /tmp/main.json) <(jq -S .checks /tmp/branch.json)`.

## Two traps this script had to work around

- `inner_text` returns text as **rendered**, and the `label-mono` utility applies
  `text-transform: uppercase`. Comparing sub-metric labels case-sensitively
  produced a false negative. Compare case-insensitively.
- Without credentials the first server function fails in milliseconds, so the
  progress UI is gone before a browser assertion can see it. The pipeline starts
  in a client effect, so the **server-rendered HTML** is the progress state —
  read it over plain HTTP instead of racing the client.

Also: always use `--strictPort`. A stale dev server from an earlier crashed run
will happily answer on a port Vite then silently vacates, which produces results
from the wrong codebase.

## results-import.py — browser evidence for the "Did it work" screen

Every earlier UI slice shipped on a typecheck, because `ReportView` only mounts
once a real report exists and that needs credentials the sandbox lacks. The
harness under `tests/e2e/harness/` fixes that: it mounts a single component
against the real stylesheet with plain Vite — no TanStack Start, no Nitro, no
server entry — so a browser can be pointed at it.

```
npx vite --config tests/e2e/harness/vite.config.ts --port 5199 --strictPort &
python3 tests/e2e/results-import.py
```

`--strictPort` is not optional. A dev server left running on a vacated port
answers happily and you test the wrong build; that has already cost this
project once.

Two traps this file already accounts for:

- `inner_text` returns CSS-transformed text, so a label styled uppercase comes
  back uppercase whatever the source says. Compare case-insensitively.
- Assertions must be checked against a deliberate break. Each one here was
  confirmed to fail when the behaviour it names is removed.

## sales-attribution.py — browser evidence for the attribution screen

```
npx vite --config tests/e2e/harness/vite.config.ts --port 5199 --strictPort &
python3 tests/e2e/sales-attribution.py
```

The harness picks a component from `?c=` — `?c=attribution` mounts
`SalesAttribution`, anything else mounts `ResultsImport`.

24 assertions, and the ones that matter are the security and arithmetic ones:
the API key is never in browser code, the email is hashed before it is sent,
the amount is minor units, and the two conversion sources are shown side by
side rather than summed. The harness feeds deliberately mismatched platform
counts so both reconciliation diagnoses are exercised — agreement is the
uninteresting case and would hide a broken branch.
