#!/usr/bin/env bash
set -Eeuo pipefail

# La identidad de la instancia —nombre, rutas, usuario, base de datos— se
# resuelve en un solo sitio. Sin ella, cambiar el nombre de la aplicación
# obligaba a editar este archivo y una docena más.
# shellcheck source=lib/identity.sh
source "$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)/lib/identity.sh"
umask 077

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
APP_ROOT="${APP_ROOT:-$APP_OPT_DIR}"
RELEASE_ROOT="$APP_ROOT/releases"
CURRENT_LINK="$APP_ROOT/current"
PREVIOUS_LINK="$APP_ROOT/previous"
APP_ENV="${APP_ENV:-$APP_ENV_FILE}"
DEPLOY_HISTORY="${DEPLOY_HISTORY:-$APP_LOG_DIR/deployments.jsonl}"
DEPLOY_LOCK="${DEPLOY_LOCK:-/run/lock/$APP_SLUG-deploy.lock}"
TARGET_ARGUMENT=""
RESTORE_TARGET=""
ORIGINAL_RELEASE=""
TARGET_RELEASE=""
SWITCHED=false
ROLLBACK_RESULT="FAILED"
STARTED_AT="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
OPERATOR="${SUDO_USER:-root}"

usage() {
  cat <<'EOF'
Uso:
  sudo rollback.sh
  sudo rollback.sh --target VERSION_O_RUTA

Sin --target restaura el symlink previous. Nunca revierte PostgreSQL.
EOF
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
  TARGET_VALUE="${TARGET_RELEASE##*/}" \
  RESTORED_FROM_VALUE="${ORIGINAL_RELEASE##*/}" \
    python3 - "$DEPLOY_HISTORY" <<'PY' || true
import json
import os
import sys

entry = {
    "operation": "ROLLBACK",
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

cleanup() {
  local status=$?
  trap - EXIT INT TERM
  if [[ "$status" -ne 0 && "$SWITCHED" == "true" && -n "$RESTORE_TARGET" && -d "$RESTORE_TARGET" ]]; then
    temporary_link="$APP_ROOT/.current.rollback-recovery.$$"
    rm -f -- "$temporary_link"
    ln -s "$RESTORE_TARGET" "$temporary_link"
    mv -Tf "$temporary_link" "$CURRENT_LINK"
    systemctl restart ${APP_SLUG}-api || true
    nginx -t >/dev/null 2>&1 && systemctl reload nginx || true
  fi
  record_rollback
  exit "$status"
}
trap cleanup EXIT INT TERM

while (($#)); do
  case "$1" in
    --target)
      [[ $# -ge 2 ]] || { echo "Falta valor para --target." >&2; exit 64; }
      TARGET_ARGUMENT="$2"
      shift 2
      ;;
    -h|--help)
      usage
      ROLLBACK_RESULT=NO_CHANGE
      exit 0
      ;;
    *)
      usage >&2
      echo "Opción desconocida: $1" >&2
      exit 64
      ;;
  esac
done

[[ $EUID -eq 0 ]] || {
  echo "rollback.sh debe ejecutarse como root." >&2
  exit 77
}

if [[ "${APP_DEPLOY_LOCK_HELD:-${APP_DEPLOY_LOCK_HELD:-0}}" != "1" ]]; then
  install -d -o root -g root -m 0755 "$(dirname "$DEPLOY_LOCK")"
  exec 9>"$DEPLOY_LOCK"
  flock -n 9 || {
    echo "Existe otro despliegue o rollback en ejecución." >&2
    exit 75
  }
fi

[[ -L "$CURRENT_LINK" ]] || {
  echo "No existe release actual." >&2
  exit 66
}
RESTORE_TARGET="$(readlink -f "$CURRENT_LINK")"
ORIGINAL_RELEASE="$RESTORE_TARGET"
case "$RESTORE_TARGET" in
  "$RELEASE_ROOT"/*) ;;
  *) echo "Symlink current fuera de releases." >&2; exit 65 ;;
esac

if [[ -n "$TARGET_ARGUMENT" ]]; then
  if [[ "$TARGET_ARGUMENT" == /* ]]; then
    TARGET_RELEASE="$(readlink -f "$TARGET_ARGUMENT")"
  else
    TARGET_RELEASE="$(readlink -f "$RELEASE_ROOT/$TARGET_ARGUMENT")"
  fi
else
  [[ -L "$PREVIOUS_LINK" ]] || {
    echo "No existe un release anterior disponible." >&2
    exit 66
  }
  TARGET_RELEASE="$(readlink -f "$PREVIOUS_LINK")"
fi

case "$TARGET_RELEASE" in
  "$RELEASE_ROOT"/*) ;;
  *) echo "Release objetivo fuera de releases." >&2; exit 65 ;;
esac
[[ -f "$TARGET_RELEASE/.ready" ]] || {
  echo "El release objetivo no está completo." >&2
  exit 65
}
if [[ "$TARGET_RELEASE" == "$RESTORE_TARGET" ]]; then
  ROLLBACK_RESULT=NO_CHANGE
  RESTORE_TARGET=""
  echo "El release solicitado ya está activo."
  exit 0
fi

[[ -r "$APP_ENV" ]] || {
  echo "No se puede leer $APP_ENV." >&2
  exit 66
}
set -a
# shellcheck disable=SC1090
source "$APP_ENV"
set +a
: "${PORT:=3000}"

nginx -t >/dev/null 2>&1 || {
  echo "Nginx inválido; rollback cancelado." >&2
  exit 1
}

temporary_current="$APP_ROOT/.current.rollback.$$"
rm -f -- "$temporary_current"
ln -s "$TARGET_RELEASE" "$temporary_current"
mv -Tf "$temporary_current" "$CURRENT_LINK"
SWITCHED=true

systemctl restart ${APP_SLUG}-api
for _attempt in {1..18}; do
  if systemctl is-active --quiet ${APP_SLUG}-api \
    && curl --silent --show-error --fail \
      "http://127.0.0.1:$PORT/api/health" >/dev/null; then
    break
  fi
  sleep 5
done
systemctl is-active --quiet ${APP_SLUG}-api || {
  echo "El release objetivo no inició." >&2
  exit 1
}
curl --silent --show-error --fail \
  "http://127.0.0.1:$PORT/api/health" >/dev/null \
  || {
    echo "El release objetivo no superó el health check." >&2
    exit 1
  }

nginx -t >/dev/null 2>&1
systemctl reload nginx
"$SCRIPT_DIR/verify.sh"

temporary_previous="$APP_ROOT/.previous.rollback.$$"
rm -f -- "$temporary_previous"
ln -s "$RESTORE_TARGET" "$temporary_previous"
mv -Tf "$temporary_previous" "$PREVIOUS_LINK"

ROLLBACK_RESULT=SUCCESS
RESTORE_TARGET=""
SWITCHED=false
echo "Rollback activo: ${TARGET_RELEASE##*/}"
echo "Importante: PostgreSQL no fue revertido."
