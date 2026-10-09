#!/usr/bin/env bash
# Segregación de funciones duradera (148) en un clúster PostgreSQL desechable.
#
# Restaura el baseline v147, siembra un préstamo con su historia de ediciones
# en la bitácora y otro al que le falta una revisión, aplica 148 dos veces
# (repetible), comprueba que las tablas existentes no cambian, que el relleno
# reproduce lo auditado sin inventar lo que falta, y que con el rol runtime
# real la constancia es de solo añadir y una solicitud de reverso no se borra.
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
# shellcheck source=../scripts/lib/migration-policy.sh
source "$ROOT/deployment/scripts/lib/migration-policy.sh"
for tool in initdb pg_ctl createdb pg_restore psql sha256sum; do
  command -v "$tool" >/dev/null || { echo "BLOQUEADO: falta $tool"; exit 1; }
done
WORK="$(mktemp -d /tmp/algocredito-sod148.XXXXXX)"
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
app_baseline_artifact_verified "$ROOT/database" algocredito_baseline_v147.backup
pg_restore --exit-on-error --no-owner --no-privileges --dbname="$URL" "$ROOT/database/algocredito_baseline_v147.backup"

TENANT=11111111-1111-4111-8111-111111111148
CREATOR=22222222-2222-4222-8222-222222222148
EDITOR=33333333-3333-4333-8333-333333333148
ADMIN_EDITOR=44444444-4444-4444-8444-444444444148
POLICY=55555555-5555-4555-8555-555555555148
CLIENT=66666666-6666-4666-8666-666666666148
COMPLETE=77777777-7777-4777-8777-777777777148
INCOMPLETE=88888888-8888-4888-8888-888888888148
run <<SQL
INSERT INTO organizations (id, name, slug, currency, timezone)
VALUES ('$TENANT','Segregación 148','sod-148','DOP','America/Santo_Domingo');
INSERT INTO users (id, name, username, email, password_hash) VALUES
 ('$CREATOR','Creadora','sod148a','sod148a@example.test','integration-test'),
 ('$EDITOR','Editor','sod148b','sod148b@example.test','integration-test'),
 ('$ADMIN_EDITOR','Administrativo','sod148c','sod148c@example.test','integration-test');
INSERT INTO roles (id, tenant_id, code, name, permissions, is_system, is_owner) VALUES
 ('99999999-9999-4999-8999-999999999148','$TENANT','OWNER','Propietario',ARRAY['*']::text[],true,true),
 ('99999999-9999-4999-8999-999999999248','$TENANT','OFICIAL','Oficial',ARRAY['loans.edit']::text[],false,false);
INSERT INTO memberships (tenant_id, user_id, role, role_id) VALUES
 ('$TENANT','$CREATOR','OWNER','99999999-9999-4999-8999-999999999148'),
 ('$TENANT','$EDITOR','CUSTOM','99999999-9999-4999-8999-999999999248'),
 ('$TENANT','$ADMIN_EDITOR','CUSTOM','99999999-9999-4999-8999-999999999248');
INSERT INTO tenant_policy_versions (id, tenant_id, version, config, config_hash, change_reason, created_by)
VALUES ('$POLICY','$TENANT',1,'{}'::jsonb,repeat('a',64),'Prueba','$CREATOR');
INSERT INTO clients (id, tenant_id, first_name, last_name, phone, created_by, status, approval_status,
  reviewed_by, reviewed_at, policy_version_id, policy_snapshot)
VALUES ('$CLIENT','$TENANT','Cliente','Histórico','8095550101','$CREATOR','ACTIVE','APPROVED',
  '$CREATOR',CURRENT_TIMESTAMP,'$POLICY','{}'::jsonb);
INSERT INTO loans (id, tenant_id, client_id, loan_number, currency, principal, annual_interest_rate,
  installment_count, frequency, planned_first_payment_date, total_interest, total_payable, status,
  created_by, policy_version_id, policy_snapshot, origin_branch_id, servicing_branch_id, terms_revision)
SELECT loan.id, '$TENANT', '$CLIENT', loan.number, 'DOP', 1000, 12, 2, 'MONTHLY', CURRENT_DATE + 30, 20, 1020,
       'PENDING_APPROVAL', '$CREATOR', '$POLICY', '{}'::jsonb, branch.id, branch.id, 3
  FROM (VALUES ('$COMPLETE'::uuid, 'PRE-2026-HIST000001'), ('$INCOMPLETE'::uuid, 'PRE-2026-HIST000002')) AS loan(id, number)
  CROSS JOIN LATERAL (SELECT id FROM branches WHERE tenant_id = '$TENANT' AND is_main) AS branch;
-- Historia en la bitácora: dos revisiones del primero (una sin marca de
-- cambio material, anterior a 148, y otra administrativa) y solo la tercera
-- del segundo; un evento sin actor no prueba nada.
INSERT INTO audit_logs (tenant_id, user_id, action, entity_type, entity_id, metadata) VALUES
 ('$TENANT','$EDITOR','LOAN_UPDATED','loan','$COMPLETE',
  '{"previous":{"status":"PENDING_APPROVAL"},"next":{"termsRevision":2},"approvalInvalidated":true}'),
 ('$TENANT','$ADMIN_EDITOR','LOAN_UPDATED','loan','$COMPLETE',
  '{"previous":{"status":"PENDING_APPROVAL"},"next":{"termsRevision":3},"sensitiveChanged":false}'),
 ('$TENANT','$EDITOR','LOAN_UPDATED','loan','$INCOMPLETE',
  '{"previous":{"status":"APPROVED_PENDING_DOCUMENTS"},"next":{"termsRevision":3},"sensitiveChanged":true}'),
 ('$TENANT',NULL,'LOAN_UPDATED','loan','$INCOMPLETE',
  '{"previous":{"status":"PENDING_APPROVAL"},"next":{"termsRevision":2}}');
SQL

run -c 'CREATE ROLE sod_runtime LOGIN NOSUPERUSER NOBYPASSRLS'
structure() {
  run -Atc "SELECT md5(string_agg(item, '|' ORDER BY item)) FROM (
    SELECT format('col:%s.%s:%s:%s', table_name, column_name, data_type, is_nullable) AS item
      FROM information_schema.columns WHERE table_schema='public'
       AND table_name NOT IN ('loan_term_edits','accounting_manual_reversal_requests')
    UNION ALL SELECT format('con:%s:%s', conrelid::regclass, pg_get_constraintdef(oid))
      FROM pg_constraint WHERE connamespace='public'::regnamespace
       AND conrelid::regclass::text NOT IN ('loan_term_edits','accounting_manual_reversal_requests')
    UNION ALL SELECT format('idx:%s', indexdef) FROM pg_indexes WHERE schemaname='public'
       AND tablename NOT IN ('loan_term_edits','accounting_manual_reversal_requests')
    UNION ALL SELECT format('pol:%s.%s:%s:%s', tablename, policyname, cmd, qual) FROM pg_policies WHERE schemaname='public'
       AND tablename NOT IN ('loan_term_edits','accounting_manual_reversal_requests')
    UNION ALL SELECT format('trg:%s:%s', tgrelid::regclass, tgname) FROM pg_trigger WHERE NOT tgisinternal
       AND tgrelid::regclass::text NOT IN ('loan_term_edits','accounting_manual_reversal_requests')
  ) items"
}
BEFORE="$(structure)"
run -f "$ROOT/database/algocredito_preflight_148_sod_controls.sql"
for attempt in 1 2; do
  run -f "$ROOT/database/algocredito_upgrade_148_sod_controls.sql"
  run -f "$ROOT/database/algocredito_verify_148_sod_controls.sql"
done
[[ "$(structure)" == "$BEFORE" ]] || { echo 'FALLO: 148 alteró la estructura existente'; exit 1; }

EDITS="$(run -Atc "SELECT string_agg(format('%s:%s:%s:%s:%s', loan_id = '$COMPLETE', terms_revision, edited_by, material, invalidated_approval), ',' ORDER BY loan_id = '$COMPLETE' DESC, terms_revision)
  FROM loan_term_edits WHERE tenant_id = '$TENANT'")"
EXPECTED="t:2:$EDITOR:t:f,t:3:$ADMIN_EDITOR:f:f,f:3:$EDITOR:t:t"
[[ "$EDITS" == "$EXPECTED" ]] || { echo "FALLO: relleno inesperado: $EDITS"; exit 1; }

run -v app_role=sod_runtime -f "$ROOT/deployment/scripts/lib/runtime-privileges.sql" >/dev/null
denied() {
  if run -c "BEGIN; SET LOCAL ROLE sod_runtime; SELECT set_config('app.tenant_id','$TENANT',true); $1; COMMIT;" >/dev/null 2>"$WORK/err"; then
    echo "FALLO: el rol runtime pudo ejecutar: $1"; exit 1
  fi
  grep -q 'permission denied' "$WORK/err" || { cat "$WORK/err"; echo "FALLO: rechazo inesperado: $1"; exit 1; }
}
denied "UPDATE loan_term_edits SET material = false WHERE tenant_id = '$TENANT'"
denied "DELETE FROM loan_term_edits WHERE tenant_id = '$TENANT'"
denied "TRUNCATE loan_term_edits"
denied "DELETE FROM accounting_manual_reversal_requests WHERE tenant_id = '$TENANT'"
run -c "BEGIN; SET LOCAL ROLE sod_runtime; SELECT set_config('app.tenant_id','$TENANT',true);
  INSERT INTO loan_term_edits (tenant_id, loan_id, terms_revision, edited_by, material)
  VALUES ('$TENANT','$INCOMPLETE',2,'$ADMIN_EDITOR',false); COMMIT;" >/dev/null
# Otra empresa no ve la constancia.
[[ "$(run -Atc "BEGIN; SET LOCAL ROLE sod_runtime; SELECT set_config('app.tenant_id','$(uuidgen | tr 'A-Z' 'a-z')',true);
  SELECT count(*) FROM loan_term_edits; COMMIT;" | tail -1)" == 0 ]] || { echo 'FALLO: constancia visible desde otra empresa'; exit 1; }
echo 'PASS: upgrade 147 → 148, repeatability, unchanged structure, audited backfill without invention and runtime append-only evidence'
