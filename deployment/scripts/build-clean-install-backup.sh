#!/usr/bin/env bash
# Construye baseline canónico para instalaciones nuevas.
# Incluye esquema vigente y catálogos base; excluye datos operativos y la
# historia de upgrades de la base fuente. Una instalación nueva registra una
# única fila `baseline_vNNN`; no finge haber ejecutado migraciones históricas.
set -Eeuo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
# shellcheck source=lib/migration-policy.sh
source "$ROOT/deployment/scripts/lib/migration-policy.sh"
OUTPUT="${CLEAN_INSTALL_BACKUP_PATH:-}"
ARCHIVE_DIR="${CLEAN_INSTALL_ARCHIVE_DIR:-$ROOT/database/archive}"
SOURCE_DATABASE_URL="${SOURCE_DATABASE_URL:-}"
# Catálogos y fixtures contractuales: datos que crea una migración, no datos de
# un cliente, y sin ellos una instalación nueva arranca rota.
#
#   currency_denominations  lo siembra el upgrade 053 y de él dependen la
#                           entrega del fondo inicial, el conteo a ciegas del
#                           cierre, las transferencias y el arqueo. Un baseline
#                           que lo excluya instala una caja que no se puede
#                           ni abrir.
#   algoback_plan_mappings  la correspondencia entre cada plan local y su
#                           código externo. Es contrato acordado, no resultado
#                           de haber hablado con AlgoBack: sin él la proyección
#                           del catálogo sale vacía aunque la sincronización
#                           funcione, porque el JOIN no encuentra el plan local.
#
# Deliberadamente FUERA: `algoback_plan_catalog` y `algoback_plan_catalog_state`
# son el espejo de un catálogo remoto y las marcas de esa sincronización. Una
# instalación nueva NUNCA habló con AlgoBack, así que no puede nacer
# pareciéndolo; la fila singleton de estado la crea la aplicación en su estado
# 'NEVER' la primera vez que la necesita.
#
# `accounting_chart_templates` y `accounting_chart_template_accounts` (138) son
# las plantillas de catálogo contable publicadas por las migraciones. Sin ellas
# una empresa nueva no puede inicializar su contabilidad: el alta fallaría con
# ACCOUNTING_PROFILE_NOT_AVAILABLE. `accounting_chart_template_roles` (140) es
# la asignación de roles de cada edición: sin ella la empresa nueva nacería sin
# cuentas para cobros, devengo, provisión ni castigo. `fiscal_document_types`
# (142) es el catálogo de comprobantes NCF/e-CF: sin él no se registra ni se
# emite ningún comprobante fiscal. `accounting_retention_classes` (144) es el
# catálogo de conservación contable (mínimo 10 años por clase de registro): sin
# él las guardas de borrado no sabrían qué fecha ni qué plazo aplicar.
# `account_regulatory_classes` y `account_product_types` (160) son los
# catálogos de plataforma de Cuentas de Clientes (clases regulatorias y tipos
# técnicos): sin ellos ninguna empresa podría configurar un producto.
# `account_movement_types` (162) es el catálogo de tipos de movimiento del
# subledger de cuentas: sin él ningún movimiento futuro tendría tipo.
# Los cuatro catálogos de Cumplimiento (197) —autoridades, tipos de
# institución, obligaciones y reglas de conservación— los publica la migración:
# sin ellos el perfil regulatorio no tendría catálogo y la bitácora de
# cumplimiento no podría registrar su clase de conservación.
KEEP_DATA_TABLES=(plans currency_denominations algoback_plan_mappings
  accounting_chart_templates accounting_chart_template_accounts
  accounting_chart_template_roles fiscal_document_types accounting_retention_classes
  account_regulatory_classes account_product_types account_movement_types
  compliance_supervisors compliance_institution_types compliance_obligation_catalog
  compliance_retention_rules)

log() { printf '[clean-install] %s\n' "$*" >&2; }
fail() { log "ERROR: $*"; exit 1; }

[[ -n "$SOURCE_DATABASE_URL" ]] \
  || fail "Define SOURCE_DATABASE_URL con base de aplicación completamente actualizada."
command -v psql >/dev/null || fail "Falta psql."
command -v pg_dump >/dev/null || fail "Falta pg_dump."
command -v pg_restore >/dev/null || fail "Falta pg_restore."
command -v initdb >/dev/null || fail "Falta initdb."
command -v pg_ctl >/dev/null || fail "Falta pg_ctl."
command -v createdb >/dev/null || fail "Falta createdb."

LATEST_MIGRATION_VERSION=0
shopt -s nullglob
for migration in "$ROOT"/database/algocredito_upgrade_*.sql; do
  migration_name="$(basename "$migration")"
  [[ "$migration_name" =~ ^algocredito_upgrade_([0-9]+) ]] || continue
  migration_version=$((10#${BASH_REMATCH[1]}))
  ((migration_version > LATEST_MIGRATION_VERSION)) \
    && LATEST_MIGRATION_VERSION=$migration_version
done
((LATEST_MIGRATION_VERSION > 0)) || fail "No existen migraciones versionadas."
# Baseline histórico (DEPLOY-02): la versión pedida, nunca una futura.
if [[ -n "${BASELINE_TARGET_VERSION:-}" ]]; then
  [[ "$BASELINE_TARGET_VERSION" =~ ^[0-9]+$ ]] \
    && ((10#$BASELINE_TARGET_VERSION <= LATEST_MIGRATION_VERSION)) \
    || fail "BASELINE_TARGET_VERSION inválida."
  LATEST_MIGRATION_VERSION=$((10#$BASELINE_TARGET_VERSION))
fi

# MAX(version) solo no demuestra integridad. Antes de publicar un baseline se
# exige ledger continuo, baseline coherente cuando exista y fecha/checksum real.
SOURCE_LEDGER="$(psql "$SOURCE_DATABASE_URL" -AtXq -F '|' -c \
  "WITH state AS (
     SELECT
       count(*) FILTER (WHERE name ~ '^baseline_v[0-9]{3,}$')::int AS baseline_count,
       max(version) FILTER (WHERE name ~ '^baseline_v[0-9]{3,}$')::int AS baseline_version,
       max(substring(name FROM 'baseline_v([0-9]+)')::int)
         FILTER (WHERE name ~ '^baseline_v[0-9]{3,}$')::int AS baseline_name_version,
       min(version)::int AS minimum_version,
       max(version)::int AS current_version
     FROM schema_migrations
   )
   SELECT coalesce(current_version,0), baseline_count,
          coalesce(baseline_version,0), coalesce(baseline_name_version,0),
          CASE
            WHEN baseline_count > 1 THEN 1
            WHEN baseline_count = 1 AND baseline_version <> baseline_name_version THEN 1
            WHEN baseline_count = 1 AND EXISTS (
              SELECT 1 FROM schema_migrations sm WHERE sm.version < baseline_version
            ) THEN 1
            WHEN baseline_count = 1 AND EXISTS (
              SELECT 1 FROM schema_migrations sm
               WHERE sm.name ~ '^baseline_v[0-9]{3,}$'
                 AND (sm.checksum IS NULL OR sm.checksum !~ '^[a-f0-9]{64}$'
                      OR sm.applied_at IS NULL)
            ) THEN 1
            WHEN baseline_count = 0 AND minimum_version <> 1 THEN 1
            ELSE 0
          END,
          coalesce((
            SELECT string_agg(expected::text, ',' ORDER BY expected)
              FROM generate_series(
                CASE WHEN baseline_count=1 THEN baseline_version ELSE 1 END,
                current_version
              ) expected
             WHERE NOT EXISTS (
               SELECT 1 FROM schema_migrations sm WHERE sm.version=expected
             )
          ), '')
     FROM state")" \
  || fail "No se pudo validar schema_migrations en la base fuente."
IFS='|' read -r SOURCE_VERSION SOURCE_BASELINE_COUNT SOURCE_BASELINE_VERSION \
  SOURCE_BASELINE_NAME_VERSION SOURCE_LEDGER_INVALID SOURCE_LEDGER_GAPS \
  <<< "$SOURCE_LEDGER"
[[ "$SOURCE_VERSION" =~ ^[0-9]+$ && "$SOURCE_VERSION" -gt 0 ]] \
  || fail "No se pudo determinar versión de esquema fuente."
[[ "$SOURCE_LEDGER_INVALID" == 0 && -z "$SOURCE_LEDGER_GAPS" ]] \
  || fail "Ledger fuente inválido o con huecos: ${SOURCE_LEDGER_GAPS:-semántica inválida}."
[[ "$SOURCE_VERSION" == "$LATEST_MIGRATION_VERSION" ]] \
  || fail "Base fuente v$SOURCE_VERSION; release exige v$LATEST_MIGRATION_VERSION."

CHECKSUM_COLUMN="$(psql "$SOURCE_DATABASE_URL" -AtXq -c \
  "SELECT EXISTS (
     SELECT 1 FROM information_schema.columns
      WHERE table_schema='public' AND table_name='schema_migrations'
        AND column_name='checksum'
   )")"
[[ "$CHECKSUM_COLUMN" == t ]] \
  || fail "La base fuente no soporta checksums de migraciones."
for migration in "$ROOT"/database/algocredito_upgrade_*.sql; do
  migration_name="$(basename "$migration")"
  [[ "$migration_name" =~ ^algocredito_upgrade_([0-9]+) ]] || continue
  migration_version=$((10#${BASH_REMATCH[1]}))
  ((migration_version <= LATEST_MIGRATION_VERSION)) || continue
  # Un baseline anterior cubre su estructura, pero no afirma que ejecutó cada
  # archivo histórico. Solo las filas directas pueden compararse con un SQL.
  stored_checksum="$(psql "$SOURCE_DATABASE_URL" -AtXq -c \
    "SELECT coalesce(checksum,'') FROM schema_migrations
      WHERE version=$migration_version
        AND name !~ '^baseline_v[0-9]{3,}$'")"
  [[ -n "$stored_checksum" ]] || {
    ((SOURCE_BASELINE_COUNT == 1 && migration_version <= SOURCE_BASELINE_VERSION)) \
      && continue
    fail "Falta checksum directo para $migration_name."
  }
  app_migration_checksum_matches "$stored_checksum" "$migration" \
    || fail "$migration_name fue modificado después de aplicarse en la base fuente."
done
printf -v PADDED_VERSION '%03d' "$SOURCE_VERSION"
OUTPUT="${OUTPUT:-$ROOT/database/algocredito_baseline_v${PADDED_VERSION}.backup}"
MANIFEST="$(dirname "$OUTPUT")/algocredito_baseline.json"

mkdir -p "$(dirname "$OUTPUT")" "$ARCHIVE_DIR"
NEXT="$OUTPUT.next"
rm -f "$NEXT" "$NEXT.sha256"

# Los nombres son literales del propio repositorio, no entrada de nadie.
KEEP_DATA_SQL_LIST="$(printf "'%s'," "${KEEP_DATA_TABLES[@]}")"
KEEP_DATA_SQL_LIST="${KEEP_DATA_SQL_LIST%,}"

EXCLUDES=()
while IFS= read -r table_name; do
  EXCLUDES+=("--exclude-table-data=public.$table_name")
done < <(
  # La lista sale de KEEP_DATA_TABLES para que añadir un catálogo ahí baste:
  # antes el array y esta consulta se mantenían por separado y era la consulta
  # la que decidía, así que el array mentía.
  psql "$SOURCE_DATABASE_URL" -AtXq -c \
    "SELECT tablename FROM pg_tables
     WHERE schemaname='public'
       AND tablename <> ALL(ARRAY[$KEEP_DATA_SQL_LIST]::text[])
     ORDER BY tablename"
)

log "Generando esquema v$SOURCE_VERSION sin datos operativos."
pg_dump "$SOURCE_DATABASE_URL" \
  --format=custom --compress=9 --no-owner --no-privileges --no-blobs \
  "${EXCLUDES[@]}" --file="$NEXT"
pg_restore --list "$NEXT" >/dev/null
# Huella canónica del esquema, sin datos ni historia. No puede ser la huella
# del propio backup: esa huella vive dentro de schema_migrations y produciría
# una autorreferencia imposible de calcular.
BASELINE_SCHEMA_CHECKSUM="$(app_baseline_schema_checksum "$NEXT")"

# El socket de PostgreSQL vive dentro de este directorio, y un socket de
# dominio Unix no puede pasar de 103 bytes de ruta. El TMPDIR por defecto de
# macOS ya gasta más de la mitad de ese presupuesto, así que el directorio
# corto no es una preferencia: es lo que hace que el generador funcione fuera
# de Linux.
TEMP_ROOT="$(mktemp -d "${TMPDIR:-/tmp}/algocredito-clean-install.XXXXXX" 2>/dev/null)"
if (( ${#TEMP_ROOT} > 40 )); then
  CORTO="$(mktemp -d /tmp/aci.XXXXXX)"
  rm -rf -- "$TEMP_ROOT"
  TEMP_ROOT="$CORTO"
fi
TEMP_CLUSTER="$TEMP_ROOT/postgres"
TEMP_SOCKET="$TEMP_ROOT/socket"
TEMP_PORT="$((54000 + RANDOM % 1000))"
mkdir -p "$TEMP_SOCKET"

cleanup() {
  if [[ -d "$TEMP_CLUSTER" ]]; then
    pg_ctl -D "$TEMP_CLUSTER" stop -m fast >/dev/null 2>&1 || true
  fi
  rm -rf "$TEMP_ROOT"
  rm -f "$NEXT" "$NEXT.sha256"
}
trap cleanup EXIT

log "Probando restauración real en PostgreSQL temporal."
initdb -D "$TEMP_CLUSTER" --auth=trust --no-locale >/dev/null
pg_ctl -D "$TEMP_CLUSTER" \
  -o "-F -p $TEMP_PORT -k $TEMP_SOCKET" \
  -l "$TEMP_ROOT/postgres.log" -w start >/dev/null
createdb -h "$TEMP_SOCKET" -p "$TEMP_PORT" app_clean_restore
pg_restore --exit-on-error --no-owner --no-privileges \
  --single-transaction \
  -h "$TEMP_SOCKET" -p "$TEMP_PORT" -d app_clean_restore "$NEXT"

# La fila singleton del estado de sincronización tiene que existir y tiene que
# nacer en 'NEVER': sin ella nadie puede tomar el lease del catálogo, y
# copiarla de la base fuente traería sus marcas de sincronización —una
# instalación recién hecha parecería estar al día con un catálogo que nunca
# pidió—. Por eso se crea aquí y no viaja en los datos.
#
# Los mapeos de planes NO se regeneran aquí: viajan desde la base fuente, que
# es donde una migración los estableció. Reescribirlos en este script duplicaba
# la tabla de correspondencias del upgrade 110 y las dos podían separarse sin
# que nada avisara.
psql -h "$TEMP_SOCKET" -p "$TEMP_PORT" -d app_clean_restore \
  -X -v ON_ERROR_STOP=1 <<'SQL'
INSERT INTO algoback_plan_catalog_state(singleton, sync_status)
VALUES (true, 'NEVER')
ON CONFLICT (singleton) DO NOTHING;
SQL

# Esta es la historia real de una instalación por baseline. El checksum sella
# el esquema canónico; el manifiesto externo sella el artefacto completo.
psql -h "$TEMP_SOCKET" -p "$TEMP_PORT" -d app_clean_restore \
  -X -v ON_ERROR_STOP=1 \
  -v baseline_version="$SOURCE_VERSION" \
  -v baseline_name="baseline_v${PADDED_VERSION}" \
  -v baseline_checksum="$BASELINE_SCHEMA_CHECKSUM" <<'SQL'
INSERT INTO schema_migrations (
  version, name, checksum, checksum_recorded_at
) VALUES (
  :'baseline_version'::integer,
  :'baseline_name',
  :'baseline_checksum',
  CURRENT_TIMESTAMP
);
SQL

# El primer dump era material de construcción. El artefacto distribuido nace
# de la restauración ya validada y contiene exactamente una fila de baseline.
FINAL_NEXT="$NEXT.final"
pg_dump -h "$TEMP_SOCKET" -p "$TEMP_PORT" -d app_clean_restore \
  --format=custom --compress=9 --no-owner --no-privileges --no-blobs \
  --file="$FINAL_NEXT"
pg_restore --list "$FINAL_NEXT" >/dev/null
# pg_dump del esquema restaurado puede emitir SQL distinto del dump fuente.
# Sellar siempre el artefacto distribuido, no el material intermedio.
FINAL_SCHEMA_CHECKSUM="$(app_baseline_schema_checksum "$FINAL_NEXT")"
if [[ "$FINAL_SCHEMA_CHECKSUM" != "$BASELINE_SCHEMA_CHECKSUM" ]]; then
  BASELINE_SCHEMA_CHECKSUM="$FINAL_SCHEMA_CHECKSUM"
  psql -h "$TEMP_SOCKET" -p "$TEMP_PORT" -d app_clean_restore \
    -X -v ON_ERROR_STOP=1 -v baseline_checksum="$BASELINE_SCHEMA_CHECKSUM" \
    -v baseline_version="$SOURCE_VERSION" \
    -v baseline_name="baseline_v${PADDED_VERSION}" >/dev/null <<'SQL'
UPDATE schema_migrations
   SET checksum = :'baseline_checksum', checksum_recorded_at = CURRENT_TIMESTAMP
 WHERE version = :'baseline_version'::integer AND name = :'baseline_name';
SQL
  pg_dump -h "$TEMP_SOCKET" -p "$TEMP_PORT" -d app_clean_restore \
    --format=custom --compress=9 --no-owner --no-privileges --no-blobs \
    --file="$FINAL_NEXT"
  pg_restore --list "$FINAL_NEXT" >/dev/null
  FINAL_SCHEMA_CHECKSUM="$(app_baseline_schema_checksum "$FINAL_NEXT")"
  [[ "$FINAL_SCHEMA_CHECKSUM" == "$BASELINE_SCHEMA_CHECKSUM" ]] \
    || fail "El checksum de esquema cambió al sellar el baseline final."
fi
mv "$FINAL_NEXT" "$NEXT"
BASELINE_ARTIFACT_CHECKSUM="$(sha256sum "$NEXT" | cut -d' ' -f1)"
# Huella de los datos iniciales, reproducible entre generaciones (DEPLOY-02):
# sin marcas de tiempo ni UUID aleatorios. Se toma de la misma base de la que
# salió el artefacto final.
BASELINE_DATA_CHECKSUM="$(psql -h "$TEMP_SOCKET" -p "$TEMP_PORT" -d app_clean_restore -XAtq \
  -f "$ROOT/deployment/scripts/lib/baseline-data-fingerprint.sql" | tail -1)"
[[ "$BASELINE_DATA_CHECKSUM" =~ ^[a-f0-9]{64}$ ]] || fail "No se pudo calcular la huella de datos del baseline."

RESTORED="$(psql -h "$TEMP_SOCKET" -p "$TEMP_PORT" -d app_clean_restore -AtXq -c \
  "SELECT
     (SELECT coalesce(max(version),0) FROM schema_migrations),
     (SELECT count(*) FROM plans),
     (SELECT count(*) FROM organizations),
     (SELECT count(*) FROM users),
     (SELECT count(*) FROM clients),
     (SELECT count(*) FROM loans),
     (SELECT count(*) FROM payments)")"
IFS='|' read -r restored_version plans organizations users clients loans payments <<< "$RESTORED"
[[ "$restored_version" == "$SOURCE_VERSION" ]] \
  || fail "Restauración quedó en esquema $restored_version, esperado $SOURCE_VERSION."
ledger_shape="$(psql -h "$TEMP_SOCKET" -p "$TEMP_PORT" \
  -d app_clean_restore -AtXq -c \
  "SELECT count(*)::text || '|' || min(name) || '|' || min(checksum)
     FROM schema_migrations")"
[[ "$ledger_shape" == "1|baseline_v${PADDED_VERSION}|${BASELINE_SCHEMA_CHECKSUM}" ]] \
  || fail "El baseline no conserva una única entrada verificable en schema_migrations."
[[ "$plans" -gt 0 ]] || fail "Restauración no contiene planes base."
[[ "$organizations" == 0 && "$users" == 0 && "$clients" == 0 \
   && "$loans" == 0 && "$payments" == 0 ]] \
  || fail "Snapshot contiene datos operativos y no sirve para instalación limpia."

# Los catálogos que una instalación nueva necesita para arrancar, comprobados
# sobre la restauración real y no sobre la intención del script. El v112 salió
# sin denominaciones y nadie lo notó hasta que el módulo de caja no se pudo
# abrir: una caja con cajero asignado exige el desglose de billetes en la
# entrega del fondo inicial, y sin catálogo no hay desglose posible.
# Las tablas opcionales se cuentan por nombre (función temporal): una
# referencia directa a una tabla inexistente falla al analizar la consulta
# entera, y así un baseline histórico anterior a la 138-144 no se podía
# reconstruir (DEPLOY-02).
CATALOGS="$(psql -h "$TEMP_SOCKET" -p "$TEMP_PORT" -d app_clean_restore -AtXq \
  -c "CREATE FUNCTION pg_temp.optional_count(name text) RETURNS bigint LANGUAGE plpgsql AS
      \$\$ DECLARE total bigint; BEGIN EXECUTE format('SELECT count(*) FROM public.%I', name) INTO total; RETURN total; END \$\$" \
  -c "SELECT
     (SELECT count(*) FROM currency_denominations),
     (SELECT count(*) FROM algoback_plan_mappings WHERE status='ACTIVE'),
     (SELECT count(*) FROM algoback_plan_catalog),
     (SELECT count(*) FROM algoback_plan_catalog_state
       WHERE sync_status='NEVER' AND last_success_at IS NULL
         AND catalog_fingerprint IS NULL AND lease_owner IS NULL),
     (SELECT CASE WHEN to_regclass('public.accounting_chart_template_accounts') IS NULL THEN -1
             ELSE pg_temp.optional_count('accounting_chart_template_accounts') END),
     (SELECT CASE WHEN to_regclass('public.accounting_chart_template_roles') IS NULL THEN -1
             ELSE pg_temp.optional_count('accounting_chart_template_roles') END),
     (SELECT CASE WHEN to_regclass('public.fiscal_document_types') IS NULL THEN -1
             ELSE pg_temp.optional_count('fiscal_document_types') END),
     (SELECT CASE WHEN to_regclass('public.accounting_retention_classes') IS NULL THEN -1
             ELSE pg_temp.optional_count('accounting_retention_classes') END),
     (SELECT CASE WHEN to_regclass('public.account_product_types') IS NULL THEN -1
             ELSE pg_temp.optional_count('account_product_types') END),
     (SELECT CASE WHEN to_regclass('public.account_regulatory_classes') IS NULL THEN -1
             ELSE pg_temp.optional_count('account_regulatory_classes') END),
     (SELECT CASE WHEN to_regclass('public.account_movement_types') IS NULL THEN -1
             ELSE pg_temp.optional_count('account_movement_types') END),
     (SELECT CASE WHEN to_regclass('public.compliance_retention_rules') IS NULL THEN -1
             ELSE pg_temp.optional_count('compliance_retention_rules') END)")"
IFS='|' read -r denominations mappings remote_catalog pristine_state chart_templates template_roles fiscal_types retention_classes account_types account_classes movement_types compliance_retention <<< "$CATALOGS"
[[ "$denominations" -gt 0 ]] \
  || fail "El baseline no trae denominaciones: el módulo de caja nacería inoperable."
# -1: esquema anterior a la 138, sin plantillas que conservar.
[[ "$chart_templates" == -1 || "$chart_templates" -gt 0 ]] \
  || fail "El baseline no trae las plantillas del plan de cuentas: ninguna empresa podría inicializar su contabilidad."
# -1: esquema anterior a la 140, sin asignación de roles que conservar.
[[ "$template_roles" == -1 || "$template_roles" -gt 0 ]] \
  || fail "El baseline no trae los roles de la plantilla: una empresa nueva nacería sin cuentas de cartera."
# -1: esquema anterior a la 142, sin catálogo fiscal que conservar.
[[ "$fiscal_types" == -1 || "$fiscal_types" -gt 0 ]] \
  || fail "El baseline no trae los tipos de comprobante fiscal: ninguna empresa podría emitir NCF ni e-CF."
# -1: esquema anterior a la 144, sin catálogo de conservación que conservar.
[[ "$retention_classes" == -1 || "$retention_classes" -gt 0 ]] \
  || fail "El baseline no trae el catálogo de conservación contable: las guardas de borrado quedarían sin plazo."
# -1: esquema anterior a la 160, sin catálogos de Cuentas de Clientes.
[[ "$account_types" == -1 || "$account_types" -gt 0 ]] \
  || fail "El baseline no trae los tipos de producto de Cuentas de Clientes."
[[ "$account_classes" == -1 || "$account_classes" -gt 0 ]] \
  || fail "El baseline no trae las clases regulatorias de Cuentas de Clientes."
# -1: esquema anterior a la 162, sin catálogo de tipos de movimiento.
[[ "$movement_types" == -1 || "$movement_types" -gt 0 ]] \
  || fail "El baseline no trae los tipos de movimiento de Cuentas de Clientes."
# -1: esquema anterior a la 197, sin catálogos de Cumplimiento.
[[ "$compliance_retention" == -1 || "$compliance_retention" -gt 0 ]] \
  || fail "El baseline no trae el catálogo de conservación de Cumplimiento: su bitácora no podría registrar eventos."
[[ "$mappings" -gt 0 ]] \
  || fail "El baseline no trae mapeos de planes: el catálogo comercial saldría vacío."
# Y lo contrario: nada que finja una sincronización que nunca ocurrió.
[[ "$remote_catalog" == 0 ]] \
  || fail "El baseline trae el espejo del catálogo remoto de otra instalación."
[[ "$pristine_state" == 1 ]] \
  || fail "El estado de sincronización del baseline no nace en 'NEVER'."

if [[ -f "$OUTPUT" ]]; then
  ARCHIVE_STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
  ARCHIVED="$ARCHIVE_DIR/algocredito_baseline_v${PADDED_VERSION}_before_${ARCHIVE_STAMP}.backup"
  mv "$OUTPUT" "$ARCHIVED"
  rm -f "$OUTPUT.sha256"
  [[ ! -f "$OUTPUT.version" ]] || mv "$OUTPUT.version" "$ARCHIVED.version"
  (cd "$ARCHIVE_DIR" && \
    sha256sum "$(basename "$ARCHIVED")" > "$(basename "$ARCHIVED").sha256")
fi
mv "$NEXT" "$OUTPUT"
(cd "$(dirname "$OUTPUT")" && \
  sha256sum "$(basename "$OUTPUT")" > "$(basename "$OUTPUT").sha256")
printf '%s\n' "$SOURCE_VERSION" > "$OUTPUT.version"
BASELINE_VERSION_VALUE="$SOURCE_VERSION" \
BASELINE_ARTIFACT_VALUE="$(basename "$OUTPUT")" \
BASELINE_CHECKSUM_VALUE="$BASELINE_ARTIFACT_CHECKSUM" \
BASELINE_SCHEMA_CHECKSUM_VALUE="$BASELINE_SCHEMA_CHECKSUM" \
BASELINE_DATA_CHECKSUM_VALUE="$BASELINE_DATA_CHECKSUM" \
  python3 - "$MANIFEST.next" <<'PY'
import json
import os
import sys

payload = {
    "formatVersion": 1,
    "baselineVersion": int(os.environ["BASELINE_VERSION_VALUE"]),
    "artifact": os.environ["BASELINE_ARTIFACT_VALUE"],
    "sha256": os.environ["BASELINE_CHECKSUM_VALUE"],
    "schemaSha256": os.environ["BASELINE_SCHEMA_CHECKSUM_VALUE"],
    "dataSha256": os.environ["BASELINE_DATA_CHECKSUM_VALUE"],
}
with open(sys.argv[1], "w", encoding="utf-8") as stream:
    json.dump(payload, stream, ensure_ascii=False, indent=2)
    stream.write("\n")
PY
mv "$MANIFEST.next" "$MANIFEST"
# El registro versionado de huellas (DEPLOY-02) recibe el baseline que se
# publica en el repositorio, para que regenerate-baseline.sh pueda
# reconstruirlo cuando pase a ser histórico. Una huella ya registrada no se
# cambia: si no coincide, el esquema publicado de esa versión cambió.
if [[ "$(cd "$(dirname "$MANIFEST")" && pwd)" == "$ROOT/database" ]]; then
  python3 - "$ROOT/database/algocredito_baseline_fingerprints.json" "$SOURCE_VERSION" \
    "$BASELINE_SCHEMA_CHECKSUM" "$BASELINE_DATA_CHECKSUM" <<'PY' \
    || fail "La huella registrada de v$SOURCE_VERSION es distinta."
import json, os, sys
path, version, schema, data = sys.argv[1:5]
registry = json.load(open(path, encoding="utf-8")) if os.path.exists(path) else {"formatVersion": 1, "baselines": {}}
entry = {"schemaSha256": schema, "dataSha256": data}
previous = registry["baselines"].get(version)
if previous is not None and previous != entry:
    raise SystemExit(f"v{version}: {previous} frente a {entry}")
registry["baselines"][version] = entry
registry["baselines"] = dict(sorted(registry["baselines"].items(), key=lambda item: int(item[0])))
with open(path + ".next", "w", encoding="utf-8") as stream:
    json.dump(registry, stream, ensure_ascii=False, indent=2)
    stream.write("\n")
os.replace(path + ".next", path)
PY
  chmod 0644 "$ROOT/database/algocredito_baseline_fingerprints.json"
fi
# Artefacto no contiene secretos ni datos operativos. Debe poder leerlo la
# identidad aislada de build sin pertenecer al grupo de la aplicación.
chmod 0644 "$OUTPUT" "$OUTPUT.sha256" "$OUTPUT.version" "$MANIFEST"
trap - EXIT
cleanup

log "Baseline v$SOURCE_VERSION listo: $OUTPUT"
log "Esquema v$SOURCE_VERSION; planes $plans; tenants 0; usuarios 0; clientes 0; préstamos 0; pagos 0."
