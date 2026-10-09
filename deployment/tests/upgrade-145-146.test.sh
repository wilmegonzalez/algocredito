#!/usr/bin/env bash
# Nonfinancial authentication upgrade in a disposable PostgreSQL cluster only.
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
# shellcheck source=../scripts/lib/migration-policy.sh
source "$ROOT/deployment/scripts/lib/migration-policy.sh"
for tool in initdb pg_ctl createdb pg_restore psql pg_dump sha256sum; do
  command -v "$tool" >/dev/null || { echo "BLOQUEADO: falta $tool"; exit 1; }
done
WORK="$(mktemp -d /tmp/algocredito-passkeys146.XXXXXX)"
PORT="$((56000 + RANDOM % 1000))"
cleanup() { pg_ctl -D "$WORK/pg" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"; }
trap cleanup EXIT
mkdir -p "$WORK/socket"
initdb -D "$WORK/pg" --auth=trust --no-locale >/dev/null
pg_ctl -D "$WORK/pg" -o "-F -p $PORT -h 127.0.0.1 -k $WORK/socket" -l "$WORK/pg.log" -w start >/dev/null
createdb -h "$WORK/socket" -p "$PORT" algocredito_test
URL="postgresql://$(id -un)@localhost:$PORT/algocredito_test?host=$WORK/socket"
app_baseline_artifact_verified "$ROOT/database" algocredito_baseline_v145.backup
pg_restore --exit-on-error --no-owner --no-privileges --dbname="$URL" "$ROOT/database/algocredito_baseline_v145.backup"
# Every pre-existing schema object except auth_sessions must stay byte-equivalent.
# pg_dump's random \restrict token is metadata, not schema.
snapshot() {
  pg_dump "$URL" --schema-only --no-owner --no-privileges --exclude-table=auth_sessions \
    --exclude-table=user_passkeys --exclude-table=webauthn_challenges \
    | sed '/^\\restrict /d; /^\\unrestrict /d' > "$1"
}
snapshot "$WORK/before.sql"
psql "$URL" -Xq -v ON_ERROR_STOP=1 -f "$ROOT/database/algocredito_preflight_146_passkeys.sql"
for attempt in 1 2; do
  psql "$URL" -Xq -v ON_ERROR_STOP=1 -f "$ROOT/database/algocredito_upgrade_146_passkeys.sql"
  psql "$URL" -Xq -v ON_ERROR_STOP=1 -f "$ROOT/database/algocredito_verify_146_passkeys.sql"
done
snapshot "$WORK/after.sql"
cmp "$WORK/before.sql" "$WORK/after.sql"
psql "$URL" -Xq -v ON_ERROR_STOP=1 -c 'CREATE ROLE passkeys_runtime LOGIN NOSUPERUSER NOBYPASSRLS'
psql "$URL" -Xq -v ON_ERROR_STOP=1 -v app_role=passkeys_runtime -f "$ROOT/deployment/scripts/lib/runtime-privileges.sql" >/dev/null
psql "$URL" -Xq -v ON_ERROR_STOP=1 <<'SQL'
SET ROLE passkeys_runtime;
DO $$ BEGIN
 IF NOT has_table_privilege(current_user,'user_passkeys','SELECT,INSERT,UPDATE,DELETE')
 OR NOT has_table_privilege(current_user,'webauthn_challenges','SELECT,INSERT,UPDATE,DELETE') THEN
  RAISE EXCEPTION 'Passkey runtime privileges missing';
 END IF;
 IF (SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname=current_user) THEN
  RAISE EXCEPTION 'Runtime role cannot bypass RLS';
 END IF;
END $$;
SQL
echo 'PASS: upgrade 145 → 146, repeatability, runtime grants and unchanged existing financial schema'
