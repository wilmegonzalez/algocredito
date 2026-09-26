#!/usr/bin/env bash
set -Eeuo pipefail

# ---------------------------------------------------------------------------
# Vuelta atrás de un componente, independiente del otro.
#
#   sudo rollback.sh backend  [--target RELEASE]
#   sudo rollback.sh frontend [--target RELEASE]
#
# Sin --target vuelve a `previous` del componente. Usa exactamente la misma
# activación que deploy.sh: backend mueve backend/current, reinicia y exige
# health check (si el destino no arranca, recupera el que estaba); frontend
# valida Nginx, mueve frontend/current, recarga y comprueba que se sirve.
#
# La base no tiene rollback: deshacer migraciones automáticamente puede
# destruir datos escritos después de aplicarlas. `rollback.sh database` lo
# explica y no hace nada.
# ---------------------------------------------------------------------------
SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib/identity.sh
source "$SCRIPT_DIR/lib/identity.sh"
# shellcheck source=lib/release.sh
source "$SCRIPT_DIR/lib/release.sh"
# shellcheck source=lib/artifact.sh
source "$SCRIPT_DIR/lib/artifact.sh"
# shellcheck source=lib/layout.sh
source "$SCRIPT_DIR/lib/layout.sh"
# shellcheck source=lib/compatibility.sh
source "$SCRIPT_DIR/lib/compatibility.sh"
for module in platform/nginx.sh platform/postgresql.sh components/frontend.sh components/backend.sh; do
  # shellcheck source=/dev/null
  source "$SCRIPT_DIR/$module"
done
umask 077

APP_ROOT="$APP_LAYOUT_ROOT"
STATE_ROOT="${STATE_ROOT:-$APP_STATE_DIR}"
APP_ENV="${APP_ENV:-$APP_ENV_FILE}"
DEPLOY_HISTORY="${DEPLOY_HISTORY:-$APP_LOG_DIR/deployments.jsonl}"
DEPLOY_LOCK="${DEPLOY_LOCK:-/run/lock/$APP_SLUG-deploy.lock}"
COMPONENT=""
TARGET_ARGUMENT=""
ALLOW_NEWER_SCHEMA=false
ORIGINAL_RELEASE=""
TARGET_RELEASE=""
ROLLBACK_RESULT="FAILED"
BACKEND_ACTIVATED=false
FRONTEND_ACTIVATED=false
STARTED_AT="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
OPERATOR="${SUDO_USER:-root}"

usage() {
  cat <<'EOF'
Uso:
  sudo rollback.sh backend  [--target RELEASE]
  sudo rollback.sh frontend [--target RELEASE]
  sudo rollback.sh backend  [--target RELEASE] --allow-newer-schema

Sin --target vuelve al release anterior (previous) de ese componente.
El otro componente no cambia. Nunca revierte PostgreSQL.

Un backend se comprueba contra el esquema aplicado: si necesita migraciones
que la base no tiene, no se activa. Si la base está por delante de lo que el
backend declara, tampoco, salvo con --allow-newer-schema (las migraciones se
escriben compatibles hacia atrás, pero es una decisión explícita).
EOF
}

fail() {
  echo "ERROR: $*" >&2
  exit 1
}

record_rollback() {
  [[ -e "$(dirname "$DEPLOY_HISTORY")" ]] || return 0
  touch "$DEPLOY_HISTORY" 2>/dev/null || return 0
  chmod 0640 "$DEPLOY_HISTORY" 2>/dev/null || true
  chown "root:$APP_USER" "$DEPLOY_HISTORY" 2>/dev/null || true
  STARTED_AT_VALUE="$STARTED_AT" \
  FINISHED_AT_VALUE="$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
  OPERATOR_VALUE="$OPERATOR" \
  RESULT_VALUE="$ROLLBACK_RESULT" \
  COMPONENT_VALUE="$COMPONENT" \
  TARGET_VALUE="${TARGET_RELEASE##*/}" \
  RESTORED_FROM_VALUE="${ORIGINAL_RELEASE##*/}" \
    python3 - "$DEPLOY_HISTORY" <<'PY' || true
import json
import os
import sys

entry = {
    "operation": "ROLLBACK",
    "component": os.environ["COMPONENT_VALUE"] or None,
    "startedAt": os.environ["STARTED_AT_VALUE"],
    "finishedAt": os.environ["FINISHED_AT_VALUE"],
    "operator": os.environ["OPERATOR_VALUE"],
    "result": os.environ["RESULT_VALUE"],
    "release": os.environ["TARGET_VALUE"] or None,
    "previousRelease": os.environ["RESTORED_FROM_VALUE"] or None,
}
with open(sys.argv[1], "a", encoding="utf-8") as stream:
    stream.write(json.dumps(entry, ensure_ascii=False, separators=(",", ":")) + "\n")
PY
}
trap 'record_rollback' EXIT

while (($#)); do
  case "$1" in
    backend|frontend)
      [[ -z "$COMPONENT" ]] || fail "Indica un solo componente."
      COMPONENT="$1"; shift ;;
    database)
      ROLLBACK_RESULT=NO_CHANGE
      echo "La base de datos no tiene rollback, y a propósito: deshacer migraciones" >&2
      echo "automáticamente puede destruir datos escritos después de aplicarlas." >&2
      echo "Corrige hacia adelante, o restaura un respaldo con restore.sh sabiendo" >&2
      echo "que pierde lo escrito desde que se hizo." >&2
      exit 64 ;;
    --target)
      [[ $# -ge 2 ]] || fail "Falta valor para --target."
      TARGET_ARGUMENT="$2"; shift 2 ;;
    --allow-newer-schema) ALLOW_NEWER_SCHEMA=true; shift ;;
    -h|--help) usage; ROLLBACK_RESULT=NO_CHANGE; exit 0 ;;
    *) usage >&2; fail "Opción desconocida: $1" ;;
  esac
done
[[ -n "$COMPONENT" ]] || { usage >&2; fail "Indica qué componente vuelve atrás: backend o frontend."; }

[[ $EUID -eq 0 || "${APP_DEPLOY_SELFTEST:-}" == "1" ]] || fail "rollback.sh debe ejecutarse como root."

if [[ "${APP_DEPLOY_LOCK_HELD:-0}" != "1" ]]; then
  install -d -o root -g root -m 0755 "$(dirname "$DEPLOY_LOCK")"
  exec 9>"$DEPLOY_LOCK"
  flock -n 9 || fail "Existe otro despliegue o rollback en ejecución."
fi

case "$(app_layout_state)" in
  component) ;;
  legacy) app_layout_adopt_legacy ;;
  *) fail "No existe instalación estable." ;;
esac

ORIGINAL_RELEASE="$(app_layout_current "$COMPONENT")"
if [[ -n "$TARGET_ARGUMENT" ]]; then
  [[ "$TARGET_ARGUMENT" =~ ^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$ ]] || fail "Release inválido: $TARGET_ARGUMENT"
  TARGET_RELEASE="$(app_layout_releases "$COMPONENT")/$TARGET_ARGUMENT"
else
  TARGET_RELEASE="$(app_layout_previous "$COMPONENT")"
  [[ -n "$TARGET_RELEASE" ]] || fail "No existe un $COMPONENT anterior disponible."
fi
app_layout_release_ready "$COMPONENT" "$TARGET_RELEASE" \
  || fail "El $COMPONENT ${TARGET_RELEASE##*/} no existe o no está completo."
if [[ "$TARGET_RELEASE" == "$ORIGINAL_RELEASE" ]]; then
  ROLLBACK_RESULT=NO_CHANGE
  echo "El $COMPONENT ${TARGET_RELEASE##*/} ya está activo."
  exit 0
fi

[[ -r "$APP_ENV" ]] || fail "No se puede leer $APP_ENV."
set -a
# shellcheck disable=SC1090
source "$APP_ENV"
set +a
: "${PORT:=3000}"

case "$COMPONENT" in
  backend)
    # Misma regla que deploy.sh: rango del manifest contra schema_migrations.
    IFS='|' read -r target_minimum target_maximum <<< "$(app_schema_range_of "$TARGET_RELEASE/.release.json")"
    applied_schema="$(platform_postgresql_schema_version)"
    verdict="$(app_schema_verdict "$target_minimum" "$target_maximum" "$applied_schema")"
    case "$verdict" in
      COMPATIBLE) echo "Esquema $(app_schema_explain "$verdict" "$target_minimum" "$target_maximum" "$applied_schema")." ;;
      BACKEND_TOO_OLD)
        if [[ "$ALLOW_NEWER_SCHEMA" == "true" ]]; then
          echo "AVISO: $(app_schema_explain "$verdict" "$target_minimum" "$target_maximum" "$applied_schema")."
          echo "  Se continúa por --allow-newer-schema: PostgreSQL no se revierte."
        else
          fail "No se vuelve a ${TARGET_RELEASE##*/}: $(app_schema_explain "$verdict" "$target_minimum" "$target_maximum" "$applied_schema").
  Las migraciones se escriben compatibles hacia atrás; si lo has comprobado,
  repite con --allow-newer-schema."
        fi ;;
      *) fail "No se vuelve a ${TARGET_RELEASE##*/}: $(app_schema_explain "$verdict" "$target_minimum" "$target_maximum" "$applied_schema")." ;;
    esac
    backend_activate "$TARGET_RELEASE"
    ;;
  frontend)
    frontend_activate "$TARGET_RELEASE"
    ;;
esac

ROLLBACK_RESULT=SUCCESS
echo "Rollback de $COMPONENT activo: ${TARGET_RELEASE##*/} (antes ${ORIGINAL_RELEASE##*/})."
[[ "$COMPONENT" == frontend ]] || echo "Importante: PostgreSQL no fue revertido."
