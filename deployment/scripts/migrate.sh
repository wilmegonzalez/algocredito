#!/usr/bin/env bash
set -Eeuo pipefail

# La identidad de la instancia —nombre, rutas, usuario, base de datos— se
# resuelve en un solo sitio. Sin ella, cambiar el nombre de la aplicación
# obligaba a editar este archivo y una docena más.
# shellcheck source=lib/identity.sh
SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
source "$SCRIPT_DIR/lib/identity.sh"
# shellcheck source=lib/version-floors.sh
source "$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)/lib/version-floors.sh"
# shellcheck source=lib/migration-policy.sh
source "$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)/lib/migration-policy.sh"
# shellcheck source=lib/migration-observability.sh
source "$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)/lib/migration-observability.sh"

CHECK_PENDING=false
VERIFY_ONLY=false
MAINTENANCE_WINDOW=false
DIAGNOSE=false
SUMMARY_FILE=""
while [[ "${1:-}" == --* ]]; do
  case "$1" in
    --check-pending)     CHECK_PENDING=true ;;
    --verify-only)       VERIFY_ONLY=true ;;
    --maintenance-window) MAINTENANCE_WINDOW=true ;;
    --diagnose)          DIAGNOSE=true ;;
    --summary-file)
      [[ $# -ge 2 ]] || { echo "Falta ruta para --summary-file." >&2; exit 64; }
      SUMMARY_FILE="$2"
      shift
      ;;
    --) shift; break ;;
    *) echo "Opción desconocida: $1" >&2; exit 64 ;;
  esac
  shift
done
DATABASE_DIR="${1:-$APP_CURRENT_LINK/database}"
MIGRATION_ENV="${MIGRATION_ENV:-$APP_MIGRATION_ENV_FILE}"
APP_ENV="${APP_ENV:-$APP_ENV_FILE}"

MIGRATION_RUN_ID="$(date -u +%Y%m%dT%H%M%SZ)-$$"
MIGRATION_STARTED_AT="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
MIGRATION_OUTCOME="migration_not_started"
MIGRATION_BEFORE_VERSION=""
MIGRATION_AFTER_VERSION=""
MIGRATION_ATTEMPTED=""
MIGRATION_FAILED_STAGE="migration_not_started"
MIGRATION_APPLIED_VERSIONS=()
MIGRATION_OBSERVABILITY_READY=false
MIGRATION_LOG_DIR="${MIGRATION_LOG_DIR:-/var/log/$APP_SLUG-migrations}"
SUMMARY_FILE="${SUMMARY_FILE:-$MIGRATION_LOG_DIR/latest.json}"
case "$SUMMARY_FILE" in
  "$MIGRATION_LOG_DIR"/*) ;;
  *) echo "--summary-file debe quedar dentro de $MIGRATION_LOG_DIR." >&2; exit 64 ;;
esac
MIGRATION_DETAIL_LOG="$MIGRATION_LOG_DIR/migration-$MIGRATION_RUN_ID.log"
MIGRATION_DIAGNOSTIC_COMMAND="sudo $0 --diagnose $DATABASE_DIR"
VERSION_ERROR=""

# Versión registrada en el ledger; 0 si la base todavía no tiene ledger.
#
# Son dos consultas a propósito. PostgreSQL resuelve las tablas al analizar la
# sentencia, antes de evaluar nada, así que
#   CASE WHEN to_regclass('public.schema_migrations') IS NULL THEN 0
#        ELSE (SELECT max(version) FROM schema_migrations) END
# falla en una base vacía con «relation "schema_migrations" does not exist»,
# y una instalación nueva se reportaba como fallo de conexión.
ledger_version() {
  local url="$1" exists
  exists="$(psql "$url" -X -v ON_ERROR_STOP=1 -Atqc \
    "SELECT to_regclass('public.schema_migrations') IS NOT NULL")" || return 1
  if [[ "$exists" == "t" ]]; then
    psql "$url" -X -v ON_ERROR_STOP=1 -Atqc \
      'SELECT coalesce(max(version), 0) FROM schema_migrations'
  else
    printf '0\n'
  fi
}

cleanup() {
  local status=$?
  trap - EXIT INT TERM
  if [[ "$MIGRATION_OBSERVABILITY_READY" == "true" ]]; then
    # Una salida 0 nunca es un fallo: no se publica etapa fallida.
    [[ $status -ne 0 ]] || MIGRATION_FAILED_STAGE=""
    if [[ -n "${MIGRATION_DATABASE_URL:-}" ]]; then
      MIGRATION_AFTER_VERSION="$(ledger_version "$MIGRATION_DATABASE_URL" 2>/dev/null || true)"
    fi
    applied_csv="$(IFS=,; printf '%s' "${MIGRATION_APPLIED_VERSIONS[*]:-}")"
    if ! app_migration_write_summary \
      "$SUMMARY_FILE" "$MIGRATION_DETAIL_LOG" "$applied_csv"; then
      echo "No se pudo escribir resumen sanitizado de migraciones." >&2
    fi
  fi
  [[ -z "$VERSION_ERROR" ]] || rm -f "$VERSION_ERROR"
  unset MIGRATION_DATABASE_URL DATABASE_URL APP_DB_ROLE
  exit "$status"
}
trap cleanup EXIT INT TERM

# APP_MIGRATE_SELFTEST=1 solo salta la comprobación de root, para ejercitar
# el script contra un PostgreSQL de prueba (deployment/tests). No relaja nada
# más: los entornos, el baseline, su checksum y el ledger se validan igual.
[[ $EUID -eq 0 || "${APP_MIGRATE_SELFTEST:-}" == "1" ]] || {
  echo "migrate.sh debe ejecutarse como root." >&2
  exit 77
}
app_migration_init_log "$MIGRATION_DETAIL_LOG"
MIGRATION_OBSERVABILITY_READY=true
[[ -r "$MIGRATION_ENV" && -r "$APP_ENV" ]] || {
  echo "Faltan archivos de entorno de migración." >&2
  exit 66
}
[[ -f "$DATABASE_DIR/algocredito_baseline.json" ]] || {
  echo "No se encontró algocredito_baseline.json." >&2
  exit 66
}

set -a
# Archivos root-owned creados por Ansible.
# shellcheck disable=SC1090
source "$MIGRATION_ENV"
# shellcheck disable=SC1090
source "$APP_ENV"
set +a

: "${MIGRATION_DATABASE_URL:?MIGRATION_DATABASE_URL es obligatoria}"
: "${DATABASE_URL:?DATABASE_URL es obligatoria}"
: "${APP_DB_ROLE:?APP_DB_ROLE es obligatorio}"
[[ "$APP_DB_ROLE" =~ ^[a-z_][a-z0-9_]*$ ]] || {
  echo "APP_DB_ROLE no es un identificador PostgreSQL válido." >&2
  exit 65
}
# 161: rol opcional de importación de autorizaciones regulatorias firmadas.
APP_DB_REGULATORY_ROLE="${APP_DB_REGULATORY_ROLE:-}"
[[ -z "$APP_DB_REGULATORY_ROLE" || "$APP_DB_REGULATORY_ROLE" =~ ^[a-z_][a-z0-9_]*$ ]] || {
  echo "APP_DB_REGULATORY_ROLE no es un identificador PostgreSQL válido." >&2
  exit 65
}

if [[ "$MAINTENANCE_WINDOW" == "true" ]]; then
  command -v systemctl >/dev/null || {
    echo "La ventana de mantenimiento requiere systemd para demostrar que el API está detenido." >&2
    exit 69
  }
  unit_state="$(systemctl show "$APP_API_UNIT" -p LoadState --value 2>/dev/null || true)"
  [[ -n "$unit_state" && "$unit_state" != "not-found" ]] || {
    echo "No se pudo demostrar el estado de $APP_API_UNIT." >&2
    exit 69
  }
  if systemctl is-active --quiet "$APP_API_UNIT"; then
    echo "$APP_API_UNIT sigue activo; no se permite una migración destructiva." >&2
    exit 69
  fi
  echo "Ventana de mantenimiento verificada: $APP_API_UNIT está detenido."
fi

PSQL=(psql "$MIGRATION_DATABASE_URL" -X -v ON_ERROR_STOP=1 -P pager=off)

VERSION_ERROR="$(mktemp "$MIGRATION_LOG_DIR/.version-error.XXXXXX")"
chmod 0600 "$VERSION_ERROR"
# Primero solo la conexión: es lo único que puede llamarse fallo de conexión.
if ! "${PSQL[@]}" -Atqc 'SELECT 1' >/dev/null 2>"$VERSION_ERROR"; then
  app_migration_sanitize < "$VERSION_ERROR" >> "$MIGRATION_DETAIL_LOG"
  rm -f "$VERSION_ERROR"
  VERSION_ERROR=""
  MIGRATION_OUTCOME="migration_not_started"
  MIGRATION_FAILED_STAGE="database_connection_failed"
  echo "No se pudo conectar a PostgreSQL. Release no activado." >&2
  exit 69
fi
# Después el ledger. Una base vacía, sin schema_migrations, es versión 0: la
# instalación nueva que restaura el baseline más abajo.
if ! MIGRATION_BEFORE_VERSION="$(ledger_version "$MIGRATION_DATABASE_URL" 2>"$VERSION_ERROR")"; then
  app_migration_sanitize < "$VERSION_ERROR" >> "$MIGRATION_DETAIL_LOG"
  rm -f "$VERSION_ERROR"
  VERSION_ERROR=""
  MIGRATION_OUTCOME="migration_not_started"
  MIGRATION_FAILED_STAGE="ledger_read_failed"
  echo "PostgreSQL responde, pero no se pudo leer schema_migrations. Release no activado." >&2
  exit 65
fi
app_migration_sanitize < "$VERSION_ERROR" >> "$MIGRATION_DETAIL_LOG"
rm -f "$VERSION_ERROR"
VERSION_ERROR=""
MIGRATION_AFTER_VERSION="$MIGRATION_BEFORE_VERSION"

load_migration_inventory() {
  local file name version next=2
  # Claves exclusivamente numéricas: array indexado, también en Bash3 de macOS.
  local -a by_version=()
  MIGRATION_FILES=()
  MIGRATION_PREFLIGHTS=()
  shopt -s nullglob
  for file in "$DATABASE_DIR"/algocredito_upgrade_*.sql; do
    name="$(basename "$file")"
    [[ "$name" =~ ^algocredito_upgrade_([0-9]+)(_[a-zA-Z0-9_]+)?\.sql$ ]] || {
      echo "Nombre de migración inválido: $name" >&2
      return 65
    }
    version=$((10#${BASH_REMATCH[1]}))
    ((version >= 2)) && [[ -z "${by_version[$version]:-}" ]] || {
      echo "Versión de migración duplicada o inválida: $name" >&2
      return 65
    }
    by_version[$version]="$file"
  done
  ((${#by_version[@]} > 0)) || { echo "No hay migraciones SQL." >&2; return 65; }
  while ((${#MIGRATION_FILES[@]} < ${#by_version[@]})); do
    [[ -n "${by_version[$next]:-}" ]] || {
      echo "Falta archivo de migración para versión $next." >&2
      return 65
    }
    MIGRATION_FILES+=("${by_version[$next]}")
    next=$((next + 1))
  done
  LATEST_MIGRATION_VERSION=$((next - 1))
  for file in "$DATABASE_DIR"/algocredito_preflight_*.sql; do
    name="$(basename "$file")"
    [[ "$name" =~ ^algocredito_preflight_([0-9]+)_[a-zA-Z0-9_]+\.sql$ ]] || {
      echo "Nombre de preflight inválido: $name" >&2
      return 65
    }
    version=$((10#${BASH_REMATCH[1]}))
    [[ -n "${by_version[$version]:-}" ]] || {
      echo "Preflight sin migración correspondiente: $name" >&2
      return 65
    }
    [[ -z "${MIGRATION_PREFLIGHTS[$version]:-}" ]] || {
      echo "Más de un preflight para versión $version." >&2
      return 65
    }
    MIGRATION_PREFLIGHTS[$version]="$file"
  done
}

read_baseline_manifest() {
  python3 - "$DATABASE_DIR/algocredito_baseline.json" <<'PY'
import json
import re
import sys

with open(sys.argv[1], encoding="utf-8") as stream:
    value = json.load(stream)
version = value.get("baselineVersion")
artifact = value.get("artifact")
checksum = value.get("sha256")
schema_checksum = value.get("schemaSha256")
if value.get("formatVersion") != 1:
    raise SystemExit("formato de baseline no soportado")
if not isinstance(version, int) or version < 1:
    raise SystemExit("baselineVersion inválida")
if not isinstance(artifact, str) or not re.fullmatch(r"algocredito_baseline_v[0-9]{3,}\.backup", artifact):
    raise SystemExit("artifact inválido")
if not isinstance(checksum, str) or not re.fullmatch(r"[a-f0-9]{64}", checksum):
    raise SystemExit("sha256 inválido")
if not isinstance(schema_checksum, str) or not re.fullmatch(r"[a-f0-9]{64}", schema_checksum):
    raise SystemExit("schemaSha256 inválido")
print(f"{version}|{artifact}|{checksum}|{schema_checksum}")
PY
}

IFS='|' read -r BASELINE_VERSION BASELINE_ARTIFACT BASELINE_ARTIFACT_CHECKSUM \
  BASELINE_SCHEMA_CHECKSUM < <(read_baseline_manifest)
load_migration_inventory
[[ "$BASELINE_VERSION" == "$LATEST_MIGRATION_VERSION" ]] || {
  echo "Baseline v$BASELINE_VERSION; release exige v$LATEST_MIGRATION_VERSION." >&2
  echo "Regenera el baseline canónico antes de publicar este release." >&2
  exit 65
}
[[ -s "$DATABASE_DIR/$BASELINE_ARTIFACT" ]] || {
  echo "Falta el artefacto de baseline $BASELINE_ARTIFACT." >&2
  exit 66
}
actual_artifact_checksum="$(sha256sum "$DATABASE_DIR/$BASELINE_ARTIFACT" | cut -d' ' -f1)"
[[ "$actual_artifact_checksum" == "$BASELINE_ARTIFACT_CHECKSUM" ]] || {
  echo "Checksum inválido para $BASELINE_ARTIFACT." >&2
  exit 65
}
# El cliente tiene que poder leer el baseline antes de intentarlo.
#
# `pg_restore` 16 o anterior falla con «unsupported version (1.16) in file
# header», que no dice qué versión hace falta ni por qué. Se comprueba aquí
# para poder decirlo.
restore_major="$(app_pg_tool_major pg_restore || true)"
app_version_meets "$restore_major" "$APP_POSTGRES_MAJOR_FLOOR" || {
  echo "pg_restore ${restore_major:-desconocido} no puede leer un baseline de PostgreSQL $APP_POSTGRES_MAJOR_FLOOR." >&2
  echo "Instala el cliente de PostgreSQL $APP_POSTGRES_MAJOR_FLOOR y repite." >&2
  exit 65
}
pg_restore --list "$DATABASE_DIR/$BASELINE_ARTIFACT" >/dev/null || {
  echo "Baseline PostgreSQL ilegible: $BASELINE_ARTIFACT." >&2
  exit 65
}
actual_schema_checksum="$(app_baseline_schema_checksum "$DATABASE_DIR/$BASELINE_ARTIFACT")"
[[ "$actual_schema_checksum" == "$BASELINE_SCHEMA_CHECKSUM" ]] || {
  echo "Checksum del esquema baseline no coincide con el artefacto." >&2
  exit 65
}

# Valida semántica del ledger. Dos formas válidas:
# - historial legacy real, continuo desde 1;
# - una fila baseline_vNNN y upgrades reales continuos posteriores.
assert_valid_ledger() {
  local state baseline_count baseline_version baseline_name_version current gaps invalid
  local baseline_integrity='sm.applied_at IS NULL'
  if [[ "$(ledger_has_checksum)" == "t" ]]; then
    baseline_integrity="sm.checksum IS NULL OR sm.checksum !~ '^[a-f0-9]{64}$' OR sm.applied_at IS NULL"
  fi
  state="$("${PSQL[@]}" -Atqc \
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
     SELECT baseline_count, coalesce(baseline_version,0),
            coalesce(baseline_name_version,0), coalesce(current_version,0),
            CASE
              WHEN baseline_count > 1 THEN -1
              WHEN baseline_count = 1 AND baseline_version <> baseline_name_version THEN -1
              WHEN baseline_count = 1 AND EXISTS (
                SELECT 1 FROM schema_migrations sm
                 WHERE sm.version < baseline_version
              ) THEN -1
              WHEN baseline_count = 1 AND EXISTS (
                SELECT 1 FROM schema_migrations sm
                 WHERE sm.name ~ '^baseline_v[0-9]{3,}$'
                   AND ($baseline_integrity)
              ) THEN -1
              WHEN baseline_count = 0 AND minimum_version <> 1 THEN -1
              ELSE 0
            END AS invalid,
            coalesce((
              SELECT string_agg(expected::text, ',' ORDER BY expected)
              FROM generate_series(
                CASE WHEN baseline_count = 1 THEN baseline_version ELSE 1 END,
                current_version
              ) expected
              WHERE NOT EXISTS (
                SELECT 1 FROM schema_migrations sm WHERE sm.version = expected
              )
            ), '') AS gaps
       FROM state")"
  IFS='|' read -r baseline_count baseline_version baseline_name_version current invalid gaps <<< "$state"
  [[ "$invalid" == "0" ]] || {
    echo "schema_migrations tiene baseline inválido o mezcla historia ficticia." >&2
    return 65
  }
  [[ -z "$gaps" ]] || {
    echo "ERROR: faltan migraciones intermedias: $gaps" >&2
    return 65
  }
}

ledger_has_checksum() {
  "${PSQL[@]}" -Atqc \
    "SELECT EXISTS (SELECT 1 FROM information_schema.columns
       WHERE table_schema='public' AND table_name='schema_migrations'
         AND column_name='checksum')"
}

public_object_count() {
  "${PSQL[@]}" -Atqc \
    "SELECT
       (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
         WHERE n.nspname='public' AND c.relkind IN ('r','p','v','m','S','f','i','I'))
       + (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
            WHERE n.nspname='public')
       + (SELECT count(*) FROM pg_type t JOIN pg_namespace n ON n.oid=t.typnamespace
            WHERE n.nspname='public' AND t.typtype='e')
       + (SELECT count(*) FROM pg_extension e WHERE e.extnamespace='public'::regnamespace)"
}

legacy_v1_matches() {
  local expected actual major
  expected="$(cat "$SCRIPT_DIR/lib/legacy-v1-catalog.sha256")"
  [[ "$expected" =~ ^[a-f0-9]{64}$ ]] || return 1
  major="$("${PSQL[@]}" -Atqc "SELECT current_setting('server_version_num')::int / 10000")"
  [[ "$major" == "17" ]] || return 1
  actual="$("${PSQL[@]}" -Atq \
    -f "$SCRIPT_DIR/lib/legacy-v1-catalog.sql" | sha256sum | cut -d' ' -f1)" || return 1
  [[ "$actual" == "$expected" ]]
}

migration_is_covered() {
  local version="$1"
  "${PSQL[@]}" -Atqc \
    "SELECT EXISTS (
       SELECT 1 FROM schema_migrations sm
        WHERE sm.version = $version
           OR (sm.name ~ '^baseline_v[0-9]{3,}$' AND sm.version >= $version)
     )"
}

schema_exists="$("${PSQL[@]}" -Atqc \
  "SELECT CASE WHEN to_regclass('public.schema_migrations') IS NULL THEN 'no' ELSE 'yes' END")"

if [[ "$DIAGNOSE" == "true" ]]; then
  MIGRATION_OUTCOME="diagnostic_complete"
  MIGRATION_FAILED_STAGE=""
  if [[ "$schema_exists" == "yes" ]]; then
    if ! assert_valid_ledger; then
      MIGRATION_OUTCOME="diagnostic_found_invalid_ledger"
      MIGRATION_FAILED_STAGE="ledger_validation_failed"
      exit 65
    fi
    diagnostic_checksum_support="$("${PSQL[@]}" -Atqc \
      "SELECT EXISTS (
         SELECT 1 FROM information_schema.columns
          WHERE table_schema='public' AND table_name='schema_migrations'
            AND column_name='checksum'
       )")"
    diagnostic_pending=0
    diagnostic_mismatch=""
    for diagnostic_file in "${MIGRATION_FILES[@]}"; do
      diagnostic_name="$(basename "$diagnostic_file")"
      [[ "$diagnostic_name" =~ ^algocredito_upgrade_([0-9]+) ]] || continue
      diagnostic_version=$((10#${BASH_REMATCH[1]}))
      diagnostic_covered="$(migration_is_covered "$diagnostic_version")"
      if [[ "$diagnostic_covered" != "t" ]]; then
        diagnostic_pending=$((diagnostic_pending + 1))
        continue
      fi
      [[ "$diagnostic_checksum_support" == "t" ]] || continue
      diagnostic_stored="$("${PSQL[@]}" -Atqc \
        "SELECT coalesce(checksum,'') FROM schema_migrations
          WHERE version=$diagnostic_version
            AND name !~ '^baseline_v[0-9]{3,}$'")"
      [[ -z "$diagnostic_stored" \
         || "$diagnostic_stored" == "$(app_migration_file_checksum "$diagnostic_file")" ]] \
        || diagnostic_mismatch="$diagnostic_name"
    done
    if [[ -n "$diagnostic_mismatch" ]]; then
      MIGRATION_OUTCOME="diagnostic_found_checksum_mismatch"
      MIGRATION_ATTEMPTED="$diagnostic_mismatch"
      MIGRATION_FAILED_STAGE="migration_checksum_failed"
      echo "Diagnóstico detectó checksum distinto en $diagnostic_mismatch." >&2
      exit 65
    fi
    echo "Diagnóstico read-only: ledger válido; esquema v$MIGRATION_BEFORE_VERSION."
    echo "Migraciones pendientes: $diagnostic_pending."
  else
    if [[ "$(public_object_count)" == "0" ]]; then
      echo "Diagnóstico read-only: base vacía sin schema_migrations; versión 0."
    elif legacy_v1_matches; then
      echo "Diagnóstico read-only: esquema histórico v1 reconocido; upgrade 002 pendiente."
    else
      echo "Base con objetos sin ledger; no coincide con v1 canónica." >&2
      MIGRATION_OUTCOME="diagnostic_found_invalid_ledger"
      MIGRATION_FAILED_STAGE="legacy_schema_unrecognized"
      exit 65
    fi
  fi
  echo "No se aplicaron migraciones, verificaciones ni privilegios."
  exit 0
fi

# Audit16.3: compatibility is evidence for this exact target and SQL inventory.
# Check before restore, bootstrap 002, checksum adoption or runtime GRANTs.
# Diagnosis remains read-only and does not itself certify an upgrade route.
compatibility_kind="history"
compatibility_source="$MIGRATION_BEFORE_VERSION"
compatibility_applied="$MIGRATION_BEFORE_VERSION"
compatibility_checksum=""
if [[ "$schema_exists" == "no" ]]; then
  if [[ "$(public_object_count)" == "0" ]]; then
    compatibility_kind="empty"
  elif legacy_v1_matches; then
    compatibility_source=1
    compatibility_applied=1
  else
    MIGRATION_OUTCOME="migration_rejected_by_policy"
    MIGRATION_FAILED_STAGE="legacy_schema_unrecognized"
    echo "Base con objetos sin ledger; no coincide con v1 canónica." >&2
    exit 65
  fi
else
  assert_valid_ledger || {
    MIGRATION_OUTCOME="migration_rejected_by_policy"
    MIGRATION_FAILED_STAGE="ledger_validation_failed"
    exit 65
  }
  compatibility_baseline="$("${PSQL[@]}" -Atqc     "SELECT coalesce(max(version),0) FROM schema_migrations WHERE name ~ '^baseline_v[0-9]{3,}$'")"
  if [[ "$compatibility_baseline" != "0" ]]; then
    compatibility_kind="baseline"
    compatibility_source="$compatibility_baseline"
    if [[ "$(ledger_has_checksum)" == "t" ]]; then
      compatibility_checksum="$("${PSQL[@]}" -Atqc         "SELECT coalesce(checksum,'') FROM schema_migrations WHERE name ~ '^baseline_v[0-9]{3,}$'")"
    fi
  fi
fi
if ! python3 "$SCRIPT_DIR/lib/baseline-compatibility.py" guard "$DATABASE_DIR"     --kind "$compatibility_kind" --source "$compatibility_source"     --applied "$compatibility_applied" --checksum "$compatibility_checksum"; then
  MIGRATION_OUTCOME="migration_rejected_by_policy"
  MIGRATION_FAILED_STAGE="baseline_compatibility_failed"
  echo "Ruta sin evidencia compatible. No se modificó la base; release no activado." >&2
  exit 65
fi

if [[ "$CHECK_PENDING" == "true" ]]; then
  if [[ "$schema_exists" == "no" ]]; then
    if [[ "$(public_object_count)" != "0" ]] && ! legacy_v1_matches; then
      echo "Base con objetos sin ledger; no coincide con v1 canónica." >&2
      MIGRATION_OUTCOME="migration_rejected_by_policy"
      MIGRATION_FAILED_STAGE="legacy_schema_unrecognized"
      exit 65
    fi
    MIGRATION_OUTCOME="migration_pending"
    MIGRATION_FAILED_STAGE=""
    if [[ "$(public_object_count)" == "0" ]]; then
      echo "Esquema limpio pendiente."
    else
      echo "Esquema histórico v1 reconocido; upgrade pendiente."
    fi
    exit 0
  fi
  if ! assert_valid_ledger; then
    MIGRATION_OUTCOME="migration_rejected_by_policy"
    MIGRATION_FAILED_STAGE="ledger_validation_failed"
    exit 65
  fi
  shopt -s nullglob
  for migration in "${MIGRATION_FILES[@]}"; do
    filename="$(basename "$migration")"
    if [[ "$filename" =~ ^algocredito_upgrade_([0-9]+)(_|\.sql$) ]]; then
      version=$((10#${BASH_REMATCH[1]}))
    else
      MIGRATION_OUTCOME="migration_rejected_by_policy"
      MIGRATION_FAILED_STAGE="migration_filename_invalid"
      echo "Nombre de migración inválido: $filename" >&2
      exit 65
    fi
    applied="$(migration_is_covered "$version")"
    if [[ "$applied" != "t" ]]; then
      echo "Migración pendiente: $filename"
      MIGRATION_OUTCOME="migration_pending"
      MIGRATION_FAILED_STAGE=""
      exit 0
    fi
  done
  echo "No existen migraciones nuevas."
  MIGRATION_OUTCOME="no_change"
  MIGRATION_FAILED_STAGE=""
  exit 3
fi

applied_any=false
# Versiones aplicadas en esta pasada, con su huella, para sellarlas al final.
applied_now=()

if [[ "$schema_exists" == "no" ]]; then
  public_objects="$(public_object_count)"
  if [[ "$public_objects" != "0" ]]; then
    if ! legacy_v1_matches; then
      MIGRATION_OUTCOME="migration_rejected_by_policy"
      MIGRATION_FAILED_STAGE="legacy_schema_unrecognized"
      echo "La base contiene objetos sin ledger y no coincide con v1 canónica." >&2
      echo "No se aplicará SQL sobre un esquema histórico desconocido." >&2
      exit 65
    fi
    echo "Esquema v1 original reconocido; creando ledger con migración 002..."
    MIGRATION_ATTEMPTED="$(basename "${MIGRATION_FILES[0]}")"
    MIGRATION_OUTCOME="migration_sql_started"
    MIGRATION_FAILED_STAGE="migration_sql_failed"
    if ! app_migration_run_logged "$MIGRATION_DETAIL_LOG" \
      "${PSQL[@]}" -f "${MIGRATION_FILES[0]}"; then
      echo "Falló bootstrap histórico 002. Release no activado." >&2
      exit 70
    fi
    schema_exists=yes
    if ! assert_valid_ledger || [[ "$(ledger_version "$MIGRATION_DATABASE_URL")" != "2" ]]; then
      MIGRATION_OUTCOME="migration_sql_failed"
      MIGRATION_FAILED_STAGE="legacy_bootstrap_invalid"
      echo "Bootstrap 002 no creó ledger v1-v2 válido. Release no activado." >&2
      exit 70
    fi
    applied_now+=("2:$(app_migration_file_checksum "${MIGRATION_FILES[0]}")")
    MIGRATION_APPLIED_VERSIONS+=(2)
    MIGRATION_OUTCOME="migration_committed"
    MIGRATION_FAILED_STAGE=""
    applied_any=true
  else
  echo "Restaurando baseline canónico v$BASELINE_VERSION..."
  MIGRATION_ATTEMPTED="baseline_v$(printf '%03d' "$BASELINE_VERSION")"
  MIGRATION_OUTCOME="migration_sql_started"
  MIGRATION_FAILED_STAGE="migration_sql_failed"
  if ! app_migration_run_logged "$MIGRATION_DETAIL_LOG" \
    pg_restore --exit-on-error --single-transaction --no-owner --no-privileges \
      --dbname="$MIGRATION_DATABASE_URL" "$DATABASE_DIR/$BASELINE_ARTIFACT"; then
    echo "Falló restauración transaccional del baseline. Release no activado." >&2
    exit 70
  fi
  MIGRATION_APPLIED_VERSIONS+=("$BASELINE_VERSION")
  MIGRATION_OUTCOME="migration_committed"
  # Lo restaurado tiene que ser exactamente el baseline del manifiesto: una
  # sola fila baseline_vNNN, con su versión y la huella del esquema.
  MIGRATION_FAILED_STAGE="baseline_validation_failed"
  restored_ledger="$("${PSQL[@]}" -Atqc \
    "SELECT count(*)::text || '|' || coalesce(max(version), 0)::text || '|'
            || coalesce(max(name), '') || '|' || coalesce(max(checksum), '')
       FROM schema_migrations")"
  [[ "$restored_ledger" == "1|$BASELINE_VERSION|$MIGRATION_ATTEMPTED|$BASELINE_SCHEMA_CHECKSUM" ]] || {
    echo "El baseline restaurado no coincide con el manifiesto (v$BASELINE_VERSION)." >&2
    echo "Revisa el log root-only y usa --diagnose. Release no activado." >&2
    exit 65
  }
  MIGRATION_FAILED_STAGE=""
  echo "Migración confirmada: $MIGRATION_ATTEMPTED."
  applied_any=true
  schema_exists=yes
  # Su verificación corre con las del resto de la pasada.
  fi
fi

if ! assert_valid_ledger; then
  MIGRATION_OUTCOME="migration_rejected_by_policy"
  MIGRATION_FAILED_STAGE="ledger_validation_failed"
  exit 65
fi
baseline_ledger_checksum=""
if [[ "$(ledger_has_checksum)" == "t" ]]; then
  baseline_ledger_checksum="$("${PSQL[@]}" -Atqc \
    "SELECT coalesce(checksum,'') FROM schema_migrations
      WHERE name = 'baseline_v$(printf '%03d' "$BASELINE_VERSION")'")"
fi
if [[ -n "$baseline_ledger_checksum" \
   && "$baseline_ledger_checksum" != "$BASELINE_SCHEMA_CHECKSUM" ]]; then
  MIGRATION_OUTCOME="migration_rejected_by_policy"
  MIGRATION_FAILED_STAGE="baseline_checksum_failed"
  echo "El checksum del esquema baseline no coincide con el manifiesto." >&2
  exit 65
fi

# ---------------------------------------------------------------------------
# Huella del archivo con el que se aplicó cada migración.
#
# `migrate.sh` decide por número de versión: una migración ya registrada no se
# vuelve a ejecutar nunca. Si alguien la edita después de aplicarla, la
# corrección se queda en el repositorio y no llega a la base, en silencio.
#
# La columna existe desde la migración 082. Mientras no esté, todo esto se
# omite y el script se comporta como antes: así una base atrasada puede
# seguir migrando hasta llegar a la 082.
# ---------------------------------------------------------------------------
checksums_supported="$(ledger_has_checksum)"

file_checksum() {
  app_migration_file_checksum "$1"
}

# Sella una migración recién aplicada. `applied_at` y el sello coinciden, así
# que la huella verifica de verdad el texto que corrió.
record_checksum() {
  local version="$1" sum="$2"
  [[ "$checksums_supported" == "t" ]] || return 0
  "${PSQL[@]}" -q -c \
    "UPDATE schema_migrations
        SET checksum = '$sum', checksum_recorded_at = CURRENT_TIMESTAMP
      WHERE version = $version" >/dev/null
}

# Comprueba una migración ya aplicada.
#
# Sin huella previa la sella y avisa: se observó después de aplicar, así que
# no verifica el texto original, pero desde aquí cualquier edición se detecta.
# Con huella distinta se detiene, porque el archivo cambió después de correr y
# la base **no** tiene ese cambio.
verify_checksum() {
  local version="$1" filename="$2" sum="$3" stored
  [[ "$checksums_supported" == "t" ]] || return 0
  stored="$("${PSQL[@]}" -Atqc \
    "SELECT coalesce(checksum, '') FROM schema_migrations WHERE version = $version")"
  if [[ -z "$stored" ]]; then
    record_checksum "$version" "$sum"
    echo "Huella registrada para $filename (observada, no verificada en origen)."
    return 0
  fi
  [[ "$stored" == "$sum" ]] && return 0
  echo "ERROR: $filename cambió después de haberse aplicado." >&2
  echo "  huella en la base: $stored" >&2
  echo "  huella del archivo: $sum" >&2
  echo "  La base no tiene ese cambio y este script no la reejecuta." >&2
  echo "  Restaura el archivo original y escribe una migración nueva." >&2
  # `return`, no `exit`: con `set -e` el script aborta igual con este código,
  # pero así la función se puede probar sin matar al proceso que la llama.
  return 65
}

# ---------------------------------------------------------------------------
# Verificación de lo aplicado.
#
# Cada migración trae su `algocredito_verify_NNN_*.sql`, y hasta ahora nadie los
# ejecutaba: el despliegue daba por buena una migración que hubiera quedado a
# medias. Aquí se corren, y una que no pase detiene el despliegue antes de
# activar el release.
#
# **No todas pueden correr sobre una base con datos.** Nueve de ellas insertan
# filas de prueba para ejercitar el esquema, y cuatro ni siquiera las revierten:
# ejecutarlas en producción dejaría clientes, sucursales o cuadres inventados
# entre los de verdad. Esas se saltan, y se dice por qué.
# ---------------------------------------------------------------------------
# ---------------------------------------------------------------------------
# Qué declara cada verificación, y qué impone PostgreSQL.
#
# Antes esto era un `grep` de INSERT INTO, DELETE FROM y UPDATE ... SET. Acertaba
# con las 58 verificaciones que hay hoy —lo comprobé ejecutándolas todas— pero
# acertaba por suerte. No ve un TRUNCATE, ni un MERGE, ni un CALL, ni una
# sentencia construida dentro de un bloque DO con EXECUTE format(...), ni nada
# de DDL. Bastaba escribir la siguiente verificación de otra forma para que un
# script automático modificara datos de clientes reales.
#
# Ahora hay dos capas, y la segunda no depende de leer el texto:
#
#   1. Cada archivo **declara** su modo en la primera línea. `fixtures` escribe
#      filas de prueba y no se ejecuta aquí; `read-only` no escribe.
#   2. Las de solo lectura se ejecutan con `default_transaction_read_only = on`.
#      Eso lo impone el servidor, no una expresión regular: probado contra
#      PostgreSQL real con INSERT, UPDATE, DELETE, TRUNCATE, MERGE, CREATE,
#      ALTER, DROP, un DO con INSERT dentro y un DO con EXECUTE dinámico. Los
#      diez se detienen; los SELECT pasan.
#
# Un archivo sin declarar se ejecuta igualmente en solo lectura —es lo seguro—
# y se avisa, porque significa que alguien añadió una verificación sin decir
# qué hace.
# ---------------------------------------------------------------------------
verification_mode() {
  local declarado
  declarado="$(
    sed -nE 's/^--[[:space:]]*verify-mode:[[:space:]]*([a-z-]+).*/\1/p' "$1" | head -1
  )"
  case "$declarado" in
    read-only|fixtures) printf '%s' "$declarado" ;;
    *)                  printf 'sin-declarar' ;;
  esac
}

# Ejecuta una verificación. Devuelve 0 si pasa, 1 si no.
run_one_verification() {
  local file="$1" name output
  name="$(basename "$file")"
  local modo
  modo="$(verification_mode "$file")"
  if [[ "$modo" == "fixtures" ]]; then
    echo "  omitida $name: escribe filas de prueba y no puede correr sobre datos reales."
    return 0
  fi
  if [[ "$modo" == "sin-declarar" ]]; then
    echo "  AVISO $name no declara verify-mode; se ejecuta en solo lectura." >&2
    echo "        Añádele '-- verify-mode: read-only' o '-- verify-mode: fixtures'." >&2
  fi
  # `ON_ERROR_STOP` cubre las que usan RAISE EXCEPTION; el grep cubre las que
  # devuelven su resultado como texto. Hacen falta los dos: 24 de 56 avisan de
  # una forma y el resto de la otra.
  # La transacción de solo lectura es la garantía de verdad. Va aquí y no en
  # el archivo para que no dependa de que quien lo escriba se acuerde.
  if ! output="$("${PSQL[@]}" -c 'SET default_transaction_read_only = on' -f "$file" 2>&1)"; then
    printf '%s\n' "$output" | app_migration_sanitize >> "$MIGRATION_DETAIL_LOG"
    # Un intento de escritura se distingue de un fallo de la verificación: lo
    # primero es un archivo mal clasificado, lo segundo un esquema que no
    # cumple lo que dice la migración. Confundirlos manda a buscar el problema
    # al sitio equivocado.
    if grep -q 'read-only transaction' <<<"$output"; then
      echo "  FALLÓ $name: intentó escribir declarándose de solo lectura." >&2
      echo "    PostgreSQL lo detuvo. Si de verdad necesita escribir, declárala" >&2
      echo "    como '-- verify-mode: fixtures' y no correrá en producción." >&2
      echo "  Revisa log root-only y usa --diagnose." >&2
      return 1
    fi
    echo "  FALLÓ $name:" >&2
    echo "  Revisa log root-only y usa --diagnose." >&2
    return 1
  fi
  if grep -qE '(FALTA|FALLO|PENDIENTE):' <<<"$output"; then
    printf '%s\n' "$output" | app_migration_sanitize >> "$MIGRATION_DETAIL_LOG"
    echo "  FALLÓ $name:" >&2
    echo "  La verificación reportó inconsistencias; detalle en log root-only." >&2
    return 1
  fi
  echo "  OK $name"
  return 0
}

# Las verificaciones antiguas hasta v136 no comparten contrato temporal:
# verify 094 consulta una columna creada después; verify 081 deja de ser cierta
# después. Se verifica el esquema final y, desde v137, cada nueva versión
# inmediatamente después de aplicarla. Así futuras verificaciones no podrán
# depender de cambios posteriores ni quedar obsoletas sin detectarse.
run_verifications() {
  local version padded file failures=0 announced=false
  for version in "$@"; do
    # Con `set -u`, un array vacío expandido con `:-` entrega una cadena
    # vacía. Filtrarla aquí evita tener que recordarlo en cada llamada.
    [[ -n "$version" ]] || continue
    if [[ "$announced" == "false" ]]; then
      echo "Verificando el esquema aplicado..."
      announced=true
    fi
    padded="$(printf '%03d' "$version")"
    baseline_entry="$("${PSQL[@]}" -Atqc \
      "SELECT name FROM schema_migrations WHERE version = $version AND name = 'baseline_v$padded'")"
    if [[ "$baseline_entry" == "baseline_v$padded" ]]; then
      # A canonical baseline represents the resulting schema, not execution
      # of this version's migration file. Its artifact/schema fingerprints
      # were validated before restore; migration-specific verify must run only
      # when the ledger records that migration itself.
      echo "  baseline v$version validado por identidad y checksum; verify de migración no reejecutado."
      continue
    fi
    file=""
    for candidate in "$DATABASE_DIR"/algocredito_verify_"$padded"_*.sql; do
      [[ -f "$candidate" ]] && file="$candidate" && break
    done
    if [[ -z "$file" ]]; then
      echo "  sin verificación para la migración $version"
      continue
    fi
    run_one_verification "$file" || failures=$((failures + 1))
  done
  if ((failures > 0)); then
    echo "ERROR: $failures verificación(es) no pasaron. El esquema no quedó como" >&2
    echo "  describe la migración. No actives el release." >&2
    return 65
  fi
  return 0
}

# ---------------------------------------------------------------------------
# Huecos en la secuencia.
#
# El bucle aplica por número de archivo y update.sh comprueba el máximo. Ni
# uno ni otro detectan un agujero: con la 87 ausente y la 88 y la 89 puestas,
# el máximo sigue siendo 89 y todo parece correcto. El arranque del backend sí
# lo detecta, pero para entonces el release ya está activo.
# ---------------------------------------------------------------------------
assert_no_version_gaps() {
  assert_valid_ledger
}

if [[ "$VERIFY_ONLY" == "true" ]]; then
  MIGRATION_OUTCOME="verification_started"
  MIGRATION_FAILED_STAGE="verification_failed"
  echo "Modo --verify-only: verifica únicamente versiones ya aplicadas."
  echo "No aplica migraciones, no cambia privilegios y no activa releases."
  current_version="$(ledger_version "$MIGRATION_DATABASE_URL")"
  if ! assert_no_version_gaps || ! run_verifications "$current_version"; then
    MIGRATION_OUTCOME="verification_failed"
    exit 65
  fi
  MIGRATION_OUTCOME="verification_succeeded"
  MIGRATION_FAILED_STAGE=""
  echo "Verificación completa; no se aplicó ninguna migración."
  exit 0
fi

# ---------------------------------------------------------------------------
# Compatibilidad hacia atrás de las migraciones que se aplican solas.
#
# El despliegue normal hace las cosas en este orden:
#
#   1. migra la base
#   2. activa el release nuevo
#
# Entre esos dos pasos —y durante todo un rollback— **la aplicación anterior
# sigue en marcha contra la base ya migrada**. Por eso una migración normal
# tiene que ser compatible hacia atrás: si borra una columna que el código
# anterior todavía lee, el rollback deja de ser una salida. Se puede volver a
# la aplicación de antes, pero ya no funciona, y PostgreSQL no se revierte.
#
# Esto no bloquea expand/contract, que es la forma correcta de hacerlo: añadir
# lo nuevo en un despliegue, migrar los datos, y retirar lo viejo en otro
# posterior, cuando ya nadie lo usa. Lo que bloquea es hacer las dos mitades a
# la vez sin decirlo.
#
# Para una migración que de verdad necesite ventana de mantenimiento, se
# declara en su cabecera:
#
#   -- migration-window: maintenance
#
# Y entonces update.sh no la aplica sola: hay que usar --maintenance-window, con el
# servicio detenido. Declararlo es una línea; el problema era que no había
# forma de distinguir una cosa de la otra.
#
# Solo se revisan las migraciones **pendientes**. Las ya aplicadas no se tocan
# ni se releen: llevan checksum y cambiarlas rompería el despliegue.
# ---------------------------------------------------------------------------
migration_window() {
  app_migration_window "$1"
}

# Devuelve 0 si la migración es segura de aplicar en un despliegue normal.
check_backward_compatible() {
  local archivo="$1" nombre ventana hallazgos=""
  nombre="$(basename "$archivo")"
  ventana="$(migration_window "$archivo")"

  if [[ "$ventana" == "maintenance" && "$MAINTENANCE_WINDOW" != "true" ]]; then
    echo "ERROR: $nombre declara que necesita ventana de mantenimiento." >&2
    echo "  No se aplica en un despliegue normal, porque entre migrar y activar" >&2
    echo "  la aplicación anterior sigue corriendo contra esta base." >&2
    echo "  Detén el servicio y aplícala a mano, o divídela en expand/contract." >&2
    return 65
  fi

  # Las sentencias, sin los comentarios: una migración que *explica* por qué no
  # borra una columna no puede fallar por mencionarlo.
  hallazgos="$(app_migration_destructive_findings "$archivo")"

  if [[ -n "$hallazgos" ]]; then
    if [[ "$MAINTENANCE_WINDOW" == "true" ]]; then
      echo "Ventana verificada: se permite $nombre pese a su cambio destructivo."
      return 0
    fi
    echo "ERROR: $nombre no es compatible con la aplicación anterior." >&2
    echo "  Entre migrar y activar, y durante todo un rollback, el código de" >&2
    echo "  antes sigue leyendo esta base. Esto lo rompería:" >&2
    printf '%s' "$hallazgos" >&2
    echo "  Opciones:" >&2
    echo "    - Divídela en expand/contract: añade ahora, retira en el" >&2
    echo "      despliegue siguiente, cuando ya nadie use lo viejo." >&2
    echo "    - Si de verdad necesita parar el servicio, decláralo poniendo" >&2
    echo "      '-- migration-window: maintenance' en su cabecera." >&2
    return 65
  fi
  return 0
}

shopt -s nullglob
for migration in "${MIGRATION_FILES[@]}"; do
  filename="$(basename "$migration")"
  if [[ "$filename" =~ ^algocredito_upgrade_([0-9]+)(_|\.sql$) ]]; then
    version=$((10#${BASH_REMATCH[1]}))
  else
    MIGRATION_OUTCOME="migration_rejected_by_policy"
    MIGRATION_FAILED_STAGE="migration_filename_invalid"
    echo "Nombre de migración inválido: $filename" >&2
    exit 65
  fi
  checksum="$(file_checksum "$migration")"
  applied="$(migration_is_covered "$version")"
  if [[ "$applied" == "t" ]]; then
    # Un baseline cubre la estructura histórica, pero no afirma que ejecutó
    # cada archivo. Solo se compara checksum cuando existe esa fila real.
    direct_entry="$("${PSQL[@]}" -Atqc \
      "SELECT EXISTS (SELECT 1 FROM schema_migrations WHERE version = $version
                       AND name !~ '^baseline_v[0-9]{3,}$')")"
    if [[ "$direct_entry" == "t" ]] \
       && ! verify_checksum "$version" "$filename" "$checksum"; then
      MIGRATION_ATTEMPTED="$filename"
      MIGRATION_OUTCOME="migration_rejected_by_policy"
      MIGRATION_FAILED_STAGE="migration_checksum_failed"
      exit 65
    fi
    continue
  fi

  # Pendiente: se revisa antes de aplicarla, no después.
  MIGRATION_ATTEMPTED="$filename"
  if ! check_backward_compatible "$migration"; then
    MIGRATION_OUTCOME="migration_rejected_by_policy"
    MIGRATION_FAILED_STAGE="migration_policy_rejected"
    exit 65
  fi

  preflight="${MIGRATION_PREFLIGHTS[$version]:-}"
  if [[ -n "$preflight" ]]; then
    echo "Ejecutando preflight $(basename "$preflight")..."
    MIGRATION_OUTCOME="migration_preflight_started"
    MIGRATION_FAILED_STAGE="migration_preflight_failed"
    # Tres diagnósticos históricos usan tablas TEMP no persistentes.
    # PostgreSQL prohíbe CREATE TEMP en modo read-only. Los demás,
    # incluidos los futuros, se ejecutan bajo protección del servidor.
    preflight_command=("${PSQL[@]}")
    case "$version" in
      37|38|41) ;;
      *) preflight_command+=(-c 'SET default_transaction_read_only = on') ;;
    esac
    if ! app_migration_run_logged "$MIGRATION_DETAIL_LOG" \
      "${preflight_command[@]}" -f "$preflight"; then
      echo "Preflight falló para $filename. Release no activado." >&2
      exit 65
    fi
  fi

  echo "Aplicando $filename..."
  MIGRATION_OUTCOME="migration_sql_started"
  MIGRATION_FAILED_STAGE="migration_sql_failed"
  if ! app_migration_run_logged "$MIGRATION_DETAIL_LOG" \
    "${PSQL[@]}" -f "$migration"; then
    committed_after_error="$("${PSQL[@]}" -Atqc \
      "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version=$version)" \
      2>/dev/null || true)"
    if [[ "$committed_after_error" == "t" ]]; then
      MIGRATION_APPLIED_VERSIONS+=("$version")
      echo "SQL reportó fallo, pero versión $version ya quedó confirmada." >&2
    else
      echo "SQL falló antes de confirmar versión $version." >&2
    fi
    echo "Consulta resumen o ejecuta --diagnose. Release no activado." >&2
    exit 70
  fi
  committed="$("${PSQL[@]}" -Atqc \
    "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version=$version)")"
  if [[ "$committed" != "t" ]]; then
    MIGRATION_OUTCOME="migration_sql_failed"
    MIGRATION_FAILED_STAGE="migration_commit_not_recorded"
    echo "$filename terminó sin registrar versión $version; se considera fallida." >&2
    exit 70
  fi
  # Se anota para sellarla al final, no aquí: la columna `checksum` puede no
  # existir todavía si la 082 aún no ha corrido en esta misma pasada.
  applied_now+=("$version:$checksum")
  MIGRATION_APPLIED_VERSIONS+=("$version")
  MIGRATION_OUTCOME="migration_committed"
  MIGRATION_FAILED_STAGE=""
  echo "Migración confirmada: $filename."
  if ((version >= 137)); then
    if ! run_verifications "$version"; then
      MIGRATION_OUTCOME="verification_failed"
      MIGRATION_FAILED_STAGE="verification_failed"
      exit 65
    fi
  fi
  applied_any=true
done

# ---------------------------------------------------------------------------
# Sellado, una vez terminado el recorrido.
#
# Se hace al final por el orden: la 082 —la que crea la columna— corre después
# de la 079, la 080 y la 081. Si cada una se sellara en su turno, las tres
# anteriores se quedarían sin huella hasta el siguiente despliegue.
# ---------------------------------------------------------------------------
if [[ "$checksums_supported" != "t" ]]; then
  checksums_supported="$("${PSQL[@]}" -Atqc \
    "SELECT EXISTS (
       SELECT 1 FROM information_schema.columns
       WHERE table_schema = 'public'
         AND table_name = 'schema_migrations'
         AND column_name = 'checksum'
     )")"
fi

if [[ "$checksums_supported" == "t" ]]; then
  # Las aplicadas en esta pasada: la huella corresponde al texto que corrió.
  for entry in "${applied_now[@]:-}"; do
    [[ -n "$entry" ]] || continue
    MIGRATION_FAILED_STAGE="migration_checksum_recording_failed"
    if ! record_checksum "${entry%%:*}" "${entry##*:}"; then
      MIGRATION_OUTCOME="migration_committed"
      exit 70
    fi
    MIGRATION_FAILED_STAGE=""
  done
  # Se distingue lo que falta por sellar de lo que no se puede sellar nunca.
  #
  # Una base histórica puede registrar versiones que no tienen archivo de
  # upgrade —la 1 nació dentro del instalador SQL antiguo— y ninguna pasada las
  # va a observar. El baseline versionado actual usa una sola fila propia. El
  # mensaje anterior las contaba como pendientes y prometía sellarlas «en el
  # próximo recorrido», cada vez, para siempre. Quien lo leía acababa buscando
  # un fallo donde solo había una promesa imposible.
  versiones_con_archivo="$(
    for archivo in "${MIGRATION_FILES[@]}"; do
      nombre="$(basename "$archivo")"
      [[ "$nombre" =~ ^algocredito_upgrade_([0-9]+) ]] || continue
      printf '%d,' "$((10#${BASH_REMATCH[1]}))"
    done
  )"
  versiones_con_archivo="${versiones_con_archivo%,}"
  [[ -n "$versiones_con_archivo" ]] || versiones_con_archivo="-1"

  pending_seal="$("${PSQL[@]}" -Atqc \
    "SELECT count(*) FROM schema_migrations
      WHERE checksum IS NULL AND version IN ($versiones_con_archivo)")"
  sin_archivo="$("${PSQL[@]}" -Atqc \
    "SELECT count(*) FROM schema_migrations
      WHERE checksum IS NULL
        AND name !~ '^baseline_v[0-9]{3,}$'
        AND version NOT IN ($versiones_con_archivo)")"

  if [[ "$pending_seal" != "0" ]]; then
    echo "Quedan $pending_seal migraciones sin huella (aplicadas antes de la 082)."
    echo "Se sellarán al observarlas en el próximo recorrido."
  fi
  if [[ "$sin_archivo" != "0" ]]; then
    echo "$sin_archivo entrada(s) legacy sin archivo comparable."
  fi
fi

# La secuencia se comprueba siempre, aunque no se haya aplicado nada: un
# agujero puede venir de un despliegue anterior interrumpido.
if ! assert_no_version_gaps; then
  MIGRATION_OUTCOME="verification_failed"
  MIGRATION_FAILED_STAGE="ledger_verification_failed"
  exit 65
fi

if [[ "$applied_any" != "true" ]]; then
  echo "No existen migraciones nuevas; se renovarán y verificarán privilegios runtime."
fi

echo "Aplicando privilegios mínimos al usuario runtime..."
MIGRATION_FAILED_STAGE="privileges_failed"
# El SQL vive en lib/runtime-privileges.sql, compartido con restore.sh: una
# restauración tiene que dejar exactamente las mismas restricciones.
PRIVILEGES_SQL_FILE="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)/lib/runtime-privileges.sql"
[[ -r "$PRIVILEGES_SQL_FILE" ]] || {
  MIGRATION_OUTCOME="privileges_failed"
  echo "Falta $PRIVILEGES_SQL_FILE. Release no activado." >&2
  exit 70
}
if ! app_migration_run_logged "$MIGRATION_DETAIL_LOG" \
  "${PSQL[@]}" -v app_role="$APP_DB_ROLE" -v regulatory_role="$APP_DB_REGULATORY_ROLE" -f "$PRIVILEGES_SQL_FILE"; then
  MIGRATION_OUTCOME="privileges_failed"
  echo "Falló aplicación de privilegios runtime. Release no activado." >&2
  exit 70
fi

# Lo aplicado se verifica DESPUÉS de reponer los privilegios oficiales. Una base
# restaurada con --no-privileges (o un baseline) recupera EXECUTE de PUBLIC hasta
# que lib/runtime-privileges.sql lo retira; verificar antes rechazaba un esquema
# correcto. Reponer primero acorta, no amplía, la exposición. Cada migración
# aplicada en esta pasada ya pasó su verify inmediatamente después de su SQL.
MIGRATION_FAILED_STAGE="verification_failed"
if ! run_verifications "$(ledger_version "$MIGRATION_DATABASE_URL")"; then
  MIGRATION_OUTCOME="verification_failed"
  exit 65
fi
# Privilegios efectivos, no solo los GRANT emitidos: ningún SECURITY DEFINER para
# PUBLIC y el runtime sin vías de decisión de plataforma.
MIGRATION_FAILED_STAGE="effective_privileges_failed"
EFFECTIVE_PRIVILEGES_SQL="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)/lib/effective-privileges-check.sql"
if ! app_migration_run_logged "$MIGRATION_DETAIL_LOG" \
  "${PSQL[@]}" -v app_role="$APP_DB_ROLE" -f "$EFFECTIVE_PRIVILEGES_SQL"; then
  MIGRATION_OUTCOME="privileges_failed"
  echo "Los privilegios efectivos no cumplen el contrato. Release no activado." >&2
  exit 70
fi
MIGRATION_FAILED_STAGE=""

MIGRATION_FAILED_STAGE="runtime_privileges_verification_failed"
if ! app_migration_run_logged "$MIGRATION_DETAIL_LOG" \
  psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 -Atqc \
    "SELECT count(*) FROM internal_platform_tenant_ids_v074('',NULL,NULL,NULL,NULL,1,0)"; then
  MIGRATION_OUTCOME="privileges_failed"
  echo "Privilegios runtime no superaron verificación. Release no activado." >&2
  exit 70
fi
MIGRATION_FAILED_STAGE=""
if [[ "$applied_any" == "true" ]]; then
  MIGRATION_OUTCOME="migration_committed"
  echo "Migraciones y acceso runtime verificados."
else
  MIGRATION_OUTCOME="no_change"
  echo "Sin cambios de esquema; acceso runtime verificado."
fi
