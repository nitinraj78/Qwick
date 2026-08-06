#!/usr/bin/env bash
# Apply every migration to a throwaway Postgres and assert the model's
# invariants with real inserts. Requires a running Postgres and psql.
#
#   PGHOST=/tmp PGPORT=5433 PGUSER=postgres ./supabase/tests/run.sh
set -euo pipefail
DB="${QWICK_TEST_DB:-qwick_verify}"
HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"

psql -q -c "drop database if exists ${DB};" -c "create database ${DB};"
psql -q -d "$DB" -v ON_ERROR_STOP=1 -f "$HERE/supabase_stub.sql"
for m in "$ROOT"/supabase/migrations/*.sql; do
  echo "» $(basename "$m")"
  psql -q -d "$DB" -v ON_ERROR_STOP=1 -f "$m"
done
psql -d "$DB" -v ON_ERROR_STOP=1 -f "$HERE/canonical_model_invariants.sql"
