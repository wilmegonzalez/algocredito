#!/usr/bin/env bash
# Audit trail append-only upgrade (AUD-08.2) in a disposable PostgreSQL cluster only.
#
# Restores baseline v146, proves the runtime role could rewrite audit_logs
# (RED), applies 147 twice (repeatable), keeps every table, column, constraint,
# index, policy and trigger unchanged, reapplies the canonical runtime grants
# and proves, with the real runtime role, that audit_logs is append-only:
# INSERT works, UPDATE/DELETE/TRUNCATE are denied, and only the bounded owner
# functions purge expired events or erase the audit of a tombstoned client.
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
# shellcheck source=../scripts/lib/migration-policy.sh
source "$ROOT/deployment/scripts/lib/migration-policy.sh"
for tool in initdb pg_ctl createdb pg_restore psql sha256sum; do
  command -v "$tool" >/dev/null || { echo "BLOQUEADO: falta $tool"; exit 1; }
done
WORK="$(mktemp -d /tmp/algocredito-audit147.XXXXXX)"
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
app_baseline_artifact_verified "$ROOT/database" algocredito_baseline_v146.backup
pg_restore --exit-on-error --no-owner --no-privileges --dbname="$URL" "$ROOT/database/algocredito_baseline_v146.backup"

run -c 'CREATE ROLE audit_runtime LOGIN NOSUPERUSER NOBYPASSRLS'
run -v app_role=audit_runtime -f "$ROOT/deployment/scripts/lib/runtime-privileges.sql" >/dev/null
# RED: before 147 the ordinary runtime role can rewrite and delete audit events.
[[ "$(run -Atc "SELECT has_table_privilege('audit_runtime','audit_logs','UPDATE')
                    AND has_table_privilege('audit_runtime','audit_logs','DELETE')")" == t ]] \
  || { echo 'FALLO: el estado 146 debería conceder UPDATE/DELETE (RED esperado)'; exit 1; }

# Existing structure (tables, columns, constraints, indexes, policies, triggers).
structure() {
  run -Atc "SELECT md5(string_agg(item, '|' ORDER BY item)) FROM (
    SELECT format('col:%s.%s:%s:%s', table_name, column_name, data_type, is_nullable) AS item
      FROM information_schema.columns WHERE table_schema='public'
    UNION ALL SELECT format('con:%s:%s', conrelid::regclass, pg_get_constraintdef(oid))
      FROM pg_constraint WHERE connamespace='public'::regnamespace
    UNION ALL SELECT format('idx:%s', indexdef) FROM pg_indexes WHERE schemaname='public'
    UNION ALL SELECT format('pol:%s.%s:%s:%s', tablename, policyname, cmd, qual) FROM pg_policies WHERE schemaname='public'
    UNION ALL SELECT format('trg:%s:%s', tgrelid::regclass, tgname) FROM pg_trigger WHERE NOT tgisinternal
  ) items"
}
BEFORE="$(structure)"
run -f "$ROOT/database/algocredito_preflight_147_audit_append_only.sql"
for attempt in 1 2; do
  run -f "$ROOT/database/algocredito_upgrade_147_audit_append_only.sql"
  run -f "$ROOT/database/algocredito_verify_147_audit_append_only.sql"
done
[[ "$(structure)" == "$BEFORE" ]] || { echo 'FALLO: 147 alteró la estructura existente'; exit 1; }
run -v app_role=audit_runtime -f "$ROOT/deployment/scripts/lib/runtime-privileges.sql" >/dev/null

TENANT=11111111-1111-4111-8111-111111111147
USER_ID=22222222-2222-4222-8222-222222222147
CLIENT=33333333-3333-4333-8333-333333333147
run <<SQL
INSERT INTO organizations (id, name, slug, currency, timezone)
VALUES ('$TENANT','Auditoría 147','audit-147','DOP','America/Santo_Domingo');
INSERT INTO users (id, name, username, email, password_hash)
VALUES ('$USER_ID','Propietaria','audit147','audit147@example.test','integration-test');
INSERT INTO roles (id, tenant_id, code, name, permissions, is_system, is_owner)
VALUES ('44444444-4444-4444-8444-444444444147','$TENANT','OWNER','Propietario',ARRAY['*']::text[],true,true);
INSERT INTO memberships (tenant_id, user_id, role, role_id)
VALUES ('$TENANT','$USER_ID','OWNER','44444444-4444-4444-8444-444444444147');
INSERT INTO audit_logs (tenant_id, user_id, action, entity_type, entity_id, metadata, created_at) VALUES
 ('$TENANT','$USER_ID','LOGIN_SUCCESS','user','$USER_ID','{}',CURRENT_TIMESTAMP - interval '25 months'),
 ('$TENANT','$USER_ID','ROLE_UPDATED','role','$USER_ID','{}',CURRENT_TIMESTAMP - interval '23 months'),
 ('$TENANT','$USER_ID','ACCOUNTING_ENTRY_POSTED','accounting-entry','$USER_ID','{}',CURRENT_TIMESTAMP - interval '30 months'),
 ('$TENANT','$USER_ID','CLIENT_UPDATED','client','$CLIENT','{}',CURRENT_TIMESTAMP);
SQL

denied() {
  if run -c "BEGIN; SET LOCAL ROLE audit_runtime; SELECT set_config('app.tenant_id','$TENANT',true); $1; COMMIT;" >/dev/null 2>"$WORK/err"; then
    echo "FALLO: el rol runtime pudo ejecutar: $1"; exit 1
  fi
  grep -q 'permission denied' "$WORK/err" || { cat "$WORK/err"; echo "FALLO: rechazo inesperado: $1"; exit 1; }
}
denied "UPDATE audit_logs SET action='EDITED' WHERE tenant_id='$TENANT'"
denied "DELETE FROM audit_logs WHERE tenant_id='$TENANT'"
denied "TRUNCATE audit_logs"

run <<SQL
BEGIN;
SET LOCAL ROLE audit_runtime;
SELECT set_config('app.tenant_id','$TENANT',true);
DO \$\$
DECLARE purged int; erased int;
BEGIN
  IF (SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname=current_user) THEN
    RAISE EXCEPTION 'FALLO: el rol runtime no puede saltarse RLS';
  END IF;
  INSERT INTO audit_logs (tenant_id, user_id, action, entity_type, entity_id, metadata)
  VALUES ('$TENANT','$USER_ID','LOGOUT','user','$USER_ID','{}');
  purged := audit_purge_expired_147('$TENANT');
  IF purged <> 1 THEN RAISE EXCEPTION 'FALLO: la purga debía borrar solo el evento de 25 meses (borró %)', purged; END IF;
  IF EXISTS (SELECT 1 FROM audit_logs WHERE tenant_id='$TENANT' AND action='LOGIN_SUCCESS')
     OR (SELECT count(*) FROM audit_logs WHERE tenant_id='$TENANT'
          AND action IN ('ROLE_UPDATED','ACCOUNTING_ENTRY_POSTED','LOGOUT')) <> 3 THEN
    RAISE EXCEPTION 'FALLO: debía purgarse solo el evento vencido; vigente, contable e insertado se conservan';
  END IF;
  BEGIN
    PERFORM audit_erase_client_147('$CLIENT');
    RAISE EXCEPTION 'FALLO: borró auditoría de cliente sin lápida';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE '%AUDIT_ERASURE_REQUIRES_TOMBSTONE%' THEN RAISE; END IF;
  END;
  INSERT INTO client_lifecycle_tombstones (tenant_id, client_id, operation, performed_by, reason)
  VALUES ('$TENANT','$CLIENT','ANONYMIZED','$USER_ID','Solicitud de supresión verificada');
  erased := audit_erase_client_147('$CLIENT');
  IF erased <> 1 THEN RAISE EXCEPTION 'FALLO: con lápida debía borrar la auditoría del cliente'; END IF;
END \$\$;
COMMIT;
SQL
[[ "$(run -Atc "SELECT has_function_privilege('public','audit_purge_expired_147(uuid)','EXECUTE')
                    OR has_function_privilege('public','audit_erase_client_147(uuid)','EXECUTE')")" == f ]] \
  || { echo 'FALLO: PUBLIC no debe ejecutar las funciones de mantenimiento'; exit 1; }
echo 'PASS: upgrade 146 → 147, repeatability, unchanged structure and append-only audit_logs for the runtime role'
