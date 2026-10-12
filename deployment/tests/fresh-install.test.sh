#!/usr/bin/env bash
#
# Instalación limpia de la base, de principio a fin, en un PostgreSQL propio.
#
# Comprueba camino soportado: restaurar baseline canónico actual sin ejecutar
# historia destructiva, registrar historia real y validar esquema.
#
# Levanta su propio clúster en un directorio temporal: no toca ninguna base
# existente y no necesita PostgreSQL corriendo.
set -Eeuo pipefail

TEST_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd -- "$TEST_DIR/../.." && pwd)"
# APP_TEST_DATABASE_DIR permite probar el directorio database/ de un paquete
# (por ejemplo, el que build-artifact.sh arma con un baseline regenerado).
DATABASE_DIR="${APP_TEST_DATABASE_DIR:-$REPO_ROOT/database}"

fail() { printf 'FALLO instalación limpia: %s\n' "$*" >&2; exit 1; }
info() { printf '[fresh-install] %s\n' "$*"; }

for tool in initdb pg_ctl createdb psql pg_restore sha256sum python3; do
  command -v "$tool" >/dev/null || {
    info "OMITIDA: falta $tool en esta máquina."
    exit 0
  }
done

WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/algocredito-fresh.XXXXXX")"
CLUSTER="$WORK_DIR/pg"
SOCKET="$WORK_DIR/socket"
PORT="$((55000 + RANDOM % 900))"
mkdir -p "$SOCKET"

cleanup() {
  pg_ctl -D "$CLUSTER" stop -m immediate >/dev/null 2>&1 || true
  rm -rf "$WORK_DIR"
}
trap cleanup EXIT INT TERM

info "Levantando PostgreSQL temporal en el puerto $PORT."
initdb -D "$CLUSTER" --auth=trust --no-locale >/dev/null 2>&1 \
  || fail "no se pudo inicializar el clúster."
pg_ctl -D "$CLUSTER" -o "-F -p $PORT -k $SOCKET" \
  -l "$WORK_DIR/postgres.log" -w start >/dev/null \
  || fail "no se pudo arrancar el clúster."
createdb -h "$SOCKET" -p "$PORT" app_fresh \
  || fail "no se pudo crear la base."

URL="postgresql://$(id -un)@localhost:$PORT/app_fresh?host=$SOCKET"
# Los NOTICE de las guardas `DROP ... IF EXISTS` son cientos y esconden lo que
# importa. Se silencian aquí, no en las migraciones: en un despliegue real sí
# conviene verlos en el journal.
export PGOPTIONS='-c client_min_messages=warning'
PSQL=(psql "$URL" -X -v ON_ERROR_STOP=1 -P pager=off)

# ---------------------------------------------------------------------------
# Baseline canónico
# ---------------------------------------------------------------------------
IFS='|' read -r baseline artifact expected_sha schema_sha < <(
  python3 - "$DATABASE_DIR/algocredito_baseline.json" <<'PY'
import json, sys
with open(sys.argv[1], encoding='utf-8') as stream:
    value=json.load(stream)
print(f"{value['baselineVersion']}|{value['artifact']}|{value['sha256']}|{value['schemaSha256']}")
PY
)
[[ "$(sha256sum "$DATABASE_DIR/$artifact" | cut -d' ' -f1)" == "$expected_sha" ]] \
  || fail "checksum del baseline inválido."
info "Restaurando baseline v$baseline."
pg_restore --exit-on-error --single-transaction --no-owner --no-privileges \
  --dbname="$URL" "$DATABASE_DIR/$artifact" \
  || fail "baseline no se pudo restaurar."

ledger="$("${PSQL[@]}" -Atqc \
  "SELECT count(*)::text || '|' || min(version)::text || '|' || min(name) || '|' || min(checksum)
     FROM schema_migrations")"
[[ "$ledger" == "1|$baseline|baseline_v$(printf '%03d' "$baseline")|$schema_sha" ]] \
  || fail "fresh install fingió upgrades históricos o perdió checksum."

# ---------------------------------------------------------------------------
# El esquema tiene que llegar a la última migración, sin agujeros
# ---------------------------------------------------------------------------
latest_file="$(
  ls "$DATABASE_DIR" | sed -nE 's/^algocredito_upgrade_0*([0-9]+).*\.sql$/\1/p' \
    | sort -n | tail -1
)"
final="$("${PSQL[@]}" -Atqc 'SELECT max(version) FROM schema_migrations')"
[[ "$final" == "$latest_file" ]] \
  || fail "el esquema quedó en $final; la última migración es $latest_file."

gaps="$("${PSQL[@]}" -Atqc \
  "SELECT coalesce(string_agg(expected::text, ',' ORDER BY expected), '')
     FROM generate_series($baseline, $final) AS expected
    WHERE NOT EXISTS (
      SELECT 1 FROM schema_migrations WHERE version = expected
    )")"
[[ -z "$gaps" ]] || fail "faltan migraciones intermedias: $gaps"
info "Esquema completo en la versión $final, sin huecos."

# ---------------------------------------------------------------------------
# Verificaciones estructurales
#
# Se saltan las que insertan filas de prueba, igual que hace `migrate.sh`:
# nueve de ellas escriben y cuatro no revierten.
# ---------------------------------------------------------------------------
checked=0
skipped=0
# Migraciones históricas no se ejecutaron. Su equivalencia completa se prueba
# en migration-matrix.test.sh comparando dumps canónicos. Aquí se verifica la
# versión contractual actual, igual que hace migrate.sh tras restaurar baseline.
baseline_entry="$("${PSQL[@]}" -Atqc \
  "SELECT name FROM schema_migrations WHERE version=$final AND name='baseline_v$(printf '%03d' "$final")'")"
if [[ "$baseline_entry" == "baseline_v$(printf '%03d' "$final")" ]]; then
  # The canonical artifact is bound to the manifest and the migration matrix
  # independently compares the baseline with the complete migration history.
  # A migration-specific verifier requires a real migration ledger row.
  info "Baseline v$final validado por checksum; el verify de migración no se reejecuta."
else
  for verification in "$DATABASE_DIR"/algocredito_verify_"$(printf '%03d' "$final")"_*.sql; do
    if grep -qiE 'INSERT[[:space:]]+INTO|DELETE[[:space:]]+FROM|UPDATE[[:space:]]+[a-z_]+[[:space:]]+SET' \
      "$verification"; then
      skipped=$((skipped + 1))
      continue
    fi
    name="$(basename "$verification")"
    if ! output="$("${PSQL[@]}" -f "$verification" 2>&1)"; then
      printf '%s\n' "$(tail -5 <<<"$output")" >&2
      fail "la verificación $name terminó con error."
    fi
    if grep -qE '(FALTA|FALLO|PENDIENTE):' <<<"$output"; then
      grep -E '(FALTA|FALLO|PENDIENTE):' <<<"$output" >&2
      fail "la verificación $name no pasó."
    fi
    checked=$((checked + 1))
  done
fi
info "Verificaciones estructurales: $checked correctas, $skipped omitidas por escribir datos."

# El último verify no sustituye invariantes de fases previas. En particular,
# 107 valida datos canónicos; 109 retira motor web; 110 fija planes definitivos.
# el motor web directo fue retirado sin eliminar Apple/Google ni AlgoBack.
for version in 106 107 108 109 110 111; do
  for verification in "$DATABASE_DIR"/algocredito_verify_"$version"_*.sql; do
    "${PSQL[@]}" -f "$verification" >/dev/null \
      || fail "la verificación AlgoBack $(basename "$verification") no pasó."
  done
done
info "Verificaciones AlgoBack 106-111 correctas."

# ---------------------------------------------------------------------------
# La instalación limpia no puede traer datos de nadie
# ---------------------------------------------------------------------------
for table in organizations users clients loans payments; do
  count="$("${PSQL[@]}" -Atqc "SELECT count(*) FROM $table")"
  [[ "$count" == "0" ]] \
    || fail "la instalación limpia trae $count filas en $table."
done

plans="$("${PSQL[@]}" -Atqc 'SELECT count(*) FROM plans')"
[[ "$plans" -gt 0 ]] || fail "la instalación limpia no trae planes base."

# ---------------------------------------------------------------------------
# ...pero sí tiene que traer los catálogos sin los que no se puede operar
#
# El baseline v112 salió con `currency_denominations` vacío y nadie lo notó:
# la instalación arrancaba, servía peticiones y el panel decía que el esquema
# estaba al día. Lo que no se podía era abrir una caja con cajero asignado,
# porque la entrega del fondo inicial exige el desglose de billetes y no había
# catálogo del que sacarlos. Se comprueba aquí, sobre la base ya restaurada.
# ---------------------------------------------------------------------------
denominations="$("${PSQL[@]}" -Atqc 'SELECT count(*) FROM currency_denominations')"
[[ "$denominations" -gt 0 ]] \
  || fail "la instalación limpia no trae denominaciones: la caja nace inoperable."
dop="$("${PSQL[@]}" -Atqc \
  "SELECT count(*) FROM currency_denominations WHERE currency='DOP' AND is_active")"
[[ "$dop" -ge 10 ]] \
  || fail "faltan denominaciones dominicanas: solo $dop activas."

mappings="$("${PSQL[@]}" -Atqc \
  "SELECT count(*) FROM algoback_plan_mappings WHERE status='ACTIVE'")"
[[ "$mappings" -gt 0 ]] \
  || fail "la instalación limpia no trae mapeos de planes: el catálogo saldría vacío."

# Y lo contrario: una instalación que nunca habló con AlgoBack no puede nacer
# pareciendo sincronizada.
remote="$("${PSQL[@]}" -Atqc 'SELECT count(*) FROM algoback_plan_catalog')"
[[ "$remote" == "0" ]] \
  || fail "la instalación limpia trae el catálogo remoto de otra instalación."
state="$("${PSQL[@]}" -Atqc \
  "SELECT sync_status || '|' || coalesce(last_success_at::text,'-')
     FROM algoback_plan_catalog_state WHERE singleton")"
[[ "$state" == "NEVER|-" ]] \
  || fail "el estado de sincronización no nace limpio: $state"

printf 'OK: baseline limpio v%s, una entrada real, %s verificaciones, %s planes, %s denominaciones y cero datos operativos.\n' \
  "$final" "$checked" "$plans" "$denominations"
