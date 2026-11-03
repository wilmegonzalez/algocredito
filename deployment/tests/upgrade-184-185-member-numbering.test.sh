#!/usr/bin/env bash
# Entire cluster, history and documents are synthetic/disposable. No private env.
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
source "$ROOT/deployment/scripts/lib/migration-policy.sh"
WORK="$(mktemp -d /tmp/ac-members185.XXXXXX)";chmod 700 "$WORK"
PORT="$((60000+RANDOM%500))"
trap 'pg_ctl -D "$WORK/pg" stop -m immediate >/dev/null 2>&1 || true;rm -rf "$WORK"' EXIT
export PGGSSENCMODE=disable PGCONNECT_TIMEOUT=5
initdb -D "$WORK/pg" --auth=trust --no-locale -E UTF8 >/dev/null
pg_ctl -D "$WORK/pg" -o "-F -p $PORT -h 127.0.0.1 -k $WORK" -l "$WORK/pg.log" -w start >/dev/null
createdb -h127.0.0.1 -p "$PORT" member185_upgrade_test
export DATABASE_URL="postgresql://$(id -un)@127.0.0.1:$PORT/member185_upgrade_test"
app_baseline_artifact_verified "$ROOT/database" algocredito_baseline_v184.backup
pg_restore --exit-on-error --no-owner --no-privileges -d "$DATABASE_URL" "$ROOT/database/algocredito_baseline_v184.backup"
export DOTENV_CONFIG_PATH=/dev/null NODE_ENV=test APP_TEST_DISPOSABLE_DATABASE=1 MEMBER185_SNAPSHOT="$WORK/history.json"
cd "$ROOT/backend"
node --import tsx test/fixtures/member-numbering-upgrade.ts seed
bash "$ROOT/database/migrate-local.sh" > "$WORK/migrate.log"
node --import tsx test/fixtures/member-numbering-upgrade.ts upgrade
# Reexecute literal SQL, not only a migrator that skips a recorded version.
psql "$DATABASE_URL" -Xq -v ON_ERROR_STOP=1 -f "$ROOT/database/algocredito_upgrade_185_member_numbering.sql"
psql "$DATABASE_URL" -Xq -v ON_ERROR_STOP=1 -f "$ROOT/database/algocredito_verify_185_member_numbering.sql"
node --import tsx test/fixtures/member-numbering-upgrade.ts replay
pg_dump -Fc --no-owner --no-privileges "$DATABASE_URL" > "$WORK/post-upgrade.backup"
createdb -h127.0.0.1 -p "$PORT" member185_restore_test
export DATABASE_URL="postgresql://$(id -un)@127.0.0.1:$PORT/member185_restore_test"
pg_restore --exit-on-error --no-owner --no-privileges -d "$DATABASE_URL" "$WORK/post-upgrade.backup"
node --import tsx test/fixtures/member-numbering-upgrade.ts restore
psql "$DATABASE_URL" -Xq -v ON_ERROR_STOP=1 -f "$ROOT/database/algocredito_verify_185_member_numbering.sql"
echo 'PASS: original184 → official185, literal replay, dump/restore, legacy duplicates/missing references preserved.'
