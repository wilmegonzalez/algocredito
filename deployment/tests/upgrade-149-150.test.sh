#!/usr/bin/env bash
# Desacople de la bandeja y el outbox (150) en un clúster PostgreSQL desechable.
#
# Restaura el baseline v149, siembra dos empresas con eventos, avisos y
# entregas push, comprueba que el preflight rechaza un aviso que apunta a un
# evento de otra empresa, aplica 150 dos veces (repetible) con su verify y
# compara antes y después: mismos datos, misma estructura salvo la columna y
# la clave autorizadas. Con el rol runtime real (no dueño, sin SUPERUSER ni
# BYPASSRLS) purgar un evento deja su aviso sin evento, sin tocar las entregas
# ni la otra empresa, y el runtime sigue sin poder cambiar la estructura.
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
# shellcheck source=../scripts/lib/migration-policy.sh
source "$ROOT/deployment/scripts/lib/migration-policy.sh"
for tool in initdb pg_ctl createdb pg_restore psql sha256sum uuidgen; do
  command -v "$tool" >/dev/null || { echo "BLOQUEADO: falta $tool"; exit 1; }
done
WORK="$(mktemp -d /tmp/algocredito-ntf150.XXXXXX)"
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
app_baseline_artifact_verified "$ROOT/database" algocredito_baseline_v149.backup
pg_restore --exit-on-error --no-owner --no-privileges --dbname="$URL" "$ROOT/database/algocredito_baseline_v149.backup"

TENANT_A=11111111-1111-4111-8111-111111111150
TENANT_B=11111111-1111-4111-8111-111111111250
USER_A=22222222-2222-4222-8222-222222222150
USER_B=22222222-2222-4222-8222-222222222250
OLD_A=33333333-3333-4333-8333-333333333150
PENDING_A=33333333-3333-4333-8333-333333333250
OLD_B=33333333-3333-4333-8333-333333333350
run <<SQL
INSERT INTO organizations (id, name, slug, currency, timezone) VALUES
 ('$TENANT_A','Avisos A 150','avisos-a-150','DOP','America/Santo_Domingo'),
 ('$TENANT_B','Avisos B 150','avisos-b-150','DOP','America/Santo_Domingo');
INSERT INTO users (id, name, username, email, password_hash) VALUES
 ('$USER_A','Gestora A','ntf150a','ntf150a@example.test','integration-test'),
 ('$USER_B','Gestor B','ntf150b','ntf150b@example.test','integration-test');
INSERT INTO roles (id, tenant_id, code, name, permissions, is_system, is_owner) VALUES
 ('99999999-9999-4999-8999-999999999150','$TENANT_A','OWNER','Propietario',ARRAY['*']::text[],true,true),
 ('99999999-9999-4999-8999-999999999250','$TENANT_B','OWNER','Propietario',ARRAY['*']::text[],true,true);
INSERT INTO memberships (tenant_id, user_id, role, role_id) VALUES
 ('$TENANT_A','$USER_A','OWNER','99999999-9999-4999-8999-999999999150'),
 ('$TENANT_B','$USER_B','OWNER','99999999-9999-4999-8999-999999999250');
-- Un evento procesado viejo con aviso, uno pendiente con aviso y su entrega
-- push pendiente, y lo mismo en la otra empresa.
INSERT INTO notification_outbox (id, tenant_id, event_type, aggregate_type, title, body, deduplication_key,
  status, attempts, processed_at, created_at) VALUES
 ('$OLD_A','$TENANT_A','OPERATIONAL_ALERT','retention','Viejo','x','ntf150-old-a','PROCESSED',1,
   now() - interval '200 days', now() - interval '200 days'),
 ('$PENDING_A','$TENANT_A','OPERATIONAL_ALERT','retention','Pendiente','x','ntf150-pending-a','PENDING',0,NULL,now()),
 ('$OLD_B','$TENANT_B','OPERATIONAL_ALERT','retention','Viejo','x','ntf150-old-b','PROCESSED',1,
   now() - interval '200 days', now() - interval '200 days');
INSERT INTO notifications (tenant_id, recipient_user_id, outbox_id, event_type, title, body, created_at) VALUES
 ('$TENANT_A','$USER_A','$OLD_A','OPERATIONAL_ALERT','Aviso viejo A','Texto',now() - interval '200 days'),
 ('$TENANT_A','$USER_A','$PENDING_A','OPERATIONAL_ALERT','Aviso pendiente A','Texto',now()),
 ('$TENANT_B','$USER_B','$OLD_B','OPERATIONAL_ALERT','Aviso viejo B','Texto',now() - interval '200 days');
INSERT INTO auth_sessions (id,tenant_id,membership_id,user_id,auth_version,expires_at,key_thumbprint,public_jwk,
  refresh_family_id,current_refresh_token_hash,refresh_expires_at,dpop_nonce,client_type)
SELECT '44444444-4444-4444-8444-444444444150','$TENANT_A',id,'$USER_A',1,now() + interval '8 hours',repeat('a',64),
  '{}'::jsonb,'55555555-5555-4555-8555-555555555150',repeat('b',64),now() + interval '8 hours','n','mobile'
  FROM memberships WHERE tenant_id = '$TENANT_A';
INSERT INTO mobile_push_devices (id,tenant_id,user_id,auth_session_id,platform,token_hash,token_ciphertext)
VALUES ('66666666-6666-4666-8666-666666666150','$TENANT_A','$USER_A','44444444-4444-4444-8444-444444444150',
  'ANDROID',repeat('c',64),'cifrado');
INSERT INTO notification_push_deliveries (tenant_id, notification_id, device_id, status, attempts)
SELECT '$TENANT_A', id, '66666666-6666-4666-8666-666666666150', 'PENDING', 0
  FROM notifications WHERE outbox_id IN ('$OLD_A','$PENDING_A');
SQL

# El preflight rechaza un aviso que apunta a un evento de otra empresa.
run -c "INSERT INTO notifications (id, tenant_id, recipient_user_id, outbox_id, event_type, title, body)
  VALUES ('77777777-7777-4777-8777-777777777150','$TENANT_B','$USER_B','$OLD_A','OPERATIONAL_ALERT','Ajeno','x')"
if run -f "$ROOT/database/algocredito_preflight_150_notification_outbox_detach.sql" >/dev/null 2>"$WORK/err"; then
  echo 'FALLO: el preflight aceptó una referencia entre empresas'; exit 1
fi
grep -q 'evento ajeno' "$WORK/err" || { cat "$WORK/err"; echo 'FALLO: rechazo inesperado del preflight'; exit 1; }
run -c "DELETE FROM notifications WHERE id = '77777777-7777-4777-8777-777777777150'"

structure() {
  run -Atc "SELECT md5(string_agg(item, '|' ORDER BY item)) FROM (
    SELECT format('col:%s.%s:%s:%s', table_name, column_name, data_type, is_nullable) AS item
      FROM information_schema.columns WHERE table_schema='public'
       AND NOT (table_name = 'notifications' AND column_name = 'outbox_id')
    UNION ALL SELECT format('con:%s:%s', conrelid::regclass, pg_get_constraintdef(oid))
      FROM pg_constraint WHERE connamespace='public'::regnamespace AND conname <> 'notifications_outbox_id_fkey'
    UNION ALL SELECT format('idx:%s', indexdef) FROM pg_indexes WHERE schemaname='public'
    UNION ALL SELECT format('pol:%s.%s:%s:%s:%s', tablename, policyname, cmd, qual, with_check) FROM pg_policies WHERE schemaname='public'
    UNION ALL SELECT format('rls:%s:%s:%s', relname, relrowsecurity, relforcerowsecurity) FROM pg_class
     WHERE relnamespace='public'::regnamespace AND relkind='r'
    UNION ALL SELECT format('trg:%s:%s', tgrelid::regclass, tgname) FROM pg_trigger WHERE NOT tgisinternal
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
[[ "$(run -Atc "SELECT confdeltype FROM pg_constraint WHERE conname = 'notifications_outbox_id_fkey'")" == r ]] \
  || { echo 'FALLO: el punto de partida no es la clave RESTRICT'; exit 1; }
run -f "$ROOT/database/algocredito_preflight_150_notification_outbox_detach.sql"
for attempt in 1 2; do
  run -f "$ROOT/database/algocredito_upgrade_150_notification_outbox_detach.sql"
  run -f "$ROOT/database/algocredito_verify_150_notification_outbox_detach.sql"
  run -f "$ROOT/database/algocredito_preflight_150_notification_outbox_detach.sql"
done
[[ "$(structure)" == "$BEFORE_STRUCTURE" ]] || { echo 'FALLO: 150 alteró otra estructura'; exit 1; }
[[ "$(data)" == "$BEFORE_DATA" ]] || { echo 'FALLO: 150 modificó datos'; exit 1; }
[[ "$(run -Atc "SELECT count(*) FROM schema_migrations WHERE version = 150")" == 1 ]] \
  || { echo 'FALLO: 150 no quedó registrada una sola vez'; exit 1; }

run -c 'CREATE ROLE ntf_runtime LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE'
run -v app_role=ntf_runtime -f "$ROOT/deployment/scripts/lib/runtime-privileges.sql" >/dev/null
as_runtime() { run -Atc "BEGIN; SET LOCAL ROLE ntf_runtime; SELECT set_config('app.tenant_id','$1',true); $2; COMMIT;"; }
# Purgar el evento viejo como runtime: el aviso queda sin evento y su entrega sigue.
as_runtime "$TENANT_A" "DELETE FROM notification_outbox WHERE id = '$OLD_A'" >/dev/null
STATE="$(run -Atc "SELECT count(*) FILTER (WHERE outbox_id IS NULL) || ':' || count(*)
  FROM notifications WHERE tenant_id = '$TENANT_A'")"
[[ "$STATE" == "1:2" ]] || { echo "FALLO: avisos de A tras la purga: $STATE"; exit 1; }
[[ "$(run -Atc "SELECT count(*) FROM notification_push_deliveries WHERE status = 'PENDING'")" == 2 ]] \
  || { echo 'FALLO: la purga del evento tocó las entregas push'; exit 1; }
[[ "$(run -Atc "SELECT outbox_id = '$OLD_B' FROM notifications WHERE tenant_id = '$TENANT_B'")" == t ]] \
  || { echo 'FALLO: la otra empresa cambió'; exit 1; }
# El runtime no ve la otra empresa ni puede borrar su evento.
[[ "$(as_runtime "$TENANT_A" "DELETE FROM notification_outbox WHERE id = '$OLD_B' RETURNING id" | grep -c "$OLD_B" || true)" == 0 ]] \
  || { echo 'FALLO: el runtime borró un evento de otra empresa'; exit 1; }
[[ "$(run -Atc "SELECT count(*) FROM notification_outbox WHERE id = '$OLD_B'")" == 1 ]] \
  || { echo 'FALLO: el evento de B desapareció'; exit 1; }
# El runtime no puede deshacer el cambio ni tocar la estructura.
if as_runtime "$TENANT_A" "ALTER TABLE notifications ALTER COLUMN outbox_id SET NOT NULL" >/dev/null 2>"$WORK/err"; then
  echo 'FALLO: el runtime pudo cambiar la estructura'; exit 1
fi
grep -q 'must be owner' "$WORK/err" || { cat "$WORK/err"; echo 'FALLO: rechazo DDL inesperado'; exit 1; }
# Los avisos nuevos siguen naciendo con su evento y su unicidad.
if run -c "INSERT INTO notifications (tenant_id, recipient_user_id, outbox_id, event_type, title, body)
  VALUES ('$TENANT_A','$USER_A','$PENDING_A','OPERATIONAL_ALERT','Duplicado','x')" >/dev/null 2>&1; then
  echo 'FALLO: se aceptó un segundo aviso para el mismo evento y destinatario'; exit 1
fi
echo 'PASS: upgrade 149 → 150, preflight entre empresas, repetibilidad, datos y estructura intactos, runtime sin privilegios nuevos y SET NULL sin tocar push ni otra empresa'
