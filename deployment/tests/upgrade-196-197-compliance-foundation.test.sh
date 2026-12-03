#!/usr/bin/env bash
# Disposable only: canonical196 ->197 (Cumplimiento C1). Datos anteriores intactos,
# catálogos publicados, guardas y privilegios del runtime, repetición y restauración.
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
source "$ROOT/deployment/scripts/lib/migration-policy.sh"
WORK="$(mktemp -d /tmp/ac-compliance197-upgrade.XXXXXX)"; PORT="$((60500+RANDOM%400))"
trap 'pg_ctl -D "$WORK/pg" stop -m immediate >/dev/null 2>&1 || true;rm -rf "$WORK"' EXIT
export PGGSSENCMODE=disable PGCONNECT_TIMEOUT=5
initdb -D "$WORK/pg" --auth=trust --no-locale -E UTF8 >/dev/null
pg_ctl -D "$WORK/pg" -o "-F -p $PORT -h 127.0.0.1 -k $WORK" -l "$WORK/pg.log" -w start >/dev/null
createdb -h127.0.0.1 -p "$PORT" compliance197_upgrade_test
export DATABASE_URL="postgresql://$(id -un)@127.0.0.1:$PORT/compliance197_upgrade_test"
app_baseline_artifact_verified "$ROOT/database" algocredito_baseline_v196.backup
pg_restore --exit-on-error --no-owner --no-privileges -d "$DATABASE_URL" "$ROOT/database/algocredito_baseline_v196.backup"
export DOTENV_CONFIG_PATH=/dev/null NODE_ENV=test APP_TEST_DISPOSABLE_DATABASE=1 APP_TEST_DATABASE_URL="$DATABASE_URL" APP_TEST_USE_TCP=1
export JWT_SECRET=operational-isolated-tests-never-production-0001
(cd "$ROOT/backend"; node --import tsx test/fixtures/customer-account-fees-upgrade.ts >/dev/null)
hashes(){ psql "$DATABASE_URL" -XAtq -v ON_ERROR_STOP=1 <<'SQL'
SELECT table_name||':'||(xpath('/row/h/text()',query_to_xml(format(
 'SELECT coalesce(md5(string_agg(to_jsonb(t)::text,chr(10) ORDER BY to_jsonb(t)::text)),''-'') AS h FROM %I t',table_name),false,true,'')))[1]::text
FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE'
AND table_name NOT IN ('schema_migrations') AND table_name NOT LIKE 'compliance\_%' ORDER BY 1;
SQL
}
hashes > "$WORK/before"
[[ "$(wc -l < "$WORK/before")" -gt 280 ]]
# El preflight rechaza una base que no está en 196.
bash "$ROOT/database/migrate-local.sh" > "$WORK/migrate.log" 2>&1 || { cat "$WORK/migrate.log";exit 1; }
[[ "$(psql "$DATABASE_URL" -XAtqc 'SELECT max(version) FROM schema_migrations')" == 197 ]]
hashes > "$WORK/after"; diff "$WORK/before" "$WORK/after"
[[ "$(psql "$DATABASE_URL" -XAtqc "SELECT count(*) FROM compliance_institution_types WHERE jurisdiction='DO'")" == 6 ]]
[[ "$(psql "$DATABASE_URL" -XAtqc "SELECT statutory_status||'|'||coalesce(supervisor_code,'-') FROM compliance_institution_types WHERE code='PRIVATE_LENDER'")" == 'NOT_LISTED|-' ]]
[[ "$(psql "$DATABASE_URL" -XAtqc "SELECT count(*) FROM compliance_regulatory_profiles")" == 0 ]]
# Ninguna empresa existente queda designada ni con perfil: nada se activa solo.
[[ "$(psql "$DATABASE_URL" -XAtqc "SELECT count(*) FROM compliance_officer_designations")" == 0 ]]
if psql "$DATABASE_URL" -Xq -v ON_ERROR_STOP=1 -f "$ROOT/database/algocredito_preflight_197_compliance_foundation.sql" >/dev/null 2>&1; then
  echo 'FAIL: el preflight197 aceptó una base ya en197'; exit 1; fi
psql "$DATABASE_URL" -Xq -v ON_ERROR_STOP=1 -f "$ROOT/database/algocredito_upgrade_197_compliance_foundation.sql" >/dev/null 2>&1
psql "$DATABASE_URL" -Xq -v ON_ERROR_STOP=1 -f "$ROOT/database/algocredito_verify_197_compliance_foundation.sql" >/dev/null
hashes > "$WORK/replayed"; diff "$WORK/before" "$WORK/replayed"
# Runtime no dueño con los privilegios canónicos: lee catálogos, no los escribe; no borra registros.
psql "$DATABASE_URL" -Xq -v ON_ERROR_STOP=1 -c "CREATE ROLE ac197_runtime LOGIN NOSUPERUSER NOBYPASSRLS"
psql "$DATABASE_URL" -Xq -v ON_ERROR_STOP=1 -v app_role=ac197_runtime -f "$ROOT/deployment/scripts/lib/runtime-privileges.sql" >/dev/null
RT="postgresql://ac197_runtime@127.0.0.1:$PORT/compliance197_upgrade_test"
[[ "$(psql "$RT" -XAtqc "SELECT count(*) FROM compliance_retention_rules")" == 3 ]]
for stmt in "DELETE FROM compliance_retention_rules" "DELETE FROM compliance_officer_designations" "DELETE FROM compliance_audit_events" \
  "UPDATE compliance_audit_events SET detail='{}'" "SELECT compliance_protect_confidential_table_197('compliance_policies'::regclass)"; do
  if psql "$RT" -XAtqc "$stmt" >/dev/null 2>&1; then echo "FAIL: el runtime pudo: $stmt"; exit 1; fi
done
pg_dump -Fc --no-owner --no-privileges "$DATABASE_URL" > "$WORK/post.backup"
createdb -h127.0.0.1 -p "$PORT" compliance197_restore_test
export DATABASE_URL="postgresql://$(id -un)@127.0.0.1:$PORT/compliance197_restore_test"
pg_restore --exit-on-error --no-owner --no-privileges -d "$DATABASE_URL" "$WORK/post.backup"
psql "$DATABASE_URL" -Xq -v ON_ERROR_STOP=1 -f "$ROOT/database/algocredito_verify_197_compliance_foundation.sql" >/dev/null
hashes > "$WORK/restored"; diff "$WORK/before" "$WORK/restored"
echo "PASS:196->197, $(wc -l < "$WORK/before" | tr -d ' ') old tables unchanged, catalogs published, runtime limits, SQL repeatable and restore verified."
