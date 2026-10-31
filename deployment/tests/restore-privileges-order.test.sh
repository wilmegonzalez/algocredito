#!/usr/bin/env bash
# Una base con180 aplicada por migración, restaurada con --no-privileges (PUBLIC
# recupera EXECUTE por omisión), pasa por migrate.sh: los privilegios oficiales se
# reponen ANTES de verificar, el verify180 certificado pasa sin modificarse y los
# privilegios efectivos se comprueban después. Solo clúster nuevo loopback.
#   MIGRATE_SCRIPT=<copia> permite reproducir el orden anterior (RED).
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
DB_DIR="${APP_TEST_DATABASE_DIR:-$ROOT/database}"
MIGRATE_SCRIPT="${MIGRATE_SCRIPT:-$ROOT/deployment/scripts/migrate.sh}"
source "$ROOT/deployment/scripts/lib/migration-policy.sh"
WORK="$(mktemp -d /tmp/ac-restore-privileges.XXXXXX)";chmod 700 "$WORK"
PORT="$((58900+RANDOM%90))"
cleanup(){ pg_ctl -D "$WORK/pg" stop -m immediate >/dev/null 2>&1||true;rm -rf "$WORK"; }
trap cleanup EXIT;trap 'exit 130' INT;trap 'exit 143' TERM
export PGGSSENCMODE=disable PGCONNECT_TIMEOUT=5 PGOPTIONS='-c client_min_messages=warning'
initdb -D "$WORK/pg" --auth=trust --no-locale -E UTF8 >/dev/null
pg_ctl -D "$WORK/pg" -o "-F -p $PORT -h 127.0.0.1 -k $WORK -c autovacuum=off" -l "$WORK/pg.log" -w start >/dev/null
SUPER="postgresql://$(id -un)@127.0.0.1:$PORT"
psql "$SUPER/postgres" -Xq -v ON_ERROR_STOP=1 -c 'CREATE ROLE rp_owner LOGIN NOSUPERUSER NOBYPASSRLS;CREATE ROLE rp_runtime LOGIN NOSUPERUSER NOBYPASSRLS'
for db in rp_source rp_restored;do createdb -h 127.0.0.1 -p "$PORT" -O rp_owner "$db";done
mkdir "$WORK/bin" "$WORK/log"
cat > "$WORK/bin/systemctl" <<'SH'
#!/usr/bin/env bash
[[ "$1" != show ]]||{ echo loaded;exit 0; };[[ "$1" != is-active ]]||exit 3;exit 1
SH
chmod +x "$WORK/bin/systemctl"
migrate(){ local db="$1";shift
 printf 'MIGRATION_DATABASE_URL=postgresql://rp_owner@127.0.0.1:%s/%s\n' "$PORT" "$db" > "$WORK/migration.env"
 printf 'DATABASE_URL=postgresql://rp_runtime@127.0.0.1:%s/%s\nAPP_DB_ROLE=rp_runtime\n' "$PORT" "$db" > "$WORK/app.env";chmod 600 "$WORK"/*.env
 env -u DATABASE_URL -u MIGRATION_DATABASE_URL -u APP_DB_REGULATORY_ROLE PATH="$WORK/bin:$PATH" APP_MIGRATE_SELFTEST=1 APP_INSTANCE_ANCHOR="$WORK/none" \
  MIGRATION_ENV="$WORK/migration.env" APP_ENV="$WORK/app.env" MIGRATION_LOG_DIR="$WORK/log" bash "$MIGRATE_SCRIPT" "$@" "$DB_DIR" > "$WORK/migrate.log" 2>&1; }
OWNER="postgresql://rp_owner@127.0.0.1:$PORT"
q(){ psql "$OWNER/$1" -XAtq -v ON_ERROR_STOP=1 -c "$2"; }
DECISION="platform_admin_savings_eligibility_decision_180(uuid,character varying,text,uuid,uuid,integer,date,text,uuid,uuid,uuid,jsonb)"
effective(){ psql "$OWNER/$1" -Xq -v ON_ERROR_STOP=1 -v app_role=rp_runtime -f "$ROOT/deployment/scripts/lib/effective-privileges-check.sql" > "$WORK/effective.log" 2>&1; }

# Origen: baseline179 + migración180 oficial (el ledger registra180 como migración, no baseline).
app_baseline_artifact_verified "$DB_DIR" algocredito_baseline_v179.backup
pg_restore --exit-on-error --no-owner --no-privileges --dbname="$OWNER/rp_source" "$DB_DIR/algocredito_baseline_v179.backup"
migrate rp_source --maintenance-window||{ tail -30 "$WORK/migrate.log";exit 1; }
[[ "$(q rp_source "SELECT name FROM schema_migrations WHERE version=180")" == savings_platform_eligibility ]]
[[ "$(q rp_source "SELECT has_function_privilege('public','$DECISION','EXECUTE')")" == f ]]
effective rp_source||{ cat "$WORK/effective.log";exit 1; }
echo 'PASS: upgraded180 with official privileges; effective check passes after install/upgrade'

# Restauración cruda con --no-privileges: PUBLIC recupera EXECUTE hasta reconciliar.
pg_dump -Fc --no-owner --no-privileges "$SUPER/rp_source" > "$WORK/source.dump"
pg_restore --exit-on-error --no-owner --no-privileges --dbname="$OWNER/rp_restored" "$WORK/source.dump"
[[ "$(q rp_restored "SELECT has_function_privilege('public','$DECISION','EXECUTE')")" == t ]]
if effective rp_restored;then echo 'FAIL: effective check accepted PUBLIC EXECUTE';exit 1;fi
grep -q 'SECURITY DEFINER ejecutable por PUBLIC' "$WORK/effective.log"
echo 'PASS: raw --no-privileges restore exposes PUBLIC EXECUTE and the effective check rejects it'

# migrate.sh sin migraciones pendientes: repone privilegios, luego verifica (incluido verify180).
migrate rp_restored||{ tail -30 "$WORK/migrate.log";echo 'FAIL: migrator rejected a correct restored schema';exit 1; }
[[ "$(q rp_restored "SELECT has_function_privilege('public','$DECISION','EXECUTE')||'|'||has_function_privilege('rp_runtime','$DECISION','EXECUTE')||'|'||has_table_privilege('rp_runtime','account_platform_eligibility_decisions','INSERT')||'|'||has_table_privilege('rp_runtime','account_platform_eligibility_decisions','SELECT')")" == 'f|f|f|t' ]]
verify=("$DB_DIR/algocredito_verify_180_"*.sql);psql "$OWNER/rp_restored" -Xq -v ON_ERROR_STOP=1 -f "${verify[0]}" >/dev/null
effective rp_restored||{ cat "$WORK/effective.log";exit 1; }
echo 'PASS: migrator reapplies official privileges before verifying; certified verify180 and effective privileges pass'

# Una concesión indebida posterior: la comprobación la detecta y el reconciliador la retira.
q rp_restored "GRANT INSERT ON account_platform_eligibility_decisions TO rp_runtime" >/dev/null
if effective rp_restored;then echo 'FAIL: runtime write accepted';exit 1;fi
grep -q 'puede escribir decisiones' "$WORK/effective.log"
q rp_restored "REVOKE INSERT ON account_platform_eligibility_decisions FROM rp_runtime; GRANT EXECUTE ON FUNCTION $DECISION TO rp_runtime" >/dev/null
if effective rp_restored;then echo 'FAIL: runtime contract execute accepted';exit 1;fi
grep -q 'ejecuta contratos de plataforma' "$WORK/effective.log"
migrate rp_restored||{ tail -30 "$WORK/migrate.log";exit 1; }
effective rp_restored||{ cat "$WORK/effective.log";exit 1; }
echo 'PASS: improper runtime grants detected; official reconciliation removes them; no persistent database accessed'
