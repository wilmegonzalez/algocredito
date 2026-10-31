#!/usr/bin/env bash
# All data/keys/processes are inside a disposable Linux container; no repo .env mounts.
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
WORK="$(mktemp -d /tmp/ac-evidence-integrated.XXXXXX)"
CONTAINER_NAME="ac-evidence-test-$$-$RANDOM"
trap 'docker rm -f "$CONTAINER_NAME" >/dev/null 2>&1 || true; [[ -n "${KEEP_EVIDENCE_TEST:-}" ]] || rm -rf "$WORK"' EXIT
chmod 755 "$WORK"
for dir in backend database deployment;do
 rsync -a --exclude node_modules --exclude dist --exclude artifacts --exclude '.env*' --exclude '*.log' --exclude '__pycache__' "$ROOT/$dir" "$WORK/"
done
# Reuse the official separate-database provision, migration and grants harness.
python3 - "$ROOT/deployment/tests/admin-database-separation-local.test.sh" "$WORK/harness.sh" <<'PY'
from pathlib import Path
import sys
s=Path(sys.argv[1]).read_text();s=s[:s.index('node --import tsx --test --test-concurrency=1')]
s=s.replace('ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"','ROOT=/work')
s=s.replace('chmod 700 "$WORK"','chmod 755 "$WORK"\nmkdir "$WORK/pg"; chown postgres:postgres "$WORK/pg"\nexport PGUSER=postgres')
s=s.replace('-k $WORK','-k $WORK/pg')
s=s.replace('initdb -D','runuser -u postgres -- initdb -D').replace('pg_ctl -D','runuser -u postgres -- pg_ctl -D').replace('-l "$WORK/pg.log"','-l "$WORK/pg/log"').replace('$(id -un)@127','postgres@127')
s=s.replace('ADMIN_PUBLIC_ORIGIN=http://localhost:4320','ADMIN_PUBLIC_ORIGIN=http://localhost:4392')
s+='\nexport EVIDENCE_SUPER_URL="$SUPER" EVIDENCE_PG_DIR="$WORK/pg"\nnode --import tsx --test test/institution-evidence-channel.test.ts test/postgres-institution-evidence.test.ts\n'
Path(sys.argv[2]).write_text(s)
PY
docker build -t algocredito-evidence-test-tools:local -f "$ROOT/deployment/tests/helpers/institution-evidence.Dockerfile" "$ROOT/deployment/tests/helpers"
PORT_ARGS=();if [[ "${EVIDENCE_BROWSER_TEST:-0}" == 1 ]];then PORT_ARGS=(-p 127.0.0.1:4391:4391);fi
docker run --rm --name "$CONTAINER_NAME" "${PORT_ARGS[@]}" -e EVIDENCE_BROWSER_TEST="${EVIDENCE_BROWSER_TEST:-0}" --cap-drop ALL --cap-add SETUID --cap-add SETGID --cap-add CHOWN --cap-add DAC_OVERRIDE --cap-add FOWNER --cap-add KILL \
 -v "$WORK:/work" -w /work/backend algocredito-evidence-test-tools:local bash -c \
 'npm ci --no-audit --no-fund --loglevel=error >/dev/null && EVIDENCE_CONFIG_DISPOSABLE=1 bash /work/deployment/tests/helpers/institution-evidence-config-guest.sh && bash /work/harness.sh' &
CONTAINER_PID=$!
if [[ "${EVIDENCE_BROWSER_TEST:-0}" == 1 ]];then
 for _ in $(seq 1 1200);do [[ -f "$WORK/e2e.json" ]] && break; kill -0 "$CONTAINER_PID" 2>/dev/null || { wait "$CONTAINER_PID"; exit 1; }; sleep 0.5;done
 [[ -f "$WORK/e2e.json" ]] || { echo 'No se preparó el E2E.' >&2;exit 1; }
 (cd "$ROOT/frontend/admin"; ADMIN_E2E_FIXTURE="$WORK/e2e.json" ADMIN_E2E_API_PORT=4391 ../node_modules/.bin/playwright test --config playwright.institution.config.ts --output "$WORK/playwright")
 touch "$WORK/e2e.done"
fi
wait "$CONTAINER_PID"
