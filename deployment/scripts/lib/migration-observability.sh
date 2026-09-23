# Observabilidad segura para migrate.sh. No imprime ni persiste comandos,
# variables de entorno o URLs de conexión.

app_migration_sanitize() {
  sed -E \
    -e 's#(postgres|postgresql)://[^/@[:space:]]+(:[^/@[:space:]]+)?@#\1://[REDACTED]@#g' \
    -e 's#(DATABASE_URL|MIGRATION_DATABASE_URL|PASSWORD|PASSWD|SECRET|TOKEN)=([^[:space:]]+)#\1=[REDACTED]#gI' \
    -e 's#(password|passwd|pwd)[[:space:]]*[:=][[:space:]]*[^[:space:]]+#\1=[REDACTED]#gI'
}

app_migration_init_log() {
  local log_path="$1"
  install -d -m 0700 "$(dirname "$log_path")"
  [[ $EUID -ne 0 ]] || chown 0:0 "$(dirname "$log_path")"
  : > "$log_path"
  chmod 0600 "$log_path"
  printf '[%s] migration run %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
    "${MIGRATION_RUN_ID:-unknown}" >> "$log_path"
}

app_migration_run_logged() {
  local log_path="$1" temporary status
  shift
  temporary="$(mktemp "$(dirname "$log_path")/.migration-output.XXXXXX")"
  chmod 0600 "$temporary"
  if "$@" >"$temporary" 2>&1; then
    status=0
  else
    status=$?
  fi
  app_migration_sanitize < "$temporary" >> "$log_path"
  rm -f "$temporary"
  return "$status"
}

app_migration_write_summary() {
  local summary_path="$1" log_path="$2" applied_csv="$3"
  local temporary
  install -d -m 0700 "$(dirname "$summary_path")"
  [[ $EUID -ne 0 ]] || chown 0:0 "$(dirname "$summary_path")"
  temporary="$(mktemp "$(dirname "$summary_path")/.migration-summary.XXXXXX")"
  chmod 0600 "$temporary"
  MIGRATION_SUMMARY_RUN_ID="${MIGRATION_RUN_ID:-}" \
  MIGRATION_SUMMARY_STARTED_AT="${MIGRATION_STARTED_AT:-}" \
  MIGRATION_SUMMARY_OUTCOME="${MIGRATION_OUTCOME:-migration_not_started}" \
  MIGRATION_SUMMARY_BEFORE="${MIGRATION_BEFORE_VERSION:-}" \
  MIGRATION_SUMMARY_AFTER="${MIGRATION_AFTER_VERSION:-}" \
  MIGRATION_SUMMARY_ATTEMPTED="${MIGRATION_ATTEMPTED:-}" \
  MIGRATION_SUMMARY_APPLIED="$applied_csv" \
  MIGRATION_SUMMARY_FAILED_STAGE="${MIGRATION_FAILED_STAGE-migration_not_started}" \
  MIGRATION_SUMMARY_LOG="$log_path" \
  MIGRATION_SUMMARY_DIAGNOSE="${MIGRATION_DIAGNOSTIC_COMMAND:-}" \
    python3 - "$temporary" <<'PY'
import json
import os
import sys
from datetime import datetime, timezone

def number(name):
    value = os.environ.get(name, "")
    return int(value) if value.isdigit() else None

applied = [int(value) for value in os.environ.get("MIGRATION_SUMMARY_APPLIED", "").split(",") if value.isdigit()]
# failedStage nombra una etapa solo si algo falló. Vacío, o un resultado que
# en sí es un éxito, se publica como null; antes una ejecución correcta salía
# con failedStage "migration_not_started".
SUCCESS_OUTCOMES = {"no_change", "migration_pending", "diagnostic_complete", "verification_succeeded"}
outcome = os.environ.get("MIGRATION_SUMMARY_OUTCOME") or "migration_not_started"
failed_stage = os.environ.get("MIGRATION_SUMMARY_FAILED_STAGE") or None
if outcome in SUCCESS_OUTCOMES:
    failed_stage = None
payload = {
    "runId": os.environ.get("MIGRATION_SUMMARY_RUN_ID") or None,
    "startedAt": os.environ.get("MIGRATION_SUMMARY_STARTED_AT") or None,
    "finishedAt": datetime.now(timezone.utc).isoformat(),
    "outcome": outcome,
    "beforeVersion": number("MIGRATION_SUMMARY_BEFORE"),
    "afterVersion": number("MIGRATION_SUMMARY_AFTER"),
    "attemptedMigration": os.environ.get("MIGRATION_SUMMARY_ATTEMPTED") or None,
    "appliedVersions": applied,
    "failedStage": failed_stage,
    "releaseActivated": False,
    "detailLog": os.environ.get("MIGRATION_SUMMARY_LOG") or None,
    "diagnosticCommand": os.environ.get("MIGRATION_SUMMARY_DIAGNOSE") or None,
}
with open(sys.argv[1], "w", encoding="utf-8") as stream:
    json.dump(payload, stream, ensure_ascii=False, separators=(",", ":"))
    stream.write("\n")
PY
  mv "$temporary" "$summary_path"
  [[ $EUID -ne 0 ]] || chown 0:0 "$summary_path"
  chmod 0600 "$summary_path"
  printf 'MIGRATION_SUMMARY_JSON='
  cat "$summary_path"
}
