#!/usr/bin/env bash
# Upgrade real 143 -> 144 (cierre anual, adopción, conciliación, auditoría y
# retención) sobre una empresa con plan de cuentas inicializado: el catálogo de
# conservación queda sembrado e inmutable, las guardas de borrado y de
# ejercicio cerrado existen, repetir la migración no cambia nada y el rol
# runtime opera las tablas de la empresa pero no el catálogo global.
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
# shellcheck source=../scripts/lib/migration-policy.sh
source "$ROOT/deployment/scripts/lib/migration-policy.sh"
WORK="$(mktemp -d /tmp/algocredito-upgrade-144.XXXXXX)"
PORT="$((56000 + RANDOM % 1000))"
mkdir -p "$WORK/socket"
cleanup() {
  pg_ctl -D "$WORK/pg" stop -m immediate >/dev/null 2>&1 || true
  rm -rf "$WORK"
}
trap cleanup EXIT INT TERM
fail() { printf 'FALLO upgrade 143->144: %s\n' "$*" >&2; exit 1; }
for executable in initdb pg_ctl createdb pg_restore psql sha256sum; do
  command -v "$executable" >/dev/null || { echo "OMITIDA: falta $executable."; exit 0; }
done

# El baseline v143 se distribuye fuera de Git; su huella sí está versionada.
BASELINE="$ROOT/database/algocredito_baseline_v143.backup"
[[ -s "$BASELINE" ]] || fail "falta $BASELINE (se genera con build-baseline-from-history.sh en la revisión 143)."
app_baseline_artifact_verified "$ROOT/database" algocredito_baseline_v143.backup \
  || fail "el baseline v143 local no coincide con su huella."

initdb -D "$WORK/pg" --auth=trust --no-locale >/dev/null
pg_ctl -D "$WORK/pg" -o "-F -p $PORT -k $WORK/socket" -l "$WORK/postgres.log" -w start >/dev/null
createdb -h "$WORK/socket" -p "$PORT" algocredito_upgrade_144_test
URL="postgresql://$(id -un)@localhost:$PORT/algocredito_upgrade_144_test?host=$WORK/socket"
pg_restore --dbname="$URL" "$BASELINE"
[[ "$(psql "$URL" -Atqc 'SELECT max(version) FROM schema_migrations')" == 143 ]] || fail "la base no está en 143."

TENANT=11111111-1111-4111-8111-111111111144
OWNER=22222222-2222-4222-8222-222222222144
ROLE=33333333-3333-4333-8333-333333333144
psql "$URL" -X -v ON_ERROR_STOP=1 -q <<SQL
INSERT INTO organizations (id,name,slug,currency,timezone) VALUES ('$TENANT','Upgrade 144','upgrade-144','DOP','America/Santo_Domingo');
SELECT set_config('app.tenant_id','$TENANT',false);
INSERT INTO users (id,name,username,email,password_hash) VALUES ('$OWNER','Propietario','owner-144','owner-144@example.test','x');
INSERT INTO roles (id,tenant_id,code,name,permissions,is_system,is_owner) VALUES ('$ROLE','$TENANT','OWNER','Propietario',ARRAY['*'],true,true);
INSERT INTO memberships (tenant_id,user_id,role,role_id) VALUES ('$TENANT','$OWNER','OWNER','$ROLE');
SELECT accounting_initialize_138('$TENANT','$OWNER','RD_LENDING_SME','DOP','America/Santo_Domingo',1::smallint,'IFRS_FOR_SMES','2009');
SQL

psql "$URL" -X -v ON_ERROR_STOP=1 -q -f "$ROOT/database/algocredito_upgrade_144_accounting_close_adoption.sql" >/dev/null
psql "$URL" -X -v ON_ERROR_STOP=1 -q -f "$ROOT/database/algocredito_verify_144_accounting_close_adoption.sql" | grep -q 'VERIFY 144 OK' \
  || fail "verify 144 no pasó."
[[ "$(psql "$URL" -Atqc 'SELECT max(version) FROM schema_migrations')" == 144 ]] || fail "versión no registrada."

CLASSES="$(psql "$URL" -Atqc 'SELECT count(*) FROM accounting_retention_classes WHERE minimum_years >= 10')"
[[ "$CLASSES" -ge 10 ]] || fail "catálogo de conservación incompleto: $CLASSES."
# Repetir la migración no duplica ni rompe nada.
psql "$URL" -X -v ON_ERROR_STOP=1 -q -f "$ROOT/database/algocredito_upgrade_144_accounting_close_adoption.sql" >/dev/null 2>&1 \
  || fail "la segunda ejecución falló."
[[ "$(psql "$URL" -Atqc 'SELECT count(*) FROM accounting_retention_classes')" == "$CLASSES" ]] || fail "la segunda ejecución duplicó clases."
psql "$URL" -X -q -c "UPDATE accounting_retention_classes SET minimum_years = 5" >/dev/null 2>&1 \
  && fail "el catálogo de conservación admitió un plazo menor."

# La empresa inicializada no tiene infracciones de período cerrado ni cierres.
[[ "$(psql "$URL" -Atqc "SELECT set_config('app.tenant_id','$TENANT',false) IS NOT NULL;
  SELECT accounting_closed_period_violations_144('$TENANT'::uuid) = 0
     AND NOT accounting_fiscal_year_closed_144('$TENANT'::uuid, CURRENT_DATE, 'DOP')
     AND NOT accounting_adoption_covers_144('$TENANT'::uuid, 'DOP', CURRENT_DATE)" | tail -1)" == t ]] \
  || fail "estado inicial inesperado de la empresa."

psql "$URL" -X -v ON_ERROR_STOP=1 -q -c 'CREATE ROLE algocredito_144_runtime LOGIN NOSUPERUSER NOBYPASSRLS'
psql "$URL" -X -v ON_ERROR_STOP=1 -q -v app_role=algocredito_144_runtime -f "$ROOT/deployment/scripts/lib/runtime-privileges.sql" >/dev/null
[[ "$(psql "$URL" -Atqc "SELECT has_table_privilege('algocredito_144_runtime','accounting_adoptions','INSERT')
  AND has_table_privilege('algocredito_144_runtime','accounting_fiscal_year_closes','INSERT')
  AND has_table_privilege('algocredito_144_runtime','accounting_entry_supports','INSERT')
  AND has_table_privilege('algocredito_144_runtime','accounting_retention_classes','SELECT')
  AND NOT has_table_privilege('algocredito_144_runtime','accounting_retention_classes','INSERT')
  AND NOT has_table_privilege('algocredito_144_runtime','accounting_retention_classes','DELETE')")" == t ]] \
  || fail "privilegios del rol runtime inesperados."
echo 'Upgrade 143 → 144 OK'
