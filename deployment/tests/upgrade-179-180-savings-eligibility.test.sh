#!/usr/bin/env bash
# Upgrade oficial 179→180 (elegibilidad de ahorro decidida por Admin) sobre un estado 179
# sembrado con los servicios reales del commit 179; solo clúster nuevo loopback.
# Comprueba la clasificación histórica: solo empresas con base jurídica y cuentas vivas
# conservan la admisión; las demás quedan pendientes de revisión, sin tocar dinero.
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
DB_DIR="${APP_TEST_DATABASE_DIR:-$ROOT/database}"
SOURCE_COMMIT=35ca74f
source "$ROOT/deployment/scripts/lib/migration-policy.sh"
for tool in initdb pg_ctl createdb pg_restore psql node git sha256sum;do command -v "$tool" >/dev/null||{ echo "BLOQUEADO: falta $tool";exit 1; };done
git -C "$ROOT" cat-file -e "$SOURCE_COMMIT^{commit}"||{ echo "BLOQUEADO: falta el commit 179 $SOURCE_COMMIT";exit 1; }
WORK="$(mktemp -d /tmp/ac180-upgrade.XXXXXX)";chmod 700 "$WORK"
PORT="$((58800+RANDOM%100))"
cleanup(){ pg_ctl -D "$WORK/pg" stop -m immediate >/dev/null 2>&1||true;rm -rf "$WORK"; }
trap cleanup EXIT;trap 'exit 130' INT;trap 'exit 143' TERM
export PGGSSENCMODE=disable PGCONNECT_TIMEOUT=5 PGOPTIONS='-c client_min_messages=warning'
initdb -D "$WORK/pg" --auth=trust --no-locale -E UTF8 >/dev/null
pg_ctl -D "$WORK/pg" -o "-F -p $PORT -h 127.0.0.1 -k $WORK -c autovacuum=off" -l "$WORK/pg.log" -w start >/dev/null
ADMIN="postgresql://$(id -un)@127.0.0.1:$PORT/eligibility_test"
psql "${ADMIN%/*}/postgres" -Xq -v ON_ERROR_STOP=1 -c 'CREATE ROLE eligibility_owner LOGIN NOSUPERUSER NOBYPASSRLS;CREATE ROLE eligibility_runtime LOGIN NOSUPERUSER NOBYPASSRLS'
createdb -h 127.0.0.1 -p "$PORT" -O eligibility_owner eligibility_test
URL="postgresql://eligibility_owner@127.0.0.1:$PORT/eligibility_test"
RUNTIME="postgresql://eligibility_runtime@127.0.0.1:$PORT/eligibility_test"
app_baseline_artifact_verified "$DB_DIR" algocredito_baseline_v179.backup
pg_restore --exit-on-error --no-owner --no-privileges --dbname="$URL" "$DB_DIR/algocredito_baseline_v179.backup"

# Estado 179 con el código 179 (servicios reales), no con el actual.
mkdir "$WORK/src179" "$WORK/files"
git -C "$ROOT" archive "$SOURCE_COMMIT" backend | tar -x -C "$WORK/src179"
ln -s "$ROOT/backend/node_modules" "$WORK/src179/backend/node_modules"
cp "$ROOT/backend/test/helpers/savings-eligibility-legacy-seed-179.ts" "$WORK/src179/backend/test/helpers/"
(cd "$WORK/src179/backend" && env -u MIGRATION_DATABASE_URL DOTENV_CONFIG_PATH=/dev/null NODE_ENV=test APP_TEST_DISPOSABLE_DATABASE=1 APP_TEST_USE_TCP=1 \
  DATABASE_URL="$URL" JWT_SECRET=upgrade-180-isolated-never-production-0001 FILE_STORAGE_ROOT="$WORK/files" \
  SUBSCRIPTION_BILLING_AUTHORITY=LOCAL DEV_SUBSCRIPTION_SIMULATOR=true ALGOBACK_BILLING_MODAL_BASE_URL=https://never-contact.invalid \
  node --import tsx test/helpers/savings-eligibility-legacy-seed-179.ts "$WORK/seed.json") > "$WORK/seed.log" 2>&1||{ tail -40 "$WORK/seed.log";exit 1; }
grep -q 'SEED179 PASS' "$WORK/seed.log"
read -r A B C DECL_A ACCOUNT_A < <(node -e 'const s=require(process.argv[1]);console.log(s.a,s.b,s.c,s.declarationA,s.accountA)' "$WORK/seed.json")
run(){ psql "$URL" -Xq -v ON_ERROR_STOP=1 "$@"; }
sql(){ psql "$ADMIN" -XAtq -v ON_ERROR_STOP=1 -c "$1"; }

# Huella de todas las tablas anteriores, como superusuario (sin omitir empresas por RLS).
psql "$ADMIN" -XAtq -v ON_ERROR_STOP=1 > "$WORK/fingerprint.sql" <<'SQL'
SELECT format('SELECT %L||'':''||md5(coalesce(string_agg(to_jsonb(t)::text,''|'' ORDER BY to_jsonb(t)::text),'''')) FROM public.%I t;',tablename,tablename)
 FROM pg_tables WHERE schemaname='public' AND tablename<>'schema_migrations' ORDER BY tablename;
SQL
fingerprint(){ psql "$ADMIN" -XAtq -v ON_ERROR_STOP=1 -f "$WORK/fingerprint.sql" | sha256sum | cut -d' ' -f1; }
BEFORE="$(fingerprint)"
[[ "$(sql "SELECT count(*) FROM customer_accounts WHERE tenant_id='$A' AND status='ACTIVE'")" == 1 ]]
[[ "$(sql "SELECT count(*) FROM customer_accounts WHERE tenant_id IN ('$B','$C')")" == 0 ]]

# El inventario de solo lectura anticipa la clasificación sin escribir nada.
inventory(){ psql "$URL" -X -v ON_ERROR_STOP=1 -f "$ROOT/deployment/scripts/lib/savings-eligibility-inventory.sql" > "$WORK/inventory.raw" 2>&1||{ cat "$WORK/inventory.raw" >&2;return 1; }
 sed -n 's/.*NOTICE:  //p' "$WORK/inventory.raw"; }
inventory > "$WORK/inventory-179"
grep -q "^$A | DEPOSIT_TAKING | t | DECLARATION | 1 | 1 | LEGACY_TRANSITION$" "$WORK/inventory-179"||{ cat "$WORK/inventory-179";echo 'FAIL: inventory A';exit 1; }
grep -q "^$B | DEPOSIT_TAKING | t | DECLARATION | 0 | 0 | PENDING_REVIEW" "$WORK/inventory-179"||{ cat "$WORK/inventory-179";echo 'FAIL: inventory B';exit 1; }
! grep -q "^$C " "$WORK/inventory-179"
[[ "$(fingerprint)" == "$BEFORE" ]]
echo 'PASS: read-only inventory forecasts A legacy, B pending review, omits C; no writes'
mkdir "$WORK/bin" "$WORK/log"
cat > "$WORK/bin/systemctl" <<'SH'
#!/usr/bin/env bash
[[ "$1" != show ]]||{ echo loaded;exit 0; };[[ "$1" != is-active ]]||exit 3;exit 1
SH
chmod +x "$WORK/bin/systemctl"
printf 'MIGRATION_DATABASE_URL=%s\n' "$URL" > "$WORK/migration.env"
printf 'DATABASE_URL=%s\nAPP_DB_ROLE=eligibility_runtime\n' "$RUNTIME" > "$WORK/app.env"
chmod 600 "$WORK"/*.env
migrate(){ env -u DATABASE_URL -u MIGRATION_DATABASE_URL -u APP_DB_REGULATORY_ROLE PATH="$WORK/bin:$PATH" APP_MIGRATE_SELFTEST=1 APP_INSTANCE_ANCHOR="$WORK/none" MIGRATION_ENV="$WORK/migration.env" APP_ENV="$WORK/app.env" MIGRATION_LOG_DIR="$WORK/log" bash "$ROOT/deployment/scripts/migrate.sh" "$@" "$DB_DIR" > "$WORK/migrate.log" 2>&1; }
if migrate;then echo 'FAIL: maintenance requirement bypassed';exit 1;fi
grep -q 'necesita ventana de mantenimiento' "$WORK/migrate.log"||{ tail -20 "$WORK/migrate.log";exit 1; }
[[ "$(run -Atc 'SELECT max(version) FROM schema_migrations')" == 179 ]]
[[ "$(fingerprint)" == "$BEFORE" ]]
echo 'PASS: without maintenance window 180 is rejected; 179 data and ledger unchanged'
migrate --maintenance-window||{ tail -30 "$WORK/migrate.log";exit 1; }
[[ "$(run -Atc 'SELECT max(version) FROM schema_migrations')" == 180 ]]
file=("$DB_DIR/algocredito_upgrade_180_"*.sql)
[[ "$(run -Atc 'SELECT checksum FROM schema_migrations WHERE version=180')" == "$(app_migration_file_checksum "${file[0]}")" ]]
verify=("$DB_DIR/algocredito_verify_180_"*.sql);run -f "${verify[0]}" >/dev/null
# Solo cambia la tabla nueva; toda tabla anterior conserva sus filas.
psql "$ADMIN" -XAtq -v ON_ERROR_STOP=1 -f "$WORK/fingerprint.sql" | grep -v '^account_platform_eligibility_decisions:' | sha256sum | cut -d' ' -f1 > "$WORK/after-old"
[[ "$(cat "$WORK/after-old")" == "$BEFORE" ]]||{ echo 'FAIL: historical rows changed';exit 1; }
echo 'PASS: official 179->180, preflight/verify/checksum; every historical table identical'

state(){ psql "$URL" -XAtq -v ON_ERROR_STOP=1 -c "SELECT set_config('app.tenant_id','$1',false)" -c "$2" | tail -1; }
for t in "$A" "$B" "$C";do
 [[ "$(state "$t" "SELECT account_class_authorized_161('$t','DEPOSIT_TAKING')")" == "$([[ $t == "$A" ]] && echo t || echo f)" ]]||{ echo "FAIL: admission for $t";exit 1; }
done
[[ "$(state "$A" "SELECT account_platform_eligibility_state_180('$A','DEPOSIT_TAKING')")" == LEGACY_TRANSITION ]]
[[ "$(state "$B" "SELECT account_platform_eligibility_state_180('$B','DEPOSIT_TAKING')")" == PENDING_REVIEW ]]
[[ "$(state "$C" "SELECT account_platform_eligibility_state_180('$C','DEPOSIT_TAKING')")" == NOT_REQUESTED ]]
[[ "$(state "$B" "SELECT account_legal_class_authorized_180('$B','DEPOSIT_TAKING')")" == t ]]
[[ "$(sql "SELECT count(*) FROM account_platform_eligibility_decisions")" == 1 ]]
[[ "$(sql "SELECT tenant_id||'|'||action||'|'||sequence||'|'||declaration_id||'|'||(evidence->'accountsByStatus'->>'ACTIVE')||'|'||(evidence->>'origin') FROM account_platform_eligibility_decisions")" == "$A|LEGACY_TRANSITION|1|$DECL_A|1|MIGRATION_180" ]]||{
 sql "SELECT to_jsonb(d) FROM account_platform_eligibility_decisions d";echo 'FAIL: legacy classification';exit 1; }
inventory > "$WORK/inventory-180"
grep -q "^$A | DEPOSIT_TAKING | t | DECLARATION | 1 | 1 | APLICADA_180:LEGACY_TRANSITION$" "$WORK/inventory-180"
grep -q "^$B | DEPOSIT_TAKING | t | DECLARATION | 0 | 0 | APLICADA_180:PENDING_REVIEW$" "$WORK/inventory-180"||{ cat "$WORK/inventory-180";exit 1; }
echo 'PASS: legacy only for A (basis + live account); B pending review; C not requested; no eligibility granted by the upgrade'

# Repetición del migrador y del SQL180: sin cambios.
SNAP="$(fingerprint)"
migrate --maintenance-window||{ tail -20 "$WORK/migrate.log";exit 1; }
run -f "${file[0]}" >/dev/null;run -f "${verify[0]}" >/dev/null
[[ "$(fingerprint)" == "$SNAP" ]]
# La transición histórica no puede reabrirse después del upgrade, ni siquiera por el dueño.
if state "$B" "INSERT INTO account_platform_eligibility_decisions(tenant_id,regulatory_class,sequence,action,declaration_id,reason)
  VALUES('$B','DEPOSIT_TAKING',1,'LEGACY_TRANSITION',(SELECT id FROM account_type_declarations WHERE tenant_id='$B' LIMIT 1),'Reapertura indebida de la transición')" >/dev/null 2>&1
then echo 'FAIL: legacy transition reopened';exit 1;fi
psql "$RUNTIME" -Xq -v ON_ERROR_STOP=1 <<'SQL'
DO $$ BEGIN
 IF has_table_privilege('account_platform_eligibility_decisions','INSERT') OR has_table_privilege('account_platform_eligibility_decisions','UPDATE')
  OR has_table_privilege('account_platform_eligibility_decisions','DELETE') OR has_table_privilege('account_platform_eligibility_decisions','TRUNCATE')
  OR has_function_privilege('platform_admin_savings_eligibility_decision_180(uuid,character varying,text,uuid,uuid,integer,date,text,uuid,uuid,uuid,jsonb)','EXECUTE')
  OR has_function_privilege('platform_admin_savings_overview_180(uuid)','EXECUTE')
 THEN RAISE EXCEPTION 'Runtime can decide eligibility';END IF;
 IF EXISTS(SELECT 1 FROM account_platform_eligibility_decisions) THEN RAISE EXCEPTION 'No-context decision leak';END IF;
END $$;
SQL
[[ "$(sql "SELECT count(*) FROM customer_account_movements WHERE account_id='$ACCOUNT_A'")" -ge 1 ]]
echo 'PASS: repetition idempotent, legacy closed after upgrade, runtime without decision privileges; no persistent database accessed'
