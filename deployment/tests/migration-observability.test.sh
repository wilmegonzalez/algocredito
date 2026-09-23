#!/usr/bin/env bash
set -Eeuo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
MIGRATE="$ROOT/deployment/scripts/migrate.sh"
ROLE="$ROOT/deployment/ansible/roles/algocredito/tasks/main.yml"
# shellcheck source=../scripts/lib/migration-observability.sh
source "$ROOT/deployment/scripts/lib/migration-observability.sh"

fail() { printf 'FALLO observabilidad migraciones: %s\n' "$*" >&2; exit 1; }
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

SECRET='clave-super-secreta-987654'
URL="postgresql://migrator:$SECRET@127.0.0.1:5432/algocredito"
export DATABASE_URL="$URL" MIGRATION_DATABASE_URL="$URL" PASSWORD="$SECRET"
export MIGRATION_RUN_ID=test-run MIGRATION_STARTED_AT=2026-08-30T10:00:00Z
export MIGRATION_OUTCOME=verification_failed MIGRATION_BEFORE_VERSION=55
export MIGRATION_AFTER_VERSION=57 MIGRATION_ATTEMPTED=algocredito_upgrade_057_test.sql
export MIGRATION_FAILED_STAGE=verification_failed
export MIGRATION_DIAGNOSTIC_COMMAND='sudo /usr/local/lib/algocredito/migrate.sh --diagnose /opt/algocredito/current/database'

LOG="$WORK/logs/detail.log"
SUMMARY="$WORK/logs/latest.json"
app_migration_init_log "$LOG"
app_migration_run_logged "$LOG" bash -c \
  'printf "%s\n" "$DATABASE_URL" "PASSWORD=$PASSWORD" "pwd=$PASSWORD"; exit 7' \
  && fail "comando fallido fue reportado como exitoso"
app_migration_write_summary "$SUMMARY" "$LOG" '56,57' >"$WORK/stdout" 2>"$WORK/stderr"
cat "$WORK/stdout" "$WORK/stderr" >"$WORK/journal-simulado"

for file in "$LOG" "$SUMMARY" "$WORK/stdout" "$WORK/stderr" "$WORK/journal-simulado"; do
  grep -Fq "$SECRET" "$file" && fail "credencial expuesta en $file"
  grep -Fq 'migrator:' "$file" && fail "usuario/clave de URL expuesto en $file"
done

python3 - "$SUMMARY" <<'PY'
import json, os, stat, sys
path=sys.argv[1]
value=json.load(open(path, encoding='utf-8'))
required={
  'beforeVersion':55,
  'afterVersion':57,
  'attemptedMigration':'algocredito_upgrade_057_test.sql',
  'appliedVersions':[56,57],
  'failedStage':'verification_failed',
  'releaseActivated':False,
}
for key, expected in required.items():
    assert value.get(key) == expected, (key, value.get(key), expected)
assert stat.S_IMODE(os.stat(path).st_mode) == 0o600
assert stat.S_IMODE(os.stat(value['detailLog']).st_mode) == 0o600
PY

# failedStage solo nombra una etapa cuando algo falló. Una ejecución correcta
# publicaba "migration_not_started" junto a outcome "migration_committed".
summary_stage() {
  local outcome="$1" stage_mode="$2" path="$WORK/logs/stage-$1-$2.json"
  (
    export MIGRATION_OUTCOME="$outcome"
    case "$stage_mode" in
      unset) unset MIGRATION_FAILED_STAGE ;;
      empty) export MIGRATION_FAILED_STAGE="" ;;
      *)     export MIGRATION_FAILED_STAGE="$stage_mode" ;;
    esac
    app_migration_write_summary "$path" "$LOG" '' >/dev/null
  )
  python3 - "$path" <<'PY'
import json, sys
value = json.load(open(sys.argv[1], encoding='utf-8'))
print('null' if value['failedStage'] is None else value['failedStage'])
PY
}
while read -r outcome stage_mode expected; do
  actual="$(summary_stage "$outcome" "$stage_mode")"
  [[ "$actual" == "$expected" ]] \
    || fail "outcome=$outcome etapa=$stage_mode: failedStage '$actual', se esperaba '$expected'."
done <<'CASOS'
migration_committed empty null
no_change empty null
no_change migration_not_started null
migration_pending empty null
diagnostic_complete empty null
verification_succeeded verification_failed null
migration_committed baseline_validation_failed baseline_validation_failed
migration_committed migration_checksum_recording_failed migration_checksum_recording_failed
verification_failed verification_failed verification_failed
migration_not_started database_connection_failed database_connection_failed
migration_not_started unset migration_not_started
CASOS

for stage in migration_not_started migration_policy_rejected migration_sql_failed \
  migration_committed verification_failed privileges_failed; do
  grep -q "$stage" "$MIGRATE" || fail "migrate.sh no distingue $stage"
done
grep -q 'Modo --verify-only: verifica únicamente versiones ya aplicadas' "$MIGRATE" \
  || fail "--verify-only no explica alcance"
grep -q -- '--diagnose' "$MIGRATE" || fail "falta diagnóstico read-only"
grep -q 'committed_after_error' "$MIGRATE" \
  || fail "un SQL fallido después de COMMIT no se reconoce como aplicado"
grep -q 'Release no activado' "$ROLE" || fail "Ansible no informa activación"
grep -q 'Versión antes:' "$ROLE" || fail "Ansible no informa versión anterior"
grep -q 'Versión después:' "$ROLE" || fail "Ansible no informa versión posterior"
grep -q 'Migración intentada:' "$ROLE" || fail "Ansible no informa migración fallida"
grep -q 'Etapa fallida:' "$ROLE" || fail "Ansible no informa etapa"
grep -q 'base sigue.*como estaba\|base sigue como estaba' "$ROLE" \
  && fail "Ansible todavía afirma estado DB no demostrado"

MIGRATION_TASK="$(awk '/- name: Aplicar instalación o migraciones pendientes/,/- name: Activar release/' "$ROLE")"
grep -q 'no_log: true' <<< "$MIGRATION_TASK" \
  && fail "task de migraciones conserva blanket no_log"

printf 'OK: resumen JSON, modos 0600, etapas, Ansible y sanitización sin credenciales.\n'
