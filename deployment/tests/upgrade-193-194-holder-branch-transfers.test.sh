#!/usr/bin/env bash
# Disposable only: canonical193 ->194 (transferencias entre sucursales), old rows untouched, guards replaced, replay and restore.
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
source "$ROOT/deployment/scripts/lib/migration-policy.sh"
WORK="$(mktemp -d /tmp/ac-branch194-upgrade.XXXXXX)"; PORT="$((60500+RANDOM%400))"
trap 'pg_ctl -D "$WORK/pg" stop -m immediate >/dev/null 2>&1 || true;rm -rf "$WORK"' EXIT
export PGGSSENCMODE=disable PGCONNECT_TIMEOUT=5
initdb -D "$WORK/pg" --auth=trust --no-locale -E UTF8 >/dev/null
pg_ctl -D "$WORK/pg" -o "-F -p $PORT -h 127.0.0.1 -k $WORK" -l "$WORK/pg.log" -w start >/dev/null
createdb -h127.0.0.1 -p "$PORT" branch194_upgrade_test
export DATABASE_URL="postgresql://$(id -un)@127.0.0.1:$PORT/branch194_upgrade_test"
app_baseline_artifact_verified "$ROOT/database" algocredito_baseline_v193.backup
pg_restore --exit-on-error --no-owner --no-privileges -d "$DATABASE_URL" "$ROOT/database/algocredito_baseline_v193.backup"
export DOTENV_CONFIG_PATH=/dev/null NODE_ENV=test APP_TEST_DISPOSABLE_DATABASE=1 APP_TEST_DATABASE_URL="$DATABASE_URL" APP_TEST_USE_TCP=1
export JWT_SECRET=operational-isolated-tests-never-production-0001
(cd "$ROOT/backend"; node --import tsx test/fixtures/customer-account-fees-upgrade.ts >/dev/null)
hashes(){ psql "$DATABASE_URL" -XAtq -v ON_ERROR_STOP=1 <<'SQL'
SELECT table_name||':'||(xpath('/row/h/text()',query_to_xml(format(
 'SELECT coalesce(md5(string_agg(to_jsonb(t)::text,chr(10) ORDER BY to_jsonb(t)::text)),''-'') AS h FROM %I t',table_name),false,true,'')))[1]::text
FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE'
AND table_name NOT IN ('schema_migrations') ORDER BY 1;
SQL
}
hashes > "$WORK/before"
[[ "$(psql "$DATABASE_URL" -XAtqc "SELECT position('ACCOUNT_TRANSFER_BRANCH_HOLDER_MISMATCH' IN pg_get_functiondef('public.customer_account_transfer_guard_169()'::regprocedure))>0")" == t ]]
[[ "$(wc -l < "$WORK/before")" -gt 280 ]]
psql "$DATABASE_URL" -XAtqc "SELECT pg_get_functiondef('customer_account_transfer_complete_169()'::regprocedure)" > "$WORK/completion-before"
bash "$ROOT/database/migrate-local.sh" > "$WORK/migrate.log" 2>&1 || { cat "$WORK/migrate.log";exit 1; }
[[ "$(psql "$DATABASE_URL" -XAtqc 'SELECT max(version) FROM schema_migrations')" == 194 ]]
[[ "$(psql "$DATABASE_URL" -XAtqc "SELECT position('ACCOUNT_TRANSFER_BRANCH_HOLDER_MISMATCH' IN pg_get_functiondef('public.customer_account_transfer_guard_169()'::regprocedure))=0 AND position('dest_branch' IN pg_get_functiondef('public.customer_account_transfer_complete_169()'::regprocedure))>0")" == t ]]
hashes > "$WORK/after"; diff "$WORK/before" "$WORK/after"
psql "$DATABASE_URL" -XAtqc "SELECT pg_get_functiondef('customer_account_transfer_complete_169()'::regprocedure)" > "$WORK/completion-after"
diff "$WORK/completion-before" "$WORK/completion-after"
psql "$DATABASE_URL" -Xq -v ON_ERROR_STOP=1 -f "$ROOT/database/algocredito_upgrade_194_customer_account_holder_branch_transfers.sql" >/dev/null
psql "$DATABASE_URL" -Xq -v ON_ERROR_STOP=1 -f "$ROOT/database/algocredito_verify_194_customer_account_holder_branch_transfers.sql" >/dev/null
hashes > "$WORK/replayed"; diff "$WORK/before" "$WORK/replayed"
pg_dump -Fc --no-owner --no-privileges "$DATABASE_URL" > "$WORK/post.backup"
createdb -h127.0.0.1 -p "$PORT" branch194_restore_test
export DATABASE_URL="postgresql://$(id -un)@127.0.0.1:$PORT/branch194_restore_test"
pg_restore --exit-on-error --no-owner --no-privileges -d "$DATABASE_URL" "$WORK/post.backup"
psql "$DATABASE_URL" -Xq -v ON_ERROR_STOP=1 -f "$ROOT/database/algocredito_verify_194_customer_account_holder_branch_transfers.sql" >/dev/null
hashes > "$WORK/restored"; diff "$WORK/before" "$WORK/restored"
echo "PASS:193->194, $(wc -l < "$WORK/before" | tr -d ' ') old tables unchanged, SQL repeatable and restore verified."
