#!/usr/bin/env bash
# Upgrade y barrera del corte diario con roles separados; solo clúster desechable.
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
# shellcheck source=../scripts/lib/migration-policy.sh
source "$ROOT/deployment/scripts/lib/migration-policy.sh"
for tool in initdb pg_ctl createdb pg_restore psql sha256sum node; do
  command -v "$tool" >/dev/null || { echo "BLOQUEADO: falta $tool"; exit 1; }
done
WORK="$(mktemp -d /tmp/algocredito-operational-day.XXXXXX)"
PORT="$((57500 + RANDOM % 400))"
cleanup() { pg_ctl -D "$WORK/pg" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"; }
trap cleanup EXIT
trap 'exit 130' INT TERM
export PGGSSENCMODE=disable PGCONNECT_TIMEOUT=5
initdb -D "$WORK/pg" --auth=trust --no-locale -E UTF8 >/dev/null
pg_ctl -D "$WORK/pg" -o "-F -p $PORT -h 127.0.0.1 -k $WORK" -l "$WORK/pg.log" -w start >/dev/null
createdb -h 127.0.0.1 -p "$PORT" algocredito_history_test
ADMIN="postgresql://$(id -un)@127.0.0.1:$PORT/algocredito_history_test"
run() { psql "$ADMIN" -Xq -v ON_ERROR_STOP=1 "$@"; }
# Punto de entrada histórico inmutable de esta corrección: 148 → 149.
app_baseline_artifact_verified "$ROOT/database" algocredito_baseline_v148.backup
pg_restore --exit-on-error --no-owner --no-privileges --dbname="$ADMIN" "$ROOT/database/algocredito_baseline_v148.backup"
structure() {
  run -Atc "SELECT md5(string_agg(item,'|' ORDER BY item)) FROM (
    SELECT format('column:%s:%s:%s:%s',table_name,column_name,data_type,is_nullable) item
      FROM information_schema.columns WHERE table_schema='public'
    UNION ALL SELECT format('constraint:%s:%s',conrelid::regclass,pg_get_constraintdef(oid))
      FROM pg_constraint WHERE connamespace='public'::regnamespace
    UNION ALL SELECT format('policy:%s:%s:%s:%s',tablename,policyname,cmd,qual)
      FROM pg_policies WHERE schemaname='public'
    UNION ALL SELECT format('trigger:%s:%s',tgrelid::regclass,tgname)
      FROM pg_trigger WHERE NOT tgisinternal) catalog"
}
BEFORE="$(structure)"
run -f "$ROOT/database/algocredito_preflight_149_operational_day_serialization.sql"
for attempt in 1 2; do
  run -f "$ROOT/database/algocredito_upgrade_149_operational_day_serialization.sql"
  run -f "$ROOT/database/algocredito_verify_149_operational_day_serialization.sql"
done
[[ "$(structure)" == "$BEFORE" ]] || { echo 'FAIL: cambió estructura, RLS o triggers existentes'; exit 1; }
echo 'PASS: upgrade 148 → 149 repetible; tablas, constraints, RLS y triggers conservados'
run <<'SQL'
CREATE ROLE closing_runtime LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
INSERT INTO organizations(id,name,slug,currency,timezone)
 VALUES ('11111111-1111-4111-8111-111111111149','Corte aislado','closing-fixture','DOP','America/Santo_Domingo');
INSERT INTO users(id,name,username,email,password_hash)
 VALUES ('22222222-2222-4222-8222-222222222149','Operador prueba','closing-fixture','closing@example.test','test-only');
SQL
run -v app_role=closing_runtime -f "$ROOT/deployment/scripts/lib/runtime-privileges.sql" >/dev/null
export CLOSING_TEST_URL="postgresql://closing_runtime@127.0.0.1:$PORT/algocredito_history_test"
cd "$ROOT/backend"
node --input-type=module <<'JS'
import assert from 'node:assert/strict';
import pg from 'pg';
const tenant='11111111-1111-4111-8111-111111111149', actor='22222222-2222-4222-8222-222222222149';
const clients=[];
async function connection() {
  const c=new pg.Client({connectionString:process.env.CLOSING_TEST_URL}); await c.connect(); clients.push(c);
  await c.query('BEGIN'); await c.query("SELECT set_config('app.tenant_id',$1,true)",[tenant]); return c;
}
async function waiting(observer,pid) {
  for(let n=0;n<100;n++) {
    const r=await observer.query("SELECT wait_event FROM pg_stat_activity WHERE pid=$1",[pid]);
    if(r.rows[0]?.wait_event==='advisory') return;
    await new Promise(resolve=>setTimeout(resolve,10));
  }
  assert.fail('La operación no llegó al cerrojo esperado');
}
try {
  const a=await connection(), b=await connection(), c=await connection();
  const identity=(await a.query('SELECT current_user,session_user,r.rolsuper,r.rolbypassrls FROM pg_roles r WHERE rolname=current_user')).rows[0];
  assert.equal(identity.current_user,'closing_runtime'); assert.equal(identity.session_user,'closing_runtime');
  assert.equal(identity.rolsuper,false); assert.equal(identity.rolbypassrls,false);
  assert.equal((await a.query("SELECT pg_has_role(current_user,relowner,'MEMBER') owner FROM pg_class WHERE relname='accounting_periods'")).rows[0].owner,false);
  console.log('PASS: rol runtime real separado, no propietario/superusuario/BYPASSRLS');
  await a.query("SELECT operational_day_lock_149($1,'2001-01-15',false)",[tenant]);
  await b.query("SET LOCAL lock_timeout='500ms'");
  await b.query("SELECT operational_day_lock_149($1,'2001-01-15',false)",[tenant]);
  console.log('PASS: dos escritores comparten la barrera sin serializar cobros entre sí');
  const pid=(await c.query('SELECT pg_backend_pid() pid')).rows[0].pid;
  const closing=c.query("SELECT operational_day_lock_149($1,'2001-01-15',true)",[tenant]);
  await waiting(a,pid); await a.query('COMMIT'); await b.query('COMMIT'); await closing; await c.query('COMMIT');
  console.log('PASS: cierre exclusivo espera los dos escritores hasta COMMIT');
  await a.query('BEGIN'); await a.query("SELECT set_config('app.tenant_id',$1,true)",[tenant]);
  await b.query('BEGIN'); await b.query("SELECT set_config('app.tenant_id',$1,true)",[tenant]);
  await a.query("SELECT operational_day_lock_149($1,'2001-01-16',true)",[tenant]);
  await a.query("INSERT INTO operational_day_closures(tenant_id,operational_date,closed_by,summary) VALUES($1,'2001-01-16',$2,'{}')",[tenant,actor]);
  const writerPid=(await b.query('SELECT pg_backend_pid() pid')).rows[0].pid;
  const writing=b.query("SELECT cash_assert_business_day_open_118($1,NULL,'DOP','2001-01-16')",[tenant]).then(()=>null,e=>e);
  await waiting(a,writerPid); await a.query('COMMIT');
  const rejected=await writing; assert.equal(rejected?.constraint,'operational_day_closed_067'); await b.query('ROLLBACK');
  console.log('PASS: escritor espera cierre y relee CLOSED; no usa snapshot anterior');
  await a.query('BEGIN'); await a.query("SELECT set_config('app.tenant_id',$1,true)",[tenant]);
  await assert.rejects(a.query("SELECT operational_day_lock_149('33333333-3333-4333-8333-333333333149','2001-01-15',true)"),e=>e.code==='42501');
  await a.query('ROLLBACK'); console.log('PASS: no se admite cerrojo con tenant ajeno');
} finally { await Promise.all(clients.map(c=>c.end())); }
JS
# Keep the historical 148 -> 149 contract above intact. The current HTTP
# reader requires the current schema (including closing rounds since 152),
# so validate it in a second disposable database with the canonical baseline.
createdb -h 127.0.0.1 -p "$PORT" algocredito_test
ADMIN="postgresql://$(id -un)@127.0.0.1:$PORT/algocredito_test"
ARTIFACT="$(python3 - "$ROOT/database/algocredito_baseline.json" <<'PY'
import json,sys
artifact=json.load(open(sys.argv[1]))['artifact']
assert artifact.startswith('algocredito_baseline_v') and artifact.endswith('.backup') and '/' not in artifact
print(artifact)
PY
)"
app_baseline_artifact_verified "$ROOT/database" "$ARTIFACT"
pg_restore --exit-on-error --no-owner --no-privileges --dbname="$ADMIN" "$ROOT/database/$ARTIFACT"
run -v app_role=closing_runtime -f "$ROOT/deployment/scripts/lib/runtime-privileges.sql" >/dev/null
export CLOSING_TEST_URL="postgresql://closing_runtime@127.0.0.1:$PORT/algocredito_test"
export DATABASE_URL="$CLOSING_TEST_URL" CLOSING_TEST_ADMIN_URL="$ADMIN" CLOSING_TEST_DISPOSABLE=1
export DOTENV_CONFIG_PATH=/dev/null NODE_ENV=test JWT_SECRET=closing-isolated-runtime-test-only-0001
node --import tsx --test test/helpers/operational-closing-runtime.ts
