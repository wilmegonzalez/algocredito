#!/usr/bin/env bash
# H15-02 upgrade, legacy preservation, repeatability and restore in a disposable cluster.
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
source "$ROOT/deployment/scripts/lib/migration-policy.sh"
for tool in initdb pg_ctl createdb psql pg_restore pg_dump sha256sum; do
 command -v "$tool" >/dev/null || { echo "BLOCKED: missing $tool"; exit 1; }
done
WORK="$(mktemp -d /tmp/closing-rounds-upgrade.XXXXXX)"; PORT="$((57000 + RANDOM % 1000))"
cleanup() { pg_ctl -D "$WORK/pg" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"; }
trap cleanup EXIT
export PGGSSENCMODE=disable PGCONNECT_TIMEOUT=5
initdb -D "$WORK/pg" --auth=trust --no-locale -E UTF8 >/dev/null
pg_ctl -D "$WORK/pg" -o "-F -p $PORT -h 127.0.0.1 -k $WORK" -l "$WORK/pg.log" -w start >/dev/null
ADMIN="postgresql://$(id -un)@127.0.0.1:$PORT/postgres"
psql "$ADMIN" -Xq -v ON_ERROR_STOP=1 -c 'CREATE ROLE round_migrator LOGIN NOSUPERUSER NOBYPASSRLS; CREATE ROLE round_runtime LOGIN NOSUPERUSER NOBYPASSRLS; CREATE ROLE round_backup LOGIN NOSUPERUSER BYPASSRLS; GRANT round_runtime TO round_migrator'
createdb -h 127.0.0.1 -p "$PORT" -O round_migrator algocredito_test
URL="postgresql://round_migrator@127.0.0.1:$PORT/algocredito_test"
run() { psql "$URL" -Xq -v ON_ERROR_STOP=1 "$@"; }
app_baseline_artifact_verified "$ROOT/database" algocredito_baseline_v151.backup
pg_restore --exit-on-error --no-owner --no-privileges --dbname="$URL" "$ROOT/database/algocredito_baseline_v151.backup"
TENANT=11111111-1111-4111-8111-111111111152
run <<SQL
BEGIN;
SELECT set_config('app.tenant_id','$TENANT',true);
INSERT INTO organizations(id,name,slug) VALUES('$TENANT','Synthetic rounds upgrade','rounds-upgrade-152');
INSERT INTO operational_day_closures(tenant_id,operational_date,closed_by,closed_at,closing_notes,summary)
VALUES('$TENANT','2001-12-31','22222222-2222-4222-8222-222222222152','2002-01-01T00:00:00Z','Surviving original',
 '{"collectedAmounts":[{"currency":"DOP","amount":"100.25","payments":1},{"currency":"USD","amount":"9.50","payments":1}],"confirmedPayments":2}'),
 ('$TENANT','2002-01-01','22222222-2222-4222-8222-222222222152','2002-01-02T00:00:00Z','Already reopened','{"confirmedPayments":0}');
UPDATE operational_day_closures SET status='REOPENED',reopened_by=closed_by,reopened_at='2002-01-02T01:00:00Z',reopen_reason='Original authorized reason'
 WHERE tenant_id='$TENANT' AND operational_date='2002-01-01';
COMMIT;
SQL
snapshot() { run -Atc "BEGIN; SELECT set_config('app.tenant_id','$TENANT',true); SELECT md5(string_agg(to_jsonb(c)::text,'|' ORDER BY id)) FROM operational_day_closures c WHERE tenant_id='$TENANT'; COMMIT;" | tail -1; }
BEFORE="$(snapshot)"
# Exercise the normal deployment policy, not only psql or maintenance mode.
mkdir "$WORK/bin" "$WORK/log"
cat > "$WORK/bin/systemctl" <<'SH'
#!/usr/bin/env bash
[[ "$1" != show ]] || { echo loaded; exit 0; }
[[ "$1" != is-active ]] || exit 3
exit 1
SH
chmod +x "$WORK/bin/systemctl"
printf 'MIGRATION_DATABASE_URL=%s\n' "$URL" > "$WORK/migration.env"
printf 'DATABASE_URL=postgresql://round_runtime@127.0.0.1:%s/algocredito_test\nAPP_DB_ROLE=round_runtime\n' "$PORT" > "$WORK/app.env"
env PATH="$WORK/bin:$PATH" APP_MIGRATE_SELFTEST=1 APP_INSTANCE_ANCHOR="$WORK/none" \
 MIGRATION_ENV="$WORK/migration.env" APP_ENV="$WORK/app.env" MIGRATION_LOG_DIR="$WORK/log" \
 bash "$ROOT/deployment/scripts/migrate.sh" "$ROOT/database" > "$WORK/rolling.log" 2>&1 || {
 cat "$WORK/rolling.log"; exit 1;
}
echo 'PASS: migrate.sh normal policy, no maintenance flag, schema 151 -> current'
run -f "$ROOT/database/algocredito_preflight_152_operational_closing_rounds.sql"
for attempt in 1 2; do
 run -f "$ROOT/database/algocredito_upgrade_152_operational_closing_rounds.sql"
 run -f "$ROOT/database/algocredito_verify_152_operational_closing_rounds.sql"
 run -f "$ROOT/database/algocredito_preflight_152_operational_closing_rounds.sql"
done
[[ "$(snapshot)" == "$BEFORE" ]] || { echo 'FAIL: pre-upgrade closing changed'; exit 1; }
run -v app_role=round_runtime -f "$ROOT/deployment/scripts/lib/runtime-privileges.sql" >/dev/null
# The pre-152 runtime only knows the current closure row. Its existing
# INSERT/reopen/UPSERT contract must still work; roll the fixture back afterward.
run <<SQL
BEGIN;
SELECT set_config('app.tenant_id','$TENANT',true);
SET LOCAL ROLE round_runtime;
INSERT INTO operational_day_closures(tenant_id,operational_date,closed_by,closing_notes,summary)
 VALUES('$TENANT','2002-01-03','22222222-2222-4222-8222-222222222152','Old runtime close','{"confirmedPayments":0}');
UPDATE operational_day_closures SET status='REOPENED',reopened_by=closed_by,
 reopened_at=CURRENT_TIMESTAMP,reopen_reason='Old runtime reopening'
 WHERE tenant_id='$TENANT' AND operational_date='2002-01-03' AND status='CLOSED';
INSERT INTO operational_day_closures(tenant_id,operational_date,closed_by,closing_notes,summary)
 VALUES('$TENANT','2002-01-03','22222222-2222-4222-8222-222222222152','Old runtime reclose','{"confirmedPayments":0}')
 ON CONFLICT(tenant_id,operational_date) DO UPDATE SET status='CLOSED',closed_by=EXCLUDED.closed_by,
 closed_at=CURRENT_TIMESTAMP,closing_notes=EXCLUDED.closing_notes,summary=EXCLUDED.summary,
 reopened_by=NULL,reopened_at=NULL,reopen_reason=NULL WHERE operational_day_closures.status='REOPENED';
DO \$\$ BEGIN
 IF (SELECT status FROM operational_day_closures WHERE operational_date='2002-01-03')<>'CLOSED'
 OR (SELECT count(*) FROM operational_day_closing_rounds WHERE operational_date='2002-01-03')<>2 THEN
  RAISE EXCEPTION 'Pre-152 closure contract failed';
 END IF;
END \$\$;
SELECT set_config('app.tenant_id','33333333-3333-4333-8333-333333333152',true);
DO \$\$ BEGIN
 IF EXISTS(SELECT 1 FROM operational_day_closing_rounds) OR EXISTS(SELECT 1 FROM operational_day_round_reopenings) THEN
  RAISE EXCEPTION 'History visible outside tenant';
 END IF;
END \$\$;
ROLLBACK;
-- Even the table owner must hit the protective trigger; this is not an ACL test.
DO \$\$ BEGIN
 BEGIN
  TRUNCATE TABLE operational_day_closing_rounds CASCADE;
  RAISE EXCEPTION 'Protective TRUNCATE trigger did not reject the operation';
 EXCEPTION WHEN check_violation THEN NULL;
 END;
END \$\$;
SQL
[[ "$(snapshot)" == "$BEFORE" ]] || { echo 'FAIL: legacy contract test changed original data'; exit 1; }
echo 'PASS: pre-152 closure SQL contract, cross-tenant RLS and owner TRUNCATE rejection'
run <<SQL
BEGIN;
SELECT set_config('app.tenant_id','$TENANT',true);
DO \$\$ BEGIN
 IF (SELECT count(*) FROM operational_day_closing_rounds WHERE provenance='LEGACY' AND round_number=0)<>2
 OR (SELECT count(*) FROM operational_day_round_reopenings)<>1 THEN RAISE EXCEPTION 'Legacy evidence incorrectly reconstructed'; END IF;
 IF EXISTS(SELECT 1 FROM operational_day_closing_rounds r JOIN operational_day_closures c ON c.tenant_id=r.tenant_id AND c.id=r.closure_id
  WHERE (r.summary,r.closed_by,r.closed_at,r.closing_notes) IS DISTINCT FROM (c.summary,c.closed_by,c.closed_at,c.closing_notes)) THEN RAISE EXCEPTION 'Legacy content differs'; END IF;
END \$\$;
SET LOCAL ROLE round_runtime;
UPDATE operational_day_closures SET status='CLOSED',reopened_by=NULL,reopened_at=NULL,reopen_reason=NULL,closed_at=now(),summary='{"confirmedPayments":3}'
 WHERE tenant_id='$TENANT' AND operational_date='2002-01-01';
DO \$\$ BEGIN
 IF (SELECT count(*) FROM operational_day_closing_rounds)<>3 OR (SELECT count(*) FROM operational_day_closing_rounds WHERE round_number=1 AND provenance='CONFIRMED')<>1 THEN
  RAISE EXCEPTION 'Reclose did not preserve legacy'; END IF;
 IF has_table_privilege(current_user,'operational_day_closing_rounds','INSERT') OR has_table_privilege(current_user,'operational_day_round_reopenings','UPDATE')
 OR has_function_privilege('public','operational_round_capture_152()','EXECUTE') THEN RAISE EXCEPTION 'History privileges too broad'; END IF;
END \$\$;
COMMIT;
SQL
# Real logical backup/restore: no privileges, new ownership, canonical ACL reapplied.
run -c "GRANT USAGE ON SCHEMA public TO round_backup; GRANT SELECT ON ALL TABLES IN SCHEMA public TO round_backup; GRANT SELECT ON ALL SEQUENCES IN SCHEMA public TO round_backup"
pg_dump "postgresql://round_backup@127.0.0.1:$PORT/algocredito_test" -Fc --no-owner --no-privileges -f "$WORK/rounds.backup"
createdb -h 127.0.0.1 -p "$PORT" -O round_migrator round_restore
RESTORED="postgresql://round_migrator@127.0.0.1:$PORT/round_restore"
pg_restore --exit-on-error --no-owner --no-privileges --dbname="$RESTORED" "$WORK/rounds.backup"
psql "$RESTORED" -Xq -v ON_ERROR_STOP=1 -f "$ROOT/database/algocredito_verify_152_operational_closing_rounds.sql"
psql "$RESTORED" -Xq -v ON_ERROR_STOP=1 -v app_role=round_runtime -f "$ROOT/deployment/scripts/lib/runtime-privileges.sql" >/dev/null
history_digest() { psql "$1" -XAtq -v ON_ERROR_STOP=1 -c "BEGIN; SELECT set_config('app.tenant_id','$TENANT',true); SELECT md5(string_agg(item,'|' ORDER BY item)) FROM (SELECT to_jsonb(r)::text item FROM operational_day_closing_rounds r UNION ALL SELECT to_jsonb(x)::text FROM operational_day_round_reopenings x) h; COMMIT;" | tail -1; }
[[ "$(history_digest "$URL")" == "$(history_digest "$RESTORED")" ]] || { echo 'FAIL: restore changed history'; exit 1; }
RUNTIME="postgresql://round_runtime@127.0.0.1:$PORT/round_restore"
psql "$RUNTIME" -Xq -v ON_ERROR_STOP=1 <<SQL
BEGIN;
SELECT set_config('app.tenant_id','$TENANT',true);
DO \$\$ BEGIN
 IF (SELECT count(*) FROM operational_day_closing_rounds)<>3 OR has_table_privilege(current_user,'operational_day_closing_rounds','UPDATE')
 OR has_table_privilege(current_user,'operational_day_closing_rounds','DELETE') OR has_table_privilege(current_user,'operational_day_closing_rounds','TRUNCATE') THEN RAISE EXCEPTION 'Restored runtime history is invalid'; END IF;
END \$\$;
UPDATE operational_day_closures SET status='REOPENED',reopened_by=closed_by,reopened_at=now(),reopen_reason='Restored authorized reopening'
 WHERE tenant_id='$TENANT' AND operational_date='2002-01-01';
UPDATE operational_day_closures SET status='CLOSED',reopened_by=NULL,reopened_at=NULL,reopen_reason=NULL,closed_at=now(),summary='{"confirmedPayments":4}'
 WHERE tenant_id='$TENANT' AND operational_date='2002-01-01';
DO \$\$ BEGIN IF (SELECT count(*) FROM operational_day_closing_rounds)<>4 THEN RAISE EXCEPTION 'Restored trigger did not preserve rounds'; END IF; END \$\$;
COMMIT;
SQL
echo 'PASS: 151 → 152, exact legacy snapshots, repeated migration, no invented rounds, runtime ACL/RLS, backup/restore and new rounds after restore'
