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
