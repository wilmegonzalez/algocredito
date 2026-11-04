#!/usr/bin/env bash
# Clúster desechable: 185 original con datos → 186 oficial, repetición, privilegios y restauración.
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
source "$ROOT/deployment/scripts/lib/migration-policy.sh"
WORK="$(mktemp -d /tmp/ac-comm186.XXXXXX)";chmod 700 "$WORK"
PORT="$((60500+RANDOM%400))"
trap 'pg_ctl -D "$WORK/pg" stop -m immediate >/dev/null 2>&1 || true;rm -rf "$WORK"' EXIT
export PGGSSENCMODE=disable PGCONNECT_TIMEOUT=5
initdb -D "$WORK/pg" --auth=trust --no-locale -E UTF8 >/dev/null
pg_ctl -D "$WORK/pg" -o "-F -p $PORT -h 127.0.0.1 -k $WORK" -l "$WORK/pg.log" -w start >/dev/null
createdb -h127.0.0.1 -p "$PORT" comm186_upgrade_test
export DATABASE_URL="postgresql://$(id -un)@127.0.0.1:$PORT/comm186_upgrade_test"
app_baseline_artifact_verified "$ROOT/database" algocredito_baseline_v185.backup
pg_restore --exit-on-error --no-owner --no-privileges -d "$DATABASE_URL" "$ROOT/database/algocredito_baseline_v185.backup"
export DOTENV_CONFIG_PATH=/dev/null NODE_ENV=test APP_TEST_DISPOSABLE_DATABASE=1 APP_TEST_DATABASE_URL="$DATABASE_URL" APP_TEST_USE_TCP=1
export JWT_SECRET=operational-isolated-tests-never-production-0001
cd "$ROOT/backend"
TENANT="$(node --import tsx test/fixtures/client-communications-upgrade.ts | tail -1)"
psql "$DATABASE_URL" -Xq -v ON_ERROR_STOP=1 -c 'CREATE ROLE comm_runtime LOGIN NOSUPERUSER NOBYPASSRLS' -c 'GRANT CONNECT ON DATABASE comm186_upgrade_test TO comm_runtime'
hashes() { psql "$DATABASE_URL" -XAtq -v ON_ERROR_STOP=1 <<'SQL'
SELECT table_name||':'||(xpath('/row/h/text()',query_to_xml(format(
  'SELECT coalesce(md5(string_agg(t::text,chr(10) ORDER BY t::text)),''-'') AS h FROM %I t',table_name),false,true,'')))[1]::text
  FROM information_schema.tables
 WHERE table_schema='public' AND table_type='BASE TABLE'
   AND table_name NOT IN ('schema_migrations','client_communication_rules','client_communication_preferences','client_communications','notification_event_settings','notification_outbox')
 ORDER BY 1;
SQL
}
hashes > "$WORK/before.txt"
# Código nuevo sobre 185: el worker se detiene sin escribir ni fallar.
node --import tsx test/fixtures/client-communications-upgrade.ts worker-before-upgrade > "$WORK/worker.log" 2>&1
grep -q "falta aplicar la migración 186" "$WORK/worker.log"
[[ "$(wc -l < "$WORK/before.txt")" -gt 250 ]] || { echo 'FAIL: inventario incompleto'; exit 1; }
bash "$ROOT/database/migrate-local.sh" > "$WORK/migrate.log"
hashes > "$WORK/after.txt"
diff "$WORK/before.txt" "$WORK/after.txt" || { echo 'FAIL: cambió un dato anterior'; exit 1; }
q() { psql "$DATABASE_URL" -XAtq -v ON_ERROR_STOP=1 -c "$1"; }
[[ "$(q 'SELECT max(version) FROM schema_migrations')" == 186 ]]
[[ "$(q "SELECT enabled FROM client_communication_rules WHERE tenant_id='$TENANT' AND event_code='PAYMENT_RECEIPT'")" == t ]]
[[ "$(q "SELECT count(*) FROM notification_event_settings WHERE tenant_id='$TENANT' AND audiences @> '[{\"type\":\"CLIENT_EMAIL\"}]'")" == 0 ]]
[[ "$(q "SELECT count(*) FROM notification_event_settings WHERE tenant_id='$TENANT' AND event_type='PAYMENT_RECEIVED' AND audiences @> '[{\"type\":\"OWNER\"}]'")" == 1 ]]
[[ "$(q "SELECT status FROM notification_outbox WHERE tenant_id='$TENANT' AND aggregate_type='client_payment_email'")" == PROCESSED ]]
[[ "$(q 'SELECT count(*) FROM client_communications')" == 0 ]]
# Repetición literal del SQL, sin cambios.
RULES="$(q 'SELECT md5(string_agg(c::text,chr(10))) FROM client_communication_rules c')"
psql "$DATABASE_URL" -Xq -v ON_ERROR_STOP=1 -f "$ROOT/database/algocredito_upgrade_186_client_communications.sql"
psql "$DATABASE_URL" -Xq -v ON_ERROR_STOP=1 -f "$ROOT/database/algocredito_verify_186_client_communications.sql"
[[ "$RULES" == "$(q 'SELECT md5(string_agg(c::text,chr(10))) FROM client_communication_rules c')" ]]
# Preflight: otra pasada sobre 186 se rechaza.
if psql "$DATABASE_URL" -Xq -v ON_ERROR_STOP=1 -f "$ROOT/database/algocredito_preflight_186_client_communications.sql" 2>/dev/null; then echo 'FAIL: preflight sobre 186'; exit 1; fi
# Privilegios reales del runtime: sin borrar historial, con RLS y sin saltarse la guarda.
psql "$DATABASE_URL" -Xq -v ON_ERROR_STOP=1 -v app_role=comm_runtime -f "$ROOT/deployment/scripts/lib/runtime-privileges.sql" > "$WORK/runtime.log"
RUNTIME="postgresql://comm_runtime@127.0.0.1:$PORT/comm186_upgrade_test"
rt() { psql "$RUNTIME" -XAtq -v ON_ERROR_STOP=1 -c "$1"; }
[[ "$(q "SELECT has_table_privilege('comm_runtime','client_communications','DELETE')")" == f ]]
[[ "$(q "SELECT has_table_privilege('comm_runtime','client_communication_rules','DELETE')")" == f ]]
[[ "$(q "SELECT has_table_privilege('comm_runtime','client_communications','INSERT')")" == t ]]
[[ "$(rt 'SELECT count(*) FROM client_communication_rules')" == 0 ]] || { echo 'FAIL: RLS sin empresa'; exit 1; }
if rt "INSERT INTO client_communication_rules(tenant_id,event_code) VALUES('$TENANT','PAYMENT_VOIDED')" 2>/dev/null; then echo 'FAIL: RLS de escritura'; exit 1; fi
# Restauración con todo lo anterior intacto.
pg_dump -Fc --no-owner --no-privileges "$DATABASE_URL" > "$WORK/post.backup"
createdb -h127.0.0.1 -p "$PORT" comm186_restore_test
export DATABASE_URL="postgresql://$(id -un)@127.0.0.1:$PORT/comm186_restore_test"
pg_restore --exit-on-error --no-owner --no-privileges -d "$DATABASE_URL" "$WORK/post.backup"
psql "$DATABASE_URL" -Xq -v ON_ERROR_STOP=1 -f "$ROOT/database/algocredito_verify_186_client_communications.sql"
hashes > "$WORK/restored.txt"
diff "$WORK/before.txt" "$WORK/restored.txt" || { echo 'FAIL: restauración distinta'; exit 1; }
echo "PASS: 185 original → 186 oficial, $(wc -l < "$WORK/before.txt" | tr -d ' ') tablas anteriores idénticas, destinatario provisional convertido, repetición, runtime/RLS y restauración."
