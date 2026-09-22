#!/usr/bin/env bash
set -Eeuo pipefail

TEST_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd -- "$TEST_DIR/../.." && pwd)"
WORK="$(mktemp -d)"
trap 'rm -rf -- "$WORK"' EXIT

fail() { echo "FALLO locale/stderr: $*" >&2; exit 1; }

printf 'C\nC.UTF-8\n' >"$WORK/locales"
APP_LOCALE_AVAILABLE_FILE="$WORK/locales"
export APP_LOCALE_AVAILABLE_FILE
# shellcheck source=../scripts/lib/locale.sh
source "$ROOT/deployment/scripts/lib/locale.sh"

APP_ORIGINAL_LANG=C.UTF-8
APP_ORIGINAL_LC_CTYPE=UTF-8
issues="$(app_locale_environment_issues original)"
grep -Fq 'LC_CTYPE=UTF-8' <<<"$issues" \
  || fail "LC_CTYPE inválido no fue detectado."

cat >"$WORK/default-locale" <<'EOF'
LANG=C.UTF-8
LC_CTYPE=UTF-8
EOF
file_issues="$(app_locale_file_issues "$WORK/default-locale")"
grep -Fq 'LC_CTYPE=UTF-8' <<<"$file_issues" \
  || fail "archivo de locale inválido no fue detectado."

printf 'MemTotal:       8388608 kB\nSwapTotal:             0 kB\n' >"$WORK/meminfo"
preflight_output="$(
  APP_LOCALE_CONFIG_FILE="$WORK/default-locale" \
  APP_PREFLIGHT_SELFTEST=1 APP_MEMINFO_FILE="$WORK/meminfo" \
    "$ROOT/deployment/scripts/preflight.sh" --install 2>&1
)" || fail "preflight de instalación no aceptó locale reparable."
grep -Fq 'será normalizado por Ansible' <<<"$preflight_output" \
  || fail "preflight no informó locale persistente inconsistente."
grep -Fq 'Locale inconsistente recibido' <<<"$preflight_output" \
  || fail "preflight no informó locale heredado inconsistente."

app_locale_activate
[[ "$LANG" == "C.UTF-8" && "$LC_ALL" == "C.UTF-8" ]]
[[ -z "${LC_CTYPE+x}" ]] || fail "LC_CTYPE heredado no fue eliminado."

# shellcheck source=../scripts/lib/command.sh
source "$ROOT/deployment/scripts/lib/command.sh"
app_command_capture "$WORK/ok.out" "$WORK/ok.err" \
  bash -c 'echo resultado; echo "warning legítimo" >&2; exit 0'
[[ "$APP_COMMAND_EXIT_CODE" == "0" ]] || fail "warning convirtió éxito en fallo."
grep -Fq resultado "$WORK/ok.out"
grep -Fq 'warning legítimo' "$WORK/ok.err"

app_command_capture "$WORK/fail.out" "$WORK/fail.err" \
  bash -c 'echo "error real" >&2; exit 23'
[[ "$APP_COMMAND_EXIT_CODE" == "23" ]] || fail "exit code real no fue conservado."
grep -Fq 'error real' "$WORK/fail.err"

# Regresión exacta del incidente: psql exit 0 con warning debe continuar;
# psql no-cero debe bloquear aunque stderr no sea criterio por sí solo.
fakebin="$WORK/fakebin"
mkdir -p "$fakebin"
cat >"$fakebin/psql" <<'EOF'
#!/usr/bin/env bash
echo "perl: warning: Setting locale failed" >&2
if [[ "${FAKE_PSQL_EXIT:-0}" != "0" ]]; then
  echo "error real de conexión" >&2
  exit "$FAKE_PSQL_EXIT"
fi
echo t
EOF
cat >"$fakebin/pg_dump" <<'EOF'
#!/usr/bin/env bash
for argument in "$@"; do
  case "$argument" in --file=*) printf 'dump válido\n' >"${argument#--file=}" ;; esac
done
EOF
cat >"$fakebin/pg_restore" <<'EOF'
#!/usr/bin/env bash
exit 0
EOF
chmod +x "$fakebin"/*

backup_env="$WORK/backup.env"
printf 'DATABASE_URL=postgresql://usuario:secreto@localhost/db\nFILE_STORAGE_ROOT=%s\n' \
  "$WORK/files" >"$backup_env"

PATH="$fakebin:$PATH" APP_ROOT_PREFIX="$WORK/root-ok" APP_SLUG=algocredito \
APP_DISPLAY_NAME=AlgoCredito APP_BACKUP_ENV_FILE="$backup_env" \
APP_BACKUP_ROOT="$WORK/backups-ok" BACKUP_STATUS_PATH="$WORK/status-ok.json" \
  "$ROOT/deployment/scripts/backup.sh" --database \
  >"$WORK/backup-ok.out" 2>"$WORK/backup-ok.err" \
  || fail "backup trató warning de psql como fallo."
grep -Fq 'AVISO: psql terminó correctamente' "$WORK/backup-ok.err"
if grep -Fq 'No se pudo conectar' "$WORK/backup-ok.err"; then
  fail "backup informó conexión fallida con exit 0."
fi

if PATH="$fakebin:$PATH" APP_ROOT_PREFIX="$WORK/root-fail" APP_SLUG=algocredito \
   APP_DISPLAY_NAME=AlgoCredito APP_BACKUP_ENV_FILE="$backup_env" \
   APP_BACKUP_ROOT="$WORK/backups-fail" BACKUP_STATUS_PATH="$WORK/status-fail.json" \
   FAKE_PSQL_EXIT=17 "$ROOT/deployment/scripts/backup.sh" --database \
   >"$WORK/backup-fail.out" 2>"$WORK/backup-fail.err"; then
  fail "backup ignoró exit code 17 de psql."
fi
grep -Fq 'No se pudo conectar' "$WORK/backup-fail.err"
grep -Fq 'error real de conexión' "$WORK/backup-fail.err"

grep -Fq 'ESTADO_CONEXION="$APP_COMMAND_EXIT_CODE"' \
  "$ROOT/deployment/scripts/backup.sh" \
  || fail "backup no conserva exit code de psql."
grep -Fq 'if (( ESTADO_CONEXION != 0 )); then' \
  "$ROOT/deployment/scripts/backup.sh" \
  || fail "backup no decide fallo por exit code."

# Auditoría del antipatrón en todos los scripts: stderr no puede ser condición
# suficiente para llamar fail. Se permiten bloques que lo registran como aviso.
python3 - "$ROOT/deployment/scripts" <<'PY'
from pathlib import Path
import re
import sys

bad = []
for path in Path(sys.argv[1]).rglob("*.sh"):
    lines = path.read_text(encoding="utf-8").splitlines()
    for index, line in enumerate(lines):
        if re.search(r"\[\[\s+-s\s+.*(?:ERR|ERROR|STDERR)", line):
            end = next(
                (position for position in range(index + 1, len(lines))
                 if re.match(r"\s*fi\s*$", lines[position])),
                min(index + 8, len(lines) - 1),
            )
            block = "\n".join(lines[index:end + 1])
            if re.search(r"\bfail\s+", block):
                bad.append(f"{path}:{index + 1}")
if bad:
    raise SystemExit("stderr usado como fallo sin exit code: " + ", ".join(bad))
PY

grep -Fq 'locales' "$ROOT/deployment/ansible/roles/common/tasks/main.yml"
grep -Fq 'LANG=C.UTF-8' "$ROOT/deployment/ansible/roles/common/tasks/main.yml"
grep -Fq 'LC_ALL: C.UTF-8' "$ROOT/deployment/ansible/site.yml"
grep -Fq 'app_locale_environment_issues original' "$ROOT/deployment/scripts/preflight.sh"
grep -Fq 'app_locale_file_issues /etc/default/locale' \
  "$ROOT/deployment/scripts/verify-installation.sh"

echo "OK: locale consistente y éxito determinado por exit code."
