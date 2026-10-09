#!/usr/bin/env bash
# Poda segura de la bandeja (151) en un clúster PostgreSQL desechable.
#
# Restaura el baseline v150, siembra una bandeja por encima del límite con un
# aviso cuya entrega push sigue pendiente y comprueba con el rol runtime real
# (no dueño, sin SUPERUSER ni BYPASSRLS) que la función original lo borraba.
# Aplica 151 dos veces con preflight y verify, compara datos y estructura,
# reaplica los privilegios canónicos y comprueba que PUBLIC ya no ejecuta la
# función, que el runtime sí, que la entrega pendiente sobrevive, que otra
# empresa no se toca y que el preflight rechaza una definición ajena.
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
# shellcheck source=../scripts/lib/migration-policy.sh
source "$ROOT/deployment/scripts/lib/migration-policy.sh"
for tool in initdb pg_ctl createdb pg_restore psql sha256sum; do
  command -v "$tool" >/dev/null || { echo "BLOQUEADO: falta $tool"; exit 1; }
done
WORK="$(mktemp -d /tmp/algocredito-ntf151.XXXXXX)"
PORT="$((57000 + RANDOM % 1000))"
cleanup() { pg_ctl -D "$WORK/pg" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"; }
trap cleanup EXIT
mkdir -p "$WORK/socket"
export PGGSSENCMODE=disable PGCONNECT_TIMEOUT=5
initdb -D "$WORK/pg" --auth=trust --no-locale >/dev/null
pg_ctl -D "$WORK/pg" -o "-F -p $PORT -h 127.0.0.1 -k $WORK/socket" -l "$WORK/pg.log" -w start >/dev/null
createdb -h "$WORK/socket" -p "$PORT" algocredito_test
URL="postgresql://$(id -un)@localhost:$PORT/algocredito_test?host=$WORK/socket"
run() { psql "$URL" -Xq -v ON_ERROR_STOP=1 "$@"; }
app_baseline_artifact_verified "$ROOT/database" algocredito_baseline_v150.backup
pg_restore --exit-on-error --no-owner --no-privileges --dbname="$URL" "$ROOT/database/algocredito_baseline_v150.backup"

TENANT_A=11111111-1111-4111-8111-111111111151
TENANT_B=11111111-1111-4111-8111-111111111251
USER_A=22222222-2222-4222-8222-222222222151
USER_B=22222222-2222-4222-8222-222222222251
seed() {
run <<SQL
DELETE FROM notification_push_deliveries; DELETE FROM notifications; DELETE FROM notification_outbox;
-- Cuatro avisos de A: tres recientes y el más viejo con su push pendiente.
WITH events AS (
  INSERT INTO notification_outbox (tenant_id, event_type, aggregate_type, title, body, deduplication_key, status, processed_at)
  SELECT '$TENANT_A','OPERATIONAL_ALERT','prune','E','x','ntf151-' || n || '-' || md5(random()::text),'PROCESSED',now()
    FROM generate_series(1, 4) n RETURNING id, deduplication_key)
INSERT INTO notifications (tenant_id, recipient_user_id, outbox_id, event_type, title, body, created_at)
SELECT '$TENANT_A','$USER_A',id,'OPERATIONAL_ALERT','Aviso','x',
       now() - make_interval(days => split_part(deduplication_key,'-',2)::int) FROM events;
INSERT INTO notification_push_deliveries (tenant_id, notification_id, device_id, status, attempts)
SELECT '$TENANT_A', id, '66666666-6666-4666-8666-666666666151', 'PENDING', 0
  FROM notifications WHERE tenant_id = '$TENANT_A' ORDER BY created_at LIMIT 1;
WITH event AS (
  INSERT INTO notification_outbox (tenant_id, event_type, aggregate_type, title, body, deduplication_key, status, processed_at)
  VALUES ('$TENANT_B','OPERATIONAL_ALERT','prune','E','x','ntf151-b','PROCESSED',now()) RETURNING id)
INSERT INTO notifications (tenant_id, recipient_user_id, outbox_id, event_type, title, body)
SELECT '$TENANT_B','$USER_B',id,'OPERATIONAL_ALERT','Aviso B','x' FROM event;
SQL
}
run <<SQL
INSERT INTO organizations (id, name, slug, currency, timezone) VALUES
 ('$TENANT_A','Poda A 151','poda-a-151','DOP','America/Santo_Domingo'),
 ('$TENANT_B','Poda B 151','poda-b-151','DOP','America/Santo_Domingo');
INSERT INTO users (id, name, username, email, password_hash) VALUES
 ('$USER_A','Gestora A','ntf151a','ntf151a@example.test','integration-test'),
 ('$USER_B','Gestor B','ntf151b','ntf151b@example.test','integration-test');
INSERT INTO roles (id, tenant_id, code, name, permissions, is_system, is_owner) VALUES
 ('99999999-9999-4999-8999-999999999151','$TENANT_A','OWNER','Propietario',ARRAY['*']::text[],true,true),
 ('99999999-9999-4999-8999-999999999251','$TENANT_B','OWNER','Propietario',ARRAY['*']::text[],true,true);
INSERT INTO memberships (tenant_id, user_id, role, role_id) VALUES
 ('$TENANT_A','$USER_A','OWNER','99999999-9999-4999-8999-999999999151'),
 ('$TENANT_B','$USER_B','OWNER','99999999-9999-4999-8999-999999999251');
INSERT INTO auth_sessions (id,tenant_id,membership_id,user_id,auth_version,expires_at,key_thumbprint,public_jwk,
  refresh_family_id,current_refresh_token_hash,refresh_expires_at,dpop_nonce,client_type)
SELECT '44444444-4444-4444-8444-444444444151','$TENANT_A',id,'$USER_A',1,now() + interval '8 hours',repeat('a',64),
  '{}'::jsonb,'55555555-5555-4555-8555-555555555151',repeat('b',64),now() + interval '8 hours','n','mobile'
  FROM memberships WHERE tenant_id = '$TENANT_A';
INSERT INTO mobile_push_devices (id,tenant_id,user_id,auth_session_id,platform,token_hash,token_ciphertext)
VALUES ('66666666-6666-4666-8666-666666666151','$TENANT_A','$USER_A','44444444-4444-4444-8444-444444444151',
  'ANDROID',repeat('c',64),'cifrado');
SQL
run -c 'CREATE ROLE ntf_runtime LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE'
run -v app_role=ntf_runtime -f "$ROOT/deployment/scripts/lib/runtime-privileges.sql" >/dev/null
as_runtime() { run -Atc "BEGIN; SET LOCAL ROLE ntf_runtime; SELECT set_config('app.tenant_id','$1',true); $2; COMMIT;" | tail -1; }
pending() { run -Atc "SELECT count(*) FROM notification_push_deliveries WHERE status = 'PENDING'"; }

# RED: la función original, desde el runtime, borra el aviso con push pendiente.
seed
as_runtime "$TENANT_A" "SELECT prune_notifications_075('$TENANT_A','$USER_A',3)" >/dev/null
[[ "$(pending)" == 0 ]] || { echo 'FALLO: el punto de partida no reproduce la pérdida'; exit 1; }

seed
structure() {
  run -Atc "SELECT md5(string_agg(item, '|' ORDER BY item)) FROM (
    SELECT format('col:%s.%s:%s:%s', table_name, column_name, data_type, is_nullable) AS item
      FROM information_schema.columns WHERE table_schema='public'
    UNION ALL SELECT format('con:%s:%s', conrelid::regclass, pg_get_constraintdef(oid))
      FROM pg_constraint WHERE connamespace='public'::regnamespace
    UNION ALL SELECT format('idx:%s', indexdef) FROM pg_indexes WHERE schemaname='public'
    UNION ALL SELECT format('pol:%s.%s:%s:%s:%s', tablename, policyname, cmd, qual, with_check) FROM pg_policies WHERE schemaname='public'
    UNION ALL SELECT format('fn:%s:%s', oid::regprocedure, md5(prosrc)) FROM pg_proc
     WHERE pronamespace='public'::regnamespace AND proname <> 'prune_notifications_075'
  ) items"
}
data() {
  run -Atc "SELECT md5(string_agg(row_text, '|' ORDER BY row_text)) FROM (
    SELECT 'o:' || to_jsonb(o)::text AS row_text FROM notification_outbox o
    UNION ALL SELECT 'n:' || to_jsonb(n)::text FROM notifications n
    UNION ALL SELECT 'p:' || to_jsonb(p)::text FROM notification_push_deliveries p) rows"
}
BEFORE_STRUCTURE="$(structure)"
BEFORE_DATA="$(data)"
run -f "$ROOT/database/algocredito_preflight_151_notification_prune_push_safe.sql"
for attempt in 1 2; do
  run -f "$ROOT/database/algocredito_upgrade_151_notification_prune_push_safe.sql"
  run -f "$ROOT/database/algocredito_verify_151_notification_prune_push_safe.sql"
  run -f "$ROOT/database/algocredito_preflight_151_notification_prune_push_safe.sql"
done
[[ "$(structure)" == "$BEFORE_STRUCTURE" ]] || { echo 'FALLO: 151 alteró otra estructura'; exit 1; }
[[ "$(data)" == "$BEFORE_DATA" ]] || { echo 'FALLO: 151 modificó datos'; exit 1; }
run -v app_role=ntf_runtime -f "$ROOT/deployment/scripts/lib/runtime-privileges.sql" >/dev/null
PRIVS="$(run -Atc "SELECT has_function_privilege('public','prune_notifications_075(uuid,uuid,integer)','EXECUTE')
  || ':' || has_function_privilege('ntf_runtime','prune_notifications_075(uuid,uuid,integer)','EXECUTE')")"
[[ "$PRIVS" == "false:true" ]] || { echo "FALLO: EXECUTE inesperado (PUBLIC:runtime) $PRIVS"; exit 1; }
REMOVED="$(as_runtime "$TENANT_A" "SELECT prune_notifications_075('$TENANT_A','$USER_A',3)")"
[[ "$REMOVED" == 0 ]] || { echo "FALLO: la poda segura borró $REMOVED"; exit 1; }
[[ "$(pending)" == 1 ]] || { echo 'FALLO: la entrega pendiente se perdió'; exit 1; }
# Ya terminal, la poda ordinaria lo libera.
run -c "UPDATE notification_push_deliveries SET status = 'SKIPPED', last_error = 'DELIVERY_EXPIRED'"
[[ "$(as_runtime "$TENANT_A" "SELECT prune_notifications_075('$TENANT_A','$USER_A',3)")" == 1 ]] \
  || { echo 'FALLO: un aviso con push terminal no volvió a la poda'; exit 1; }
# El contexto de A no poda la bandeja de B.
[[ "$(as_runtime "$TENANT_A" "SELECT prune_notifications_075('$TENANT_B','$USER_B',0)")" == 0 ]] \
  || { echo 'FALLO: se podó otra empresa'; exit 1; }
[[ "$(run -Atc "SELECT count(*) FROM notifications WHERE tenant_id = '$TENANT_B'")" == 1 ]] || { echo 'FALLO: B cambió'; exit 1; }
# El preflight no sobrescribe una definición cambiada por otra tarea.
run -c "CREATE OR REPLACE FUNCTION prune_notifications_075(target_tenant_id uuid, target_user_id uuid, keep_count integer DEFAULT 100)
  RETURNS integer LANGUAGE plpgsql AS \$\$ BEGIN RETURN 0; END \$\$"
if run -f "$ROOT/database/algocredito_preflight_151_notification_prune_push_safe.sql" >/dev/null 2>"$WORK/err"; then
  echo 'FALLO: el preflight aceptó una definición ajena'; exit 1
fi
grep -q 'no es la definición esperada' "$WORK/err" || { cat "$WORK/err"; echo 'FALLO: rechazo inesperado'; exit 1; }
echo 'PASS: upgrade 150 → 151, RED reproducido con el runtime, repetibilidad, datos y estructura intactos, sin EXECUTE para PUBLIC, entrega pendiente conservada, otra empresa intacta y preflight que no sobrescribe'
