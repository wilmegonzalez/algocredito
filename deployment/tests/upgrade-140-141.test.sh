#!/usr/bin/env bash
# Upgrade real desde el baseline distribuido anterior a la versión 141.
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
WORK="$(mktemp -d /tmp/algocredito-upgrade-141.XXXXXX)"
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

# El backup v140 se distribuyó fuera de Git y puede no estar en el checkout.
#
# El punto de partida se fija por commit, no por tag: un tag es una etiqueta
# que puede moverse (así le pasó a v1.3.5), y entonces la prueba dejaba de
# partir de la versión 140 sin que nada en ella cambiara. e95bbea es el commit de la versión 1.3.4,
# el último commit cuyo manifiesto declara el schema 140; su baseline tiene
# que coincidir con la huella versionada de `algocredito_baseline_v140.backup.sha256`.
BASE_REV=e95bbea6586b2e0b8ae8ae77fed02cbf784e57e5
git -C "$ROOT" cat-file -e "$BASE_REV^{commit}" 2>/dev/null \
  || { echo "FALLO upgrade 140->141: falta el commit $BASE_REV (ejecuta git fetch)." >&2; exit 1; }
OLD="$WORK/old-release"
mkdir -p "$OLD"
git -C "$ROOT" archive "$BASE_REV" database deployment | tar -x -C "$OLD"
BASELINE_VERSION="$(python3 - "$OLD/database/algocredito_baseline.json" <<'PY'
import json, sys
print(json.load(open(sys.argv[1], encoding='utf-8'))['baselineVersion'])
PY
)"
[[ "$BASELINE_VERSION" == 140 ]] \
  || { echo "FALLO upgrade 140->141: $BASE_REV no declara schema 140." >&2; exit 1; }
BASELINE="$WORK/algocredito_baseline_v140.backup"
BASELINE_SHA="$(python3 - "$OLD/database/algocredito_baseline.json" <<'PY'
import json, sys
print(json.load(open(sys.argv[1], encoding='utf-8'))['sha256'])
PY
)"
EXPECTED_SHA="$(awk 'NR == 1 { print $1 }' "$ROOT/database/algocredito_baseline_v140.backup.sha256")"
[[ "$BASELINE_SHA" == "$EXPECTED_SHA" ]] \
  || { echo "FALLO upgrade 140->141: el manifiesto de $BASE_REV no coincide con la huella versionada del baseline v140." >&2; exit 1; }
if [[ -s "$ROOT/database/algocredito_baseline_v140.backup" ]] \
   && [[ "$(sha256sum "$ROOT/database/algocredito_baseline_v140.backup" | cut -d' ' -f1)" == "$BASELINE_SHA" ]]; then
  cp "$ROOT/database/algocredito_baseline_v140.backup" "$BASELINE"
else
  CLEAN_INSTALL_BACKUP_PATH="$BASELINE" CLEAN_INSTALL_ARCHIVE_DIR="$WORK/archive" \
    bash "$OLD/deployment/scripts/build-baseline-from-history.sh" >"$WORK/baseline.log" 2>&1 \
    || { tail -20 "$WORK/baseline.log" >&2; echo "FALLO upgrade 140->141: no se pudo reconstruir baseline 140." >&2; exit 1; }
fi

initdb -D "$WORK/pg" --auth=trust --no-locale >/dev/null
pg_ctl -D "$WORK/pg" -o "-F -p $PORT -k $WORK/socket" -l "$WORK/postgres.log" -w start >/dev/null
createdb -h "$WORK/socket" -p "$PORT" algocredito_upgrade_141_test
URL="postgresql://$(id -un)@localhost:$PORT/algocredito_upgrade_141_test?host=$WORK/socket"
pg_restore --dbname="$URL" "$BASELINE"
[[ "$(psql "$URL" -Atqc 'SELECT max(version) FROM schema_migrations')" == 140 ]]
psql "$URL" -X -v ON_ERROR_STOP=1 -q -f "$ROOT/database/algocredito_upgrade_141_operational_accounting.sql"
psql "$URL" -X -v ON_ERROR_STOP=1 -q -f "$ROOT/database/algocredito_verify_141_operational_accounting.sql"
[[ "$(psql "$URL" -Atqc 'SELECT max(version) FROM schema_migrations')" == 141 ]]
# Una migración publicada no se vuelve a ejecutar: la herramienta compara su
# checksum con el ledger y solo corre su verificación de solo lectura.
psql "$URL" -X -v ON_ERROR_STOP=1 -q -f "$ROOT/database/algocredito_verify_141_operational_accounting.sql"
[[ "$(psql "$URL" -Atqc "SELECT count(*) FROM schema_migrations WHERE version = 141")" == 1 ]]
psql "$URL" -X -v ON_ERROR_STOP=1 -q -c \
  'CREATE ROLE algocredito_141_runtime LOGIN NOSUPERUSER NOBYPASSRLS'
psql "$URL" -X -v ON_ERROR_STOP=1 -q -v app_role=algocredito_141_runtime \
  -f "$ROOT/deployment/scripts/lib/runtime-privileges.sql"
[[ "$(psql "$URL" -Atqc "SELECT has_table_privilege('algocredito_141_runtime','accounting_operational_expenses','INSERT') AND has_table_privilege('algocredito_141_runtime','accounting_bank_reconciliations','UPDATE') AND NOT rolbypassrls AND NOT rolsuper FROM pg_roles WHERE rolname='algocredito_141_runtime'")" == t ]]
echo 'Upgrade 140 → 141 OK'
