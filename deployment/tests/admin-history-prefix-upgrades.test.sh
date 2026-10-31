#!/usr/bin/env bash
# Real historical ledgers at each previously supported prefix; no synthetic baseline adoption.
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
SQL_DIR="${APP_TEST_DATABASE_DIR:-$ROOT/database}"
source "$ROOT/deployment/scripts/lib/migration-policy.sh"
WORK="$(mktemp -d /tmp/ac179-prefix.XXXXXX)";PORT="$((60200+RANDOM%300))"
cleanup(){ pg_ctl -D "$WORK/pg" stop -m immediate >/dev/null 2>&1 || true;rm -rf "$WORK"; };trap cleanup EXIT
export PGGSSENCMODE=disable PGCONNECT_TIMEOUT=5 PGOPTIONS='-c client_min_messages=warning'
initdb -D "$WORK/pg" --auth=trust --no-locale -E UTF8 >/dev/null
pg_ctl -D "$WORK/pg" -o "-F -p $PORT -h 127.0.0.1 -k $WORK" -l "$WORK/pg.log" -w start >/dev/null
BASE="postgresql://$(id -un)@127.0.0.1:$PORT"
psql "$BASE/postgres" -Xq -v ON_ERROR_STOP=1 -c 'CREATE ROLE prefix_owner LOGIN NOSUPERUSER NOBYPASSRLS;CREATE ROLE prefix_runtime LOGIN NOSUPERUSER NOBYPASSRLS'
createdb -h 127.0.0.1 -p "$PORT" -O prefix_owner history
HISTORY="postgresql://prefix_owner@127.0.0.1:$PORT/history"
psql "$HISTORY" -Xq -v ON_ERROR_STOP=1 -f "$ROOT/database/algocredito_install.sql" > "$WORK/history.log"
mkdir "$WORK/bin" "$WORK/log"
cat > "$WORK/bin/systemctl" <<'SH'
#!/usr/bin/env bash
[[ "$1" != show ]] || { echo loaded;exit 0; };[[ "$1" != is-active ]] || exit 3;exit 1
SH
chmod +x "$WORK/bin/systemctl"
# Destino: la última migración publicada; prefijos: toda historia declarada anterior a ella.
TARGET="$(python3 - "$SQL_DIR/algocredito_baseline.json" <<'PY'
import sys,json
print(json.load(open(sys.argv[1]))['baselineVersion'])
PY
)"
LAST=$((TARGET-1))
TARGETS="$(python3 - "$SQL_DIR/algocredito_baseline_compatibility.json" "$LAST" <<'PY'
import sys,json
print(' '.join(k for k in json.load(open(sys.argv[1]))['historyRoutes'] if 153<=int(k)<=int(sys.argv[2])))
PY
)"
for migration in "$ROOT/database"/algocredito_upgrade_*.sql;do
 file="$(basename "$migration")";[[ "$file" =~ ^algocredito_upgrade_([0-9]+) ]] || continue
 version=$((10#${BASH_REMATCH[1]}));((version<=LAST)) || continue
 [[ "$(psql "$HISTORY" -XAtqc "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version=$version)")" == t ]] && continue
 psql "$HISTORY" -Xq -v ON_ERROR_STOP=1 -f "$migration" >> "$WORK/history.log"
 if [[ "$(psql "$HISTORY" -XAtqc "SELECT EXISTS(SELECT 1 FROM information_schema.columns WHERE table_name='schema_migrations' AND column_name='checksum')")" == t ]];then
  psql "$HISTORY" -Xq -v ON_ERROR_STOP=1 -c "UPDATE schema_migrations SET checksum='$(app_migration_file_checksum "$migration")',checksum_recorded_at=now() WHERE version=$version" >> "$WORK/history.log"
 fi
 [[ " $TARGETS " == *" $version "* ]] || continue
 createdb -h 127.0.0.1 -p "$PORT" -O prefix_owner -T history "prefix_$version"
 URL="postgresql://prefix_owner@127.0.0.1:$PORT/prefix_$version"
 psql "$URL" -Xq -v ON_ERROR_STOP=1 -c "INSERT INTO users(name,username,email,password_hash) VALUES('Historical prefix','prefix-$version','prefix-$version@example.test','synthetic-unusable-hash')"
 BEFORE="$(psql "$URL" -XAtqc "SELECT md5(to_jsonb(u)::text) FROM users u WHERE username='prefix-$version'")"
 printf 'MIGRATION_DATABASE_URL=%s\n' "$URL" > "$WORK/migration.env"
 printf 'DATABASE_URL=postgresql://prefix_runtime@127.0.0.1:%s/prefix_%s\nAPP_DB_ROLE=prefix_runtime\n' "$PORT" "$version" > "$WORK/app.env"
 chmod 600 "$WORK"/*.env
 migrate(){ env -u DATABASE_URL -u MIGRATION_DATABASE_URL PATH="$WORK/bin:$PATH" APP_MIGRATE_SELFTEST=1 APP_INSTANCE_ANCHOR="$WORK/none" MIGRATION_ENV="$WORK/migration.env" APP_ENV="$WORK/app.env" MIGRATION_LOG_DIR="$WORK/log" bash "$ROOT/deployment/scripts/migrate.sh" --maintenance-window "$SQL_DIR" > "$WORK/migrate.log" 2>&1; }
 migrate || { tail -35 "$WORK/migrate.log";exit 1; }
 [[ "$(psql "$URL" -XAtqc 'SELECT max(version) FROM schema_migrations')" == "$TARGET" ]]
 [[ "$(psql "$URL" -XAtqc "SELECT md5(to_jsonb(u)::text) FROM users u WHERE username='prefix-$version'")" == "$BEFORE" ]]
 migrate || { tail -30 "$WORK/migrate.log";exit 1; }
 echo "PASS: real history${version}→${TARGET}, official maintenance migration, historical user unchanged, checksums/verify/repeat."
 dropdb -h 127.0.0.1 -p "$PORT" "prefix_$version"
done
echo "PASS: all declared historical prefixes153–${LAST} upgraded through the official migrator without ledger fabrication."
