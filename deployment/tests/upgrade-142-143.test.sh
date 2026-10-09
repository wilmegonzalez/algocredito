#!/usr/bin/env bash
# Upgrade real 142 -> 143 (estados financieros) sobre una empresa con plan de
# cuentas inicializado: la migración siembra sus mapeos de presentación desde
# su propio árbol, sin códigos fijos, y el rol runtime puede consultarlos.
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
# shellcheck source=../scripts/lib/migration-policy.sh
source "$ROOT/deployment/scripts/lib/migration-policy.sh"
WORK="$(mktemp -d /tmp/algocredito-upgrade-143.XXXXXX)"
PORT="$((56000 + RANDOM % 1000))"
mkdir -p "$WORK/socket"
cleanup() {
  pg_ctl -D "$WORK/pg" stop -m immediate >/dev/null 2>&1 || true
  rm -rf "$WORK"
}
trap cleanup EXIT INT TERM
fail() { printf 'FALLO upgrade 142->143: %s\n' "$*" >&2; exit 1; }
for executable in initdb pg_ctl createdb pg_restore psql sha256sum; do
  command -v "$executable" >/dev/null || { echo "OMITIDA: falta $executable."; exit 0; }
done

# El baseline v142 se distribuye fuera de Git; su huella sí está versionada.
BASELINE="$ROOT/database/algocredito_baseline_v142.backup"
[[ -s "$BASELINE" ]] || fail "falta $BASELINE (se genera con build-baseline-from-history.sh en la revisión 142)."
app_baseline_artifact_verified "$ROOT/database" algocredito_baseline_v142.backup \
  || fail "el baseline v142 local no coincide con su huella."

initdb -D "$WORK/pg" --auth=trust --no-locale >/dev/null
pg_ctl -D "$WORK/pg" -o "-F -p $PORT -k $WORK/socket" -l "$WORK/postgres.log" -w start >/dev/null
createdb -h "$WORK/socket" -p "$PORT" algocredito_upgrade_143_test
URL="postgresql://$(id -un)@localhost:$PORT/algocredito_upgrade_143_test?host=$WORK/socket"
pg_restore --dbname="$URL" "$BASELINE"
[[ "$(psql "$URL" -Atqc 'SELECT max(version) FROM schema_migrations')" == 142 ]] || fail "la base no está en 142."

TENANT=11111111-1111-4111-8111-111111111143
OWNER=22222222-2222-4222-8222-222222222143
ROLE=33333333-3333-4333-8333-333333333143
psql "$URL" -X -v ON_ERROR_STOP=1 -q <<SQL
INSERT INTO organizations (id,name,slug,currency,timezone) VALUES ('$TENANT','Upgrade 143','upgrade-143','DOP','America/Santo_Domingo');
SELECT set_config('app.tenant_id','$TENANT',false);
INSERT INTO users (id,name,username,email,password_hash) VALUES ('$OWNER','Propietario','owner-143','owner-143@example.test','x');
INSERT INTO roles (id,tenant_id,code,name,permissions,is_system,is_owner) VALUES ('$ROLE','$TENANT','OWNER','Propietario',ARRAY['*'],true,true);
INSERT INTO memberships (tenant_id,user_id,role,role_id) VALUES ('$TENANT','$OWNER','OWNER','$ROLE');
SELECT accounting_initialize_138('$TENANT','$OWNER','RD_LENDING_SME','DOP','America/Santo_Domingo',1::smallint,'IFRS_FOR_SMES','2009');
SQL

psql "$URL" -X -v ON_ERROR_STOP=1 -q -f "$ROOT/database/algocredito_upgrade_143_financial_reporting.sql" >/dev/null
psql "$URL" -X -v ON_ERROR_STOP=1 -q -f "$ROOT/database/algocredito_verify_143_financial_reporting.sql" | grep -q 'VERIFY 143 OK' \
  || fail "verify 143 no pasó."
[[ "$(psql "$URL" -Atqc 'SELECT max(version) FROM schema_migrations')" == 143 ]] || fail "versión no registrada."

SUMMARY="$(psql "$URL" -Atqc "SELECT set_config('app.tenant_id','$TENANT',false) IS NOT NULL;
  SELECT (SELECT count(*) FROM accounting_report_lines WHERE statement='BALANCE_SHEET') > 0,
         (SELECT count(*) FROM accounting_report_lines WHERE statement='INCOME_STATEMENT') > 0,
         (SELECT count(*) FROM accounting_report_lines WHERE statement='CASH_FLOW') = 7,
         (SELECT count(*) FROM accounting_report_account_mappings m JOIN accounting_chart_of_accounts a ON a.id=m.account_id
           JOIN accounting_report_lines l ON l.id=m.report_line_id WHERE a.account_type <> l.section) = 0,
         (SELECT count(*) FROM accounting_cash_equivalents WHERE account_id IS NOT NULL) > 0,
         (SELECT count(*) FROM accounting_cash_flow_rules) = 12" | tail -1)"
[[ "$SUMMARY" == 't|t|t|t|t|t' ]] || fail "siembra inesperada: $SUMMARY"

# Repetir la migración no duplica nada.
psql "$URL" -X -v ON_ERROR_STOP=1 -q -f "$ROOT/database/algocredito_upgrade_143_financial_reporting.sql" >/dev/null 2>&1
[[ "$(psql "$URL" -Atqc "SELECT set_config('app.tenant_id','$TENANT',false) IS NOT NULL; SELECT count(*) FROM accounting_cash_flow_rules" | tail -1)" == 12 ]] \
  || fail "la segunda ejecución duplicó reglas."

psql "$URL" -X -v ON_ERROR_STOP=1 -q -c 'CREATE ROLE algocredito_143_runtime LOGIN NOSUPERUSER NOBYPASSRLS'
psql "$URL" -X -v ON_ERROR_STOP=1 -q -v app_role=algocredito_143_runtime -f "$ROOT/deployment/scripts/lib/runtime-privileges.sql" >/dev/null
[[ "$(psql "$URL" -Atqc "SELECT has_table_privilege('algocredito_143_runtime','accounting_report_lines','INSERT')
  AND has_table_privilege('algocredito_143_runtime','accounting_cash_flow_rules','DELETE')
  AND has_function_privilege('algocredito_143_runtime','accounting_seed_report_mappings_143(uuid)','EXECUTE')")" == t ]] \
  || fail "el rol runtime no puede configurar ni sembrar los mapeos."
echo 'Upgrade 142 → 143 OK'
