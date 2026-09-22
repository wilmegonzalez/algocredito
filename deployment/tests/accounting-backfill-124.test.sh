#!/usr/bin/env bash
#
# La migración 124 sobre datos anteriores a ella, aplicada como en producción,
# y sus guardas frente al rol runtime de producción (sin SUPERUSER, sin
# BYPASSRLS, sin ser dueño del esquema).
#
# Un clúster temporal restaura el baseline v123 con el dueño del esquema
# separado del rol de la aplicación (como install.sh), se siembra una empresa
# con el estado que dejaba el código anterior a la 120 —un cobro asentado
# entero contra la cartera aunque parte era interés y mora—, un traslado de
# préstamo entre sucursales sin hecho contable y una empresa sin usuarios con
# un período cerrado sin rastro, y se aplican en orden las migraciones desde
# la 124. Después se comprueba:
#
#   - el cobro histórico recibe su reclasificación formal (Dr cartera 10 /
#     Cr interés 8 / Cr mora 2) sin tocar el asiento original;
#   - el traslado recibe su hecho (cartera baja en la sucursal anterior y sube
#     en la nueva) y la cartera cuadra por sucursal y en total;
#   - el cierre formal del período pasa por la función de la base y deja su
#     rastro; el rol runtime no puede fijar el estado, fingir el testigo,
#     escribir el rastro, insertar un hecho sin origen ni cambiar un asiento;
#   - la verificación 124 detecta al tenant sin usuarios con el período sin
#     rastro y falla; corregido, pasa;
#   - repetir la última migración no duplica nada; RLS forzada intacta.
set -Eeuo pipefail

TEST_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd -- "$TEST_DIR/../.." && pwd)"
DATABASE_DIR="$REPO_ROOT/outputs/algocredito-database"

fail() { printf 'FALLO backfill 124: %s\n' "$*" >&2; exit 1; }
info() { printf '[backfill-124] %s\n' "$*"; }

for tool in initdb pg_ctl createdb psql pg_restore sha256sum; do
  command -v "$tool" >/dev/null || { info "OMITIDA: falta $tool en esta máquina."; exit 0; }
done
BASELINE="$DATABASE_DIR/algocredito_baseline_v123.backup"
[[ -f "$BASELINE" ]] || fail "falta $BASELINE."
[[ "$(sha256sum "$BASELINE" | cut -d' ' -f1)" == "$(cut -d' ' -f1 "$BASELINE.sha256")" ]] \
  || fail "checksum del baseline v123 inválido."

WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/algocredito-bf124.XXXXXX")"
SOCKET="$(mktemp -d /tmp/acbf124.XXXXXX)"
CLUSTER="$WORK_DIR/pg"; PORT="$((55000 + RANDOM % 900))"
cleanup() { if [[ -n "${KEEP_BF124:-}" ]]; then echo "KEEP: $MIGRATOR_URL"; return; fi; pg_ctl -D "$CLUSTER" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK_DIR" "$SOCKET"; }
trap cleanup EXIT INT TERM
initdb -D "$CLUSTER" -U postgres --auth=trust --no-locale >/dev/null 2>&1 || fail "no se pudo inicializar el clúster."
pg_ctl -D "$CLUSTER" -o "-F -p $PORT -k $SOCKET" -l "$WORK_DIR/postgres.log" -w start >/dev/null \
  || fail "no se pudo arrancar el clúster."
ADMIN="postgresql://postgres@localhost:$PORT/postgres?host=$SOCKET"
psql "$ADMIN" -X -v ON_ERROR_STOP=1 -Atqc "CREATE ROLE app_migrator LOGIN NOSUPERUSER NOBYPASSRLS" >/dev/null
psql "$ADMIN" -X -v ON_ERROR_STOP=1 -Atqc "CREATE ROLE app_runtime LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE" >/dev/null
psql "$ADMIN" -X -v ON_ERROR_STOP=1 -Atqc "CREATE DATABASE app_bf124 OWNER app_migrator" >/dev/null
MIGRATOR_URL="postgresql://app_migrator@localhost:$PORT/app_bf124?host=$SOCKET"
RUNTIME_URL="postgresql://app_runtime@localhost:$PORT/app_bf124?host=$SOCKET"
export PGOPTIONS='-c client_min_messages=warning'
PSQL=(psql "$MIGRATOR_URL" -X -v ON_ERROR_STOP=1 -P pager=off)
RUNTIME=(psql "$RUNTIME_URL" -X -P pager=off)
pg_restore --exit-on-error --single-transaction --no-owner --no-privileges --dbname="$MIGRATOR_URL" "$BASELINE" \
  || fail "el baseline v123 no se pudo restaurar."
[[ "$("${PSQL[@]}" -Atqc 'SELECT max(version) FROM schema_migrations')" == "123" ]] || fail "el baseline no está en 123."

# Privilegios del rol de la aplicación, como los deja migrate.sh (antes de la
# 124 no había exclusiones).
"${PSQL[@]}" -q <<SQL || fail "no se pudieron conceder los privilegios runtime."
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT CONNECT ON DATABASE app_bf124 TO app_runtime;
GRANT USAGE ON SCHEMA public TO app_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO app_runtime;
GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA public TO app_runtime;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO app_runtime;
SQL

# ---------------------------------------------------------------------------
# Datos "anteriores a la 124".
# ---------------------------------------------------------------------------
TENANT=11111111-1111-4111-8111-111111111124
OWNER=22222222-2222-4222-8222-222222222124
ROLE=44444444-4444-4444-8444-444444444124
POLICY=55555555-5555-4555-8555-555555555124
CLIENT=66666666-6666-4666-8666-666666666124
LOAN=77777777-7777-4777-8777-777777777124
PAYMENT=88888888-8888-4888-8888-888888888124
DISBURSEMENT=88888888-8888-4888-8888-888888888125
TRANSFER=99999999-9999-4999-8999-999999999124
ACC_VAULT=aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaa124
ACC_CASHIER=aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaa125
ACC_BANK=aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaa126
ACC_RECEIVABLE=aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaa127
ACC_INTEREST=aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaa128
ACC_LATE=aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaa129
ACC_CHARGES=aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaa130
EV_PAYMENT=bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbb124
EN_PAYMENT=bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbb125
EV_DISB=bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbb126
EN_DISB=bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbb127
NORTH=cccccccc-cccc-4ccc-8ccc-ccccccccc124
# Empresa sin usuarios con un período cerrado sin rastro (defecto sembrado).
GHOST=dddddddd-dddd-4ddd-8ddd-ddddddddd124
GHOST_USER=dddddddd-dddd-4ddd-8ddd-ddddddddd125

"${PSQL[@]}" -q <<SQL || fail "no se pudo sembrar la empresa."
BEGIN;
SELECT set_config('app.tenant_id', '$TENANT', false);
INSERT INTO organizations (id, name, slug, currency, timezone, cash_module_enabled) VALUES ('$TENANT', 'Backfill 124', 'backfill-124', 'DOP', 'America/Santo_Domingo', false);
INSERT INTO users (id, name, email, username, password_hash) VALUES ('$OWNER', 'Propietario', 'owner-bf124@example.test', 'owner-bf124', 'x');
INSERT INTO roles (id, tenant_id, code, name, permissions, is_system, is_owner) VALUES ('$ROLE', '$TENANT', 'OWNER', 'Propietario', ARRAY['*']::text[], true, true);
INSERT INTO memberships (tenant_id, user_id, role, role_id) VALUES ('$TENANT', '$OWNER', 'OWNER', '$ROLE');
INSERT INTO tenant_policy_versions (id, tenant_id, version, config, config_hash, change_reason) VALUES ('$POLICY', '$TENANT', 1, '{}'::jsonb, repeat('0', 64), 'Política de prueba');
UPDATE organizations SET current_policy_version_id = '$POLICY' WHERE id = '$TENANT';
UPDATE branches SET currency = 'DOP' WHERE tenant_id = '$TENANT' AND is_main;
INSERT INTO branches (id, tenant_id, code, name, status, is_main, timezone, created_by, currency)
VALUES ('$NORTH', '$TENANT', 'NORTE', 'Norte', 'ACTIVE', false, 'America/Santo_Domingo', '$OWNER', 'DOP');
INSERT INTO accounting_chart_of_accounts (id, tenant_id, code, name, account_type, normal_balance, created_by, controlled_by) VALUES
  ('$ACC_VAULT', '$TENANT', '1100', 'Efectivo en bóveda', 'ASSET', 'DEBIT', '$OWNER', 'CASH'),
  ('$ACC_CASHIER', '$TENANT', '1105', 'Efectivo en caja', 'ASSET', 'DEBIT', '$OWNER', 'CASH'),
  ('$ACC_BANK', '$TENANT', '1120', 'Bancos', 'ASSET', 'DEBIT', '$OWNER', 'BANK'),
  ('$ACC_RECEIVABLE', '$TENANT', '1200', 'Cartera', 'ASSET', 'DEBIT', '$OWNER', 'LOANS'),
  ('$ACC_INTEREST', '$TENANT', '4100', 'Ingresos por interés', 'INCOME', 'CREDIT', '$OWNER', NULL),
  ('$ACC_LATE', '$TENANT', '4200', 'Ingresos por mora', 'INCOME', 'CREDIT', '$OWNER', NULL),
  ('$ACC_CHARGES', '$TENANT', '4300', 'Ingresos por cargos', 'INCOME', 'CREDIT', '$OWNER', NULL);
INSERT INTO accounting_account_roles (tenant_id, branch_id, role_code, currency, account_id, change_reason, created_by) VALUES
  ('$TENANT', NULL, 'LOAN_PRINCIPAL_RECEIVABLE', 'DOP', '$ACC_RECEIVABLE', 'Semilla', '$OWNER'),
  ('$TENANT', NULL, 'INTEREST_INCOME', 'DOP', '$ACC_INTEREST', 'Semilla', '$OWNER'),
  ('$TENANT', NULL, 'LATE_FEE_INCOME', 'DOP', '$ACC_LATE', 'Semilla', '$OWNER'),
  ('$TENANT', NULL, 'OTHER_CHARGE_INCOME', 'DOP', '$ACC_CHARGES', 'Semilla', '$OWNER'),
  ('$TENANT', NULL, 'PAYMENT_CASH_CONTROL', 'DOP', '$ACC_CASHIER', 'Semilla', '$OWNER'),
  ('$TENANT', NULL, 'PAYMENT_BANK_CONTROL', 'DOP', '$ACC_BANK', 'Semilla', '$OWNER'),
  ('$TENANT', NULL, 'VAULT_CASH_CONTROL', 'DOP', '$ACC_VAULT', 'Semilla', '$OWNER'),
  ('$TENANT', NULL, 'CASHIER_CASH_CONTROL', 'DOP', '$ACC_CASHIER', 'Semilla', '$OWNER');
INSERT INTO accounting_periods (tenant_id, period_start, period_end, status)
VALUES ('$TENANT', date_trunc('month', CURRENT_DATE)::date, (date_trunc('month', CURRENT_DATE) + interval '1 month' - interval '1 day')::date, 'OPEN');
INSERT INTO clients (id, tenant_id, first_name, last_name, phone, created_by, reviewed_by, reviewed_at, approval_status, status, policy_version_id, policy_snapshot, origin_branch_id, servicing_branch_id)
VALUES ('$CLIENT', '$TENANT', 'Luis', 'Mejía', '8095550124', '$OWNER', '$OWNER', CURRENT_TIMESTAMP, 'APPROVED', 'ACTIVE', '$POLICY', '{}', (SELECT id FROM branches WHERE tenant_id = '$TENANT' AND is_main LIMIT 1), (SELECT id FROM branches WHERE tenant_id = '$TENANT' AND is_main LIMIT 1));
INSERT INTO loans (id, tenant_id, client_id, loan_number, principal, annual_interest_rate, installment_count, frequency, disbursement_date, first_payment_date, planned_first_payment_date, total_interest, total_payable, status, created_by, currency, policy_version_id, policy_snapshot, product_snapshot, origin_branch_id, servicing_branch_id)
VALUES ('$LOAN', '$TENANT', '$CLIENT', 'BF-124', 1000, 12, 2, 'MONTHLY', CURRENT_DATE, CURRENT_DATE + 30, CURRENT_DATE + 30, 16, 1016, 'ACTIVE', '$OWNER', 'DOP', '$POLICY', '{}', '{}', (SELECT id FROM branches WHERE tenant_id = '$TENANT' AND is_main LIMIT 1), (SELECT id FROM branches WHERE tenant_id = '$TENANT' AND is_main LIMIT 1));
INSERT INTO loan_disbursements (id, tenant_id, loan_id, idempotency_key, request_hash, operational_date, disbursed_by, method, amount, currency, branch_id)
VALUES ('$DISBURSEMENT', '$TENANT', '$LOAN', gen_random_uuid(), repeat('b', 64), CURRENT_DATE, '$OWNER', 'TRANSFER', 1000, 'DOP', (SELECT id FROM branches WHERE tenant_id = '$TENANT' AND is_main LIMIT 1));
INSERT INTO payments (id, tenant_id, loan_id, receipt_number, currency, amount, payment_date, method, payment_type, received_by, status, operational_date, balance_before, balance_after, recorded_by, collection_branch_id, collection_branch_source, payment_channel, cash_link_status, synchronized_at)
VALUES ('$PAYMENT', '$TENANT', '$LOAN', 'BF-124-0001', 'DOP', 110, CURRENT_TIMESTAMP, 'TRANSFER', 'INSTALLMENT', '$OWNER', 'CONFIRMED', CURRENT_DATE, 1016, 906, '$OWNER', (SELECT id FROM branches WHERE tenant_id = '$TENANT' AND is_main LIMIT 1), 'LOAN_SERVICING_BRANCH', 'BANK', 'DIRECT_OWNER', CURRENT_TIMESTAMP);
INSERT INTO payment_allocations (tenant_id, payment_id, installment_number_snapshot, amount, principal_amount, interest_amount, late_fee_amount, charges_amount, other_amount)
VALUES ('$TENANT', '$PAYMENT', 1, 110, 100, 8, 2, 0, 0);
-- Desembolso asentado como siempre; cobro asentado ENTERO contra la cartera (forma anterior a la 120).
INSERT INTO accounting_events (id, tenant_id, branch_id, operation_type, source_type, source_id, business_date, currency, amount, description, status, idempotency_key, created_by)
VALUES ('$EV_DISB', '$TENANT', (SELECT id FROM branches WHERE tenant_id = '$TENANT' AND is_main LIMIT 1), 'LOAN_DISBURSEMENT', 'loan_disbursement', '$DISBURSEMENT', CURRENT_DATE, 'DOP', 1000, 'Desembolso', 'PENDING', 'LOAN_DISBURSEMENT:loan_disbursement:$DISBURSEMENT', '$OWNER'),
       ('$EV_PAYMENT', '$TENANT', (SELECT id FROM branches WHERE tenant_id = '$TENANT' AND is_main LIMIT 1), 'LOAN_PAYMENT_BANK', 'payment', '$PAYMENT', CURRENT_DATE, 'DOP', 110, 'Cobro anterior a la 120', 'PENDING', 'LOAN_PAYMENT_BANK:payment:$PAYMENT', '$OWNER');
INSERT INTO accounting_journal_entries (id, tenant_id, branch_id, entry_kind, operation_type, source_type, source_id, currency, operational_date, period_id, amount, description, idempotency_key, created_by, event_id)
VALUES ('$EN_DISB', '$TENANT', (SELECT id FROM branches WHERE tenant_id = '$TENANT' AND is_main LIMIT 1), 'POSTING', 'LOAN_DISBURSEMENT', 'loan_disbursement', '$DISBURSEMENT', 'DOP', CURRENT_DATE, (SELECT id FROM accounting_periods WHERE tenant_id = '$TENANT'), 1000, 'Desembolso', 'LOAN_DISBURSEMENT:loan_disbursement:$DISBURSEMENT', '$OWNER', '$EV_DISB'),
       ('$EN_PAYMENT', '$TENANT', (SELECT id FROM branches WHERE tenant_id = '$TENANT' AND is_main LIMIT 1), 'POSTING', 'LOAN_PAYMENT_BANK', 'payment', '$PAYMENT', 'DOP', CURRENT_DATE, (SELECT id FROM accounting_periods WHERE tenant_id = '$TENANT'), 110, 'Cobro anterior a la 120', 'LOAN_PAYMENT_BANK:payment:$PAYMENT', '$OWNER', '$EV_PAYMENT');
INSERT INTO accounting_journal_lines (tenant_id, entry_id, account_id, direction, amount, branch_id)
SELECT '$TENANT'::uuid, l.entry_id::uuid, l.account_id::uuid, l.direction, l.amount, b.id
  FROM (VALUES ('$EN_DISB', '$ACC_RECEIVABLE', 'DEBIT', 1000), ('$EN_DISB', '$ACC_BANK', 'CREDIT', 1000),
               ('$EN_PAYMENT', '$ACC_BANK', 'DEBIT', 110), ('$EN_PAYMENT', '$ACC_RECEIVABLE', 'CREDIT', 110)) AS l (entry_id, account_id, direction, amount)
  CROSS JOIN (SELECT id FROM branches WHERE tenant_id = '$TENANT' AND is_main LIMIT 1) b;
UPDATE accounting_events SET status = 'POSTED', journal_entry_id = '$EN_DISB', posted_at = CURRENT_TIMESTAMP WHERE id = '$EV_DISB';
UPDATE accounting_events SET status = 'POSTED', journal_entry_id = '$EN_PAYMENT', posted_at = CURRENT_TIMESTAMP WHERE id = '$EV_PAYMENT';
-- Traslado del préstamo a Norte sin hecho contable (forma anterior a la 124).
INSERT INTO loan_branch_transfers (id, tenant_id, loan_id, previous_branch_id, new_branch_id, effective_date, reason, transferred_by)
VALUES ('$TRANSFER', '$TENANT', '$LOAN', (SELECT id FROM branches WHERE tenant_id = '$TENANT' AND is_main LIMIT 1), '$NORTH', CURRENT_DATE, 'Cliente se mudó', '$OWNER');
UPDATE loans SET servicing_branch_id = '$NORTH' WHERE id = '$LOAN';
COMMIT;
-- Empresa sin usuarios: un período CLOSED sin rastro de transición.
BEGIN;
INSERT INTO organizations (id, name, slug, currency, timezone, cash_module_enabled) VALUES ('$GHOST', 'Sin usuarios', 'sin-usuarios-124', 'DOP', 'America/Santo_Domingo', false);
INSERT INTO users (id, name, email, username, password_hash) VALUES ('$GHOST_USER', 'Nadie', 'nobody-bf124@example.test', 'nobody-bf124', 'x');
SELECT set_config('app.tenant_id', '$GHOST', false);
INSERT INTO accounting_periods (tenant_id, period_start, period_end, status, closed_by, closed_at, closed_reason)
VALUES ('$GHOST', '2026-07-01', '2026-07-31', 'CLOSED', '$GHOST_USER', CURRENT_TIMESTAMP, 'cerrado sin rastro');
COMMIT;
SQL

query() { "${PSQL[@]}" -Atqc "SELECT set_config('app.tenant_id','$TENANT',false); $1" | tail -1; }
[[ "$(query "SELECT count(*) FROM accounting_journal_entries")" == "2" ]] || fail "la siembra debía tener dos asientos."

# ---------------------------------------------------------------------------
# Migraciones desde la 124, en orden, como migrate.sh.
# ---------------------------------------------------------------------------
apply_from_124() {
  for file in $(ls "$DATABASE_DIR" | sed -nE 's/^(algocredito_upgrade_([0-9]{3})_.*\.sql)$/\2 \1/p' | sort -n | awk '$1 >= 124 { print $2 }'); do
    "${PSQL[@]}" -q -f "$DATABASE_DIR/$file" >/dev/null 2>"$WORK_DIR/migration.err" \
      || { cat "$WORK_DIR/migration.err" >&2; fail "$file no se aplicó."; }
  done
}
apply_from_124
info "Migraciones desde la 124 aplicadas."

# H6: la reclasificación existe, está asentada y el original no cambió.
[[ "$(query "SELECT status || '|' || amount::text FROM accounting_events WHERE operation_type='LOAN_PAYMENT_RECLASSIFICATION' AND source_id='$PAYMENT'")" == "POSTED|10.00" ]] \
  || fail "el cobro histórico no recibió su reclasificación POSTED por 10."
[[ "$(query "SELECT string_agg(a.code || ':' || l.direction || ':' || l.amount::text, ',' ORDER BY l.direction DESC, a.code) FROM accounting_journal_lines l JOIN accounting_chart_of_accounts a ON a.id = l.account_id JOIN accounting_journal_entries e ON e.id = l.entry_id WHERE e.operation_type='LOAN_PAYMENT_RECLASSIFICATION' AND e.source_id='$PAYMENT'")" == "1200:DEBIT:10.00,4100:CREDIT:8.00,4200:CREDIT:2.00" ]] \
  || fail "la reclasificación no mueve solo la parte no capital hacia sus ingresos."
[[ "$(query "SELECT string_agg(a.code || ':' || l.direction || ':' || l.amount::text, ',' ORDER BY l.direction DESC, a.code) FROM accounting_journal_lines l JOIN accounting_chart_of_accounts a ON a.id = l.account_id WHERE l.entry_id='$EN_PAYMENT'")" == "1120:DEBIT:110.00,1200:CREDIT:110.00" ]] \
  || fail "el asiento histórico fue alterado."
# H2: el traslado tiene su hecho y la cartera cuadra por sucursal.
[[ "$(query "SELECT status || '|' || amount::text FROM accounting_events WHERE source_type='loan_branch_transfer' AND source_id='$TRANSFER'")" == "POSTED|900.00" ]] \
  || fail "el traslado no recibió su hecho POSTED por el capital vivo (900)."
[[ "$(query "SELECT string_agg(b.code || ':' || l.direction || ':' || l.amount::text, ',' ORDER BY l.direction DESC) FROM accounting_journal_lines l JOIN branches b ON b.id = l.branch_id JOIN accounting_journal_entries e ON e.id = l.entry_id WHERE e.source_type='loan_branch_transfer'")" == "NORTE:DEBIT:900.00,PRINCIPAL:CREDIT:900.00" ]] \
  || fail "el traslado no baja la cartera en la sucursal anterior y la sube en la nueva."
[[ "$(query "SELECT coalesce(sum(CASE WHEN l.direction='DEBIT' THEN l.amount ELSE -l.amount END),0)::text FROM accounting_journal_lines l WHERE l.account_id='$ACC_RECEIVABLE' AND l.branch_id='$NORTH'")" == "900.00" ]] \
  || fail "la cartera de Norte en el mayor no es 900."
[[ "$(query "SELECT coalesce(sum(CASE WHEN l.direction='DEBIT' THEN l.amount ELSE -l.amount END),0)::text FROM accounting_journal_lines l WHERE l.account_id='$ACC_RECEIVABLE' AND l.branch_id<>'$NORTH'")" == "0.00" ]] \
  || fail "la cartera de la sucursal anterior en el mayor no quedó en cero."
# Cierre formal por la base: sin bloqueadores, con rastro.
[[ "$(query "SELECT accounting_period_blockers_124('$TENANT', (SELECT id FROM accounting_periods WHERE tenant_id='$TENANT'))::text")" == "[]" ]] \
  || fail "quedaron bloqueadores tras el relleno: $(query "SELECT accounting_period_blockers_124('$TENANT', (SELECT id FROM accounting_periods WHERE tenant_id='$TENANT'))::text")"
PERIOD="$(query "SELECT id FROM accounting_periods WHERE tenant_id='$TENANT'")"
[[ "$(query "SELECT (accounting_period_close_124('$TENANT','$PERIOD','$OWNER','Cierre de prueba')->>'closed')")" == "true" ]] \
  || fail "el cierre formal no cerró."
[[ "$(query "SELECT string_agg(previous_status || '→' || next_status, ',' ORDER BY created_at) FROM accounting_period_transitions WHERE period_id='$PERIOD'")" == "OPEN→CLOSING,CLOSING→CLOSED" ]] \
  || fail "el cierre no dejó su rastro."
info "Hechos completados: reclasificación 10 (8+2), traslado 900 por sucursal, cierre con rastro."

# ---------------------------------------------------------------------------
# El rol runtime frente a las guardas (H4, H5, M5, M7).
# ---------------------------------------------------------------------------
# Los privilegios como los deja migrate.sh después de migrar: concesión
# genérica y las exclusiones de la 124.
"${PSQL[@]}" -q <<SQL || fail "no se pudieron renovar los privilegios runtime."
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO app_runtime;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO app_runtime;
REVOKE UPDATE, DELETE ON accounting_periods FROM app_runtime;
REVOKE INSERT, UPDATE, DELETE ON accounting_period_transitions FROM app_runtime;
REVOKE EXECUTE ON FUNCTION accounting_period_transition_124(uuid, uuid, varchar, uuid, varchar, jsonb) FROM app_runtime;
SQL
runtime_rejects() {
  local expected="$1" sql="$2" output
  output="$("${RUNTIME[@]}" -Atqc "SELECT set_config('app.tenant_id','$TENANT',false); $sql" 2>&1 || true)"
  grep -qE "$expected" <<<"$output" || fail "el rol runtime debía recibir $expected y recibió: $output"
}
runtime_rejects "ACCOUNTING_PERIOD_WORKFLOW_REQUIRED|permission denied" "UPDATE accounting_periods SET status='REOPENED', reopened_at=now(), reopened_by='$OWNER', reopened_reason='token manual', reopen_count=1, closed_by=NULL, closed_at=NULL, closed_reason=NULL WHERE id='$PERIOD'"
runtime_rejects "ACCOUNTING_PERIOD_WORKFLOW_REQUIRED|permission denied" "SELECT set_config('app.accounting_period_workflow','accounting_period_transition_122',true); UPDATE accounting_periods SET status='REOPENED', reopened_at=now(), reopened_by='$OWNER', reopened_reason='token manual', reopen_count=1, closed_by=NULL, closed_at=NULL, closed_reason=NULL WHERE id='$PERIOD'"
runtime_rejects "ACCOUNTING_PERIOD_WORKFLOW_REQUIRED|permission denied" "INSERT INTO accounting_period_transitions (tenant_id, period_id, previous_status, next_status, actor_id, reason) VALUES ('$TENANT','$PERIOD','CLOSED','REOPENED','$OWNER','falsa')"
runtime_rejects "ACCOUNTING_PERIOD_WORKFLOW_REQUIRED|permission denied" "SELECT accounting_period_transition_124('$TENANT','$PERIOD','REOPENED','$OWNER','directa','{}'::jsonb)"
runtime_rejects "ACCOUNTING_PERIOD_WORKFLOW_REQUIRED|permission denied" "CREATE FUNCTION pg_temp.accounting_period_close_124() RETURNS void AS \$f\$ BEGIN PERFORM accounting_period_transition_124('$TENANT','$PERIOD','REOPENED','$OWNER','suplantada','{}'::jsonb); END \$f\$ LANGUAGE plpgsql; SELECT pg_temp.accounting_period_close_124()"
runtime_rejects "ACCOUNTING_SOURCE_NOT_FOUND" "INSERT INTO accounting_events (tenant_id, branch_id, operation_type, source_type, source_id, business_date, currency, amount, description, status, idempotency_key, created_by) VALUES ('$TENANT','$NORTH','LOAN_PAYMENT','payment',gen_random_uuid(),CURRENT_DATE,'DOP',777,'fabricado','PENDING','X:'||gen_random_uuid()::text,'$OWNER')"
runtime_rejects "ACCOUNTING_ENTRY_IMMUTABLE" "UPDATE accounting_journal_entries SET created_at = created_at - interval '1 day' WHERE id='$EN_PAYMENT'"
runtime_rejects "ACCOUNTING_ENTRY_REVERSAL_REQUIRED" "UPDATE accounting_journal_entries SET status='REVERSED', reversed_by_entry_id='$EN_DISB' WHERE id='$EN_PAYMENT'"
runtime_rejects "ACCOUNTING_CONFIGURATION_IMMUTABLE" "UPDATE accounting_account_roles SET account_id='$ACC_INTEREST' WHERE role_code='LOAN_PRINCIPAL_RECEIVABLE'"
runtime_rejects "ACCOUNTING_CONFIGURATION_CANNOT_BE_DELETED" "DELETE FROM accounting_account_roles WHERE tenant_id='$TENANT'"
# La reapertura formal sí funciona para el runtime, con motivo y rastro.
[[ "$("${RUNTIME[@]}" -Atqc "SELECT set_config('app.tenant_id','$TENANT',false); SELECT accounting_period_reopen_124('$TENANT','$PERIOD','$OWNER','Reapertura de prueba')" | tail -1)" == "REOPENED" ]] \
  || fail "la reapertura formal no funcionó para el runtime."
[[ "$(query "SELECT count(*) FROM accounting_period_transitions WHERE period_id='$PERIOD'")" == "3" ]] || fail "la reapertura no dejó rastro."
info "Guardas: el runtime no fija estados, testigos, rastro, orígenes falsos ni edita asientos o configuración."

# ---------------------------------------------------------------------------
# Verify 124 con la empresa sin usuarios defectuosa: falla; corregida, pasa.
# ---------------------------------------------------------------------------
verify124="$(ls "$DATABASE_DIR"/algocredito_verify_124_*.sql | head -1)"
if output="$("${PSQL[@]}" -c "SET default_transaction_read_only = on" -f "$verify124" 2>&1)"; then
  fail "verify 124 debía fallar con un período cerrado sin rastro en una empresa sin usuarios."
fi
grep -q "sin rastro de transición" <<<"$output" || { printf '%s\n' "$output" | tail -3 >&2; fail "verify 124 falló por otro motivo."; }
# La corrección administrativa: el período pasa por el flujo formal.
"${PSQL[@]}" -q -c "SELECT set_config('app.tenant_id','$GHOST',false); SELECT accounting_period_reopen_124('$GHOST', (SELECT id FROM accounting_periods WHERE tenant_id='$GHOST'), '$GHOST_USER', 'Reapertura administrativa para dejar rastro')" >/dev/null \
  || fail "no se pudo reabrir el período de la empresa sin usuarios."
for version in 120 121 122 123 124; do
  for verification in "$DATABASE_DIR"/algocredito_verify_"$version"_*.sql; do
    [[ -f "$verification" ]] || continue
    output="$("${PSQL[@]}" -c "SET default_transaction_read_only = on" -f "$verification" 2>&1)" \
      || { printf '%s\n' "$output" | tail -5 >&2; fail "$(basename "$verification") terminó con error."; }
    grep -qE '(FALTA|FALLO|PENDIENTE):' <<<"$output" && { grep -E '(FALTA|FALLO|PENDIENTE):' <<<"$output" >&2; fail "$(basename "$verification") no pasó."; }
  done
done
info "Verificaciones 120–124 en solo lectura como migrador (sin BYPASSRLS): pasan y ven a todas las empresas."

# Repetir la última migración no duplica nada; RLS forzada intacta.
latest="$(ls "$DATABASE_DIR" | sed -nE 's/^(algocredito_upgrade_[0-9]{3}_.*\.sql)$/\1/p' | sort | tail -1)"
"${PSQL[@]}" -q -f "$DATABASE_DIR/$latest" >/dev/null 2>"$WORK_DIR/migration.err" \
  || { cat "$WORK_DIR/migration.err" >&2; fail "$latest no se re-aplicó."; }
[[ "$(query "SELECT count(*) FROM accounting_events")" == "4" ]] || fail "repetir la migración duplicó hechos."
relaxed="$("${PSQL[@]}" -Atqc "SELECT coalesce(string_agg(relname, ','), '') FROM pg_class WHERE relname IN ('accounting_events','accounting_event_components','accounting_journal_entries','accounting_journal_lines','accounting_periods','accounting_period_transitions','accounting_account_roles','accounting_operation_mappings','accounting_chart_of_accounts','payments','loans','loan_branch_transfers') AND NOT (relrowsecurity AND relforcerowsecurity)")"
[[ -z "$relaxed" ]] || fail "RLS no forzada tras migrar en: $relaxed"
info "OK: la 124 completa la historia sobre un baseline v123 real, las guardas resisten al runtime y las verificaciones pasan."
