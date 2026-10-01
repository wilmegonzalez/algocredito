#!/usr/bin/env bash
# Upgrade real desde el baseline distribuido anterior a la versión 142.
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
WORK="$(mktemp -d /tmp/algocredito-upgrade-142.XXXXXX)"
PORT="$((56000 + RANDOM % 1000))"
mkdir -p "$WORK/socket"
cleanup() {
  pg_ctl -D "$WORK/pg" stop -m immediate >/dev/null 2>&1 || true
  rm -rf "$WORK"
}
trap cleanup EXIT INT TERM
for executable in git initdb pg_ctl createdb pg_restore psql sha256sum python3; do
  command -v "$executable" >/dev/null
done

# El backup v141 se distribuyó fuera de Git y puede no estar en el checkout.
#
# El punto de partida se fija por commit, no por tag: un tag es una etiqueta
# que puede moverse (así le pasó a v1.3.5), y entonces la prueba dejaba de
# partir de la versión 141 sin que nada en ella cambiara. b0f4d3c es el commit de la versión 1.3.5 previo al schema 142,
# el último commit cuyo manifiesto declara el schema 141; su baseline tiene
# que coincidir con la huella versionada de `algocredito_baseline_v141.backup.sha256`.
BASE_REV=b0f4d3c498833844e6381769fe542fe616589885
git -C "$ROOT" cat-file -e "$BASE_REV^{commit}" 2>/dev/null \
  || { echo "FALLO upgrade 141->142: falta el commit $BASE_REV (ejecuta git fetch)." >&2; exit 1; }
OLD="$WORK/old-release"
mkdir -p "$OLD"
git -C "$ROOT" archive "$BASE_REV" database deployment | tar -x -C "$OLD"
BASELINE_VERSION="$(python3 - "$OLD/database/algocredito_baseline.json" <<'PY'
import json, sys
print(json.load(open(sys.argv[1], encoding='utf-8'))['baselineVersion'])
PY
)"
[[ "$BASELINE_VERSION" == 141 ]] \
  || { echo "FALLO upgrade 141->142: $BASE_REV no declara schema 141." >&2; exit 1; }
BASELINE="$WORK/algocredito_baseline_v141.backup"
BASELINE_SHA="$(python3 - "$OLD/database/algocredito_baseline.json" <<'PY'
import json, sys
print(json.load(open(sys.argv[1], encoding='utf-8'))['sha256'])
PY
)"
EXPECTED_SHA="$(awk 'NR == 1 { print $1 }' "$ROOT/database/algocredito_baseline_v141.backup.sha256")"
[[ "$BASELINE_SHA" == "$EXPECTED_SHA" ]] \
  || { echo "FALLO upgrade 141->142: el manifiesto de $BASE_REV no coincide con la huella versionada del baseline v141." >&2; exit 1; }
if [[ -s "$ROOT/database/algocredito_baseline_v141.backup" ]] \
   && [[ "$(sha256sum "$ROOT/database/algocredito_baseline_v141.backup" | cut -d' ' -f1)" == "$BASELINE_SHA" ]]; then
  cp "$ROOT/database/algocredito_baseline_v141.backup" "$BASELINE"
else
  CLEAN_INSTALL_BACKUP_PATH="$BASELINE" CLEAN_INSTALL_ARCHIVE_DIR="$WORK/archive" \
    bash "$OLD/deployment/scripts/build-baseline-from-history.sh" >"$WORK/baseline.log" 2>&1 \
    || { tail -20 "$WORK/baseline.log" >&2; echo "FALLO upgrade 141->142: no se pudo reconstruir baseline 141." >&2; exit 1; }
fi

initdb -D "$WORK/pg" --auth=trust --no-locale >/dev/null
pg_ctl -D "$WORK/pg" -o "-F -p $PORT -k $WORK/socket" -l "$WORK/postgres.log" -w start >/dev/null
createdb -h "$WORK/socket" -p "$PORT" algocredito_upgrade_142_test
URL="postgresql://$(id -un)@localhost:$PORT/algocredito_upgrade_142_test?host=$WORK/socket"
pg_restore --dbname="$URL" "$BASELINE"
[[ "$(psql "$URL" -Atqc 'SELECT max(version) FROM schema_migrations')" == 141 ]]
# Una empresa que ya existía antes de la 142 recibe el interés exento de ITBIS.
TENANT=11111111-1111-4111-8111-111111111142
psql "$URL" -X -v ON_ERROR_STOP=1 -q -c \
  "INSERT INTO organizations (id,name,slug,currency,timezone) VALUES ('$TENANT','Upgrade 142','upgrade-142','DOP','America/Santo_Domingo')"
psql "$URL" -X -v ON_ERROR_STOP=1 -q -f "$ROOT/database/algocredito_upgrade_142_dominican_tax_layer.sql"
psql "$URL" -X -v ON_ERROR_STOP=1 -q -f "$ROOT/database/algocredito_verify_142_dominican_tax_layer.sql"
[[ "$(psql "$URL" -Atqc 'SELECT max(version) FROM schema_migrations')" == 142 ]]
psql "$URL" -X -v ON_ERROR_STOP=1 -q -c \
  'CREATE ROLE algocredito_142_runtime LOGIN NOSUPERUSER NOBYPASSRLS'
psql "$URL" -X -v ON_ERROR_STOP=1 -q -v app_role=algocredito_142_runtime \
  -f "$ROOT/deployment/scripts/lib/runtime-privileges.sql"
[[ "$(psql "$URL" -Atqc "SELECT has_table_privilege('algocredito_142_runtime','fiscal_documents','INSERT') AND has_table_privilege('algocredito_142_runtime','fiscal_report_exports','UPDATE') AND NOT has_table_privilege('algocredito_142_runtime','fiscal_document_types','INSERT') AND NOT rolbypassrls AND NOT rolsuper FROM pg_roles WHERE rolname='algocredito_142_runtime'")" == t ]]
[[ "$(psql "$URL" -Atqc "SELECT count(*) FROM fiscal_document_types")" == 20 ]]
[[ "$(psql "$URL" -Atqc "SELECT set_config('app.tenant_id','$TENANT',false) IS NOT NULL; SELECT count(*) FILTER (WHERE code='FINANCIAL_INTEREST_EXEMPT_ITBIS' AND treatment='EXEMPT') || '|' || (SELECT string_agg(charge_category, ',') FROM fiscal_charge_tax_rules WHERE tenant_id='$TENANT') FROM fiscal_tax_codes WHERE tenant_id='$TENANT'" | tail -1)" == '1|INTEREST' ]]
echo 'Upgrade 141 → 142 OK'
