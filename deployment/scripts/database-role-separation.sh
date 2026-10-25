#!/usr/bin/env bash
# Prepared administrative procedure, never runs during normal API startup.
set -Eeuo pipefail
SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
mode="${1:---plan}"; [[ "$mode" == --plan || "$mode" == --apply ]] || exit 64
: "${ROLE_SEPARATION_ENV_FILE:?Protected administrator connection file required}"
[[ -f "$ROLE_SEPARATION_ENV_FILE" && ! -L "$ROLE_SEPARATION_ENV_FILE" ]] || exit 65
python3 - "$ROLE_SEPARATION_ENV_FILE" <<'PY'
import os,stat,sys
s=os.stat(sys.argv[1]);assert not s.st_mode&0o077 and s.st_uid==os.geteuid(), 'Administrator file must be private and owned by caller'
PY
# Read only explicit fields, never execute the file.
ADMIN_URL="$(sed -n 's/^ADMIN_DATABASE_URL=//p' "$ROLE_SEPARATION_ENV_FILE")"
OWNER_ROLE="$(sed -n 's/^OWNER_ROLE=//p' "$ROLE_SEPARATION_ENV_FILE")"
APP_ROLE="$(sed -n 's/^APP_DB_ROLE=//p' "$ROLE_SEPARATION_ENV_FILE")"
REGULATORY_ROLE="$(sed -n 's/^APP_DB_REGULATORY_ROLE=//p' "$ROLE_SEPARATION_ENV_FILE")"
[[ -z "$REGULATORY_ROLE" || "$REGULATORY_ROLE" =~ ^[a-z_][a-z0-9_]{0,62}$ ]] || exit 65
BACKUP_ROLE="$(sed -n 's/^BACKUP_DB_ROLE=//p' "$ROLE_SEPARATION_ENV_FILE")"
for role in "$OWNER_ROLE" "$APP_ROLE" "$BACKUP_ROLE";do [[ "$role" =~ ^[a-z_][a-z0-9_]{0,62}$ ]] || exit 65;done
[[ -n "$ADMIN_URL" ]] || exit 65
# Avoid a password in argv or output; use a short-lived protected libpq file.
WORK="$(mktemp -d)";chmod 700 "$WORK";trap 'rm -rf "$WORK"' EXIT
export ROLE_ADMIN_URL="$ADMIN_URL"
python3 - "$WORK/pgpass" "$WORK/target" <<'PY'
import os,sys
from urllib.parse import urlsplit,unquote
u=urlsplit(os.environ['ROLE_ADMIN_URL']);assert u.scheme in ('postgres','postgresql') and u.hostname and u.path[1:] and not u.query and not u.fragment
assert all('\n' not in str(x) and '\r' not in str(x) for x in [u.hostname,u.path,u.username,u.password])
esc=lambda s:s.replace('\\','\\\\').replace(':','\\:')
open(sys.argv[1],'w').write(':'.join(esc(str(x)) for x in [u.hostname,u.port or 5432,unquote(u.path[1:]),unquote(u.username or ''),unquote(u.password or '')])+'\n');os.chmod(sys.argv[1],0o600)
open(sys.argv[2],'w').write('\n'.join(str(x) for x in [u.hostname,u.port or 5432,unquote(u.path[1:]),unquote(u.username or '')]))
PY
unset ROLE_ADMIN_URL ADMIN_URL
mapfile -t target < "$WORK/target"
export PGHOST="${target[0]}" PGPORT="${target[1]}" PGDATABASE="${target[2]}" PGUSER="${target[3]}" PGPASSFILE="$WORK/pgpass"
psql -XAtq -v ON_ERROR_STOP=1 -c "SELECT json_build_object('database',current_database(),'address',inet_server_addr(),'port',inet_server_port(),'schema',(SELECT max(version) FROM schema_migrations))"
apply=false
if [[ "$mode" == --apply ]];then
 [[ "${ROLE_SEPARATION_MAINTENANCE:-}" == CONFIRMED && "${ROLE_SEPARATION_CONFIRMED_DATABASE:-}" == "$PGDATABASE" ]] || { echo 'Maintenance and exact database confirmation required' >&2;exit 65; }
 : "${ROLE_SEPARATION_BACKUP:?Complete verified backup required}"
 [[ -f "$ROLE_SEPARATION_BACKUP" && -f "$ROLE_SEPARATION_BACKUP.sha256" ]] || exit 65
 (cd "$(dirname "$ROLE_SEPARATION_BACKUP")";sha256sum --check "$(basename "$ROLE_SEPARATION_BACKUP").sha256" >/dev/null)
 pg_restore --list "$ROLE_SEPARATION_BACKUP" >/dev/null
 apply=true
fi
psql -Xq -v ON_ERROR_STOP=1 -v owner_role="$OWNER_ROLE" -v app_role="$APP_ROLE" -v backup_role="$BACKUP_ROLE" -v regulatory_role="$REGULATORY_ROLE" -v apply="$apply" -f "$SCRIPT_DIR/lib/role-separation.sql"
