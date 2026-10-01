#!/usr/bin/env bash
#
# La migración 129 frente al rol runtime de producción, con el dueño del
# esquema separado de la aplicación.
#
#   C1  Una regularización de saldo histórico inventada tapaba un faltante
#       físico real: la base no comprobaba que existiera histórico elegible en
#       esa empresa, sucursal, moneda y custodia, y el bloqueador partía del
#       histórico, así que un reconocimiento sin histórico no tenía fila desde
#       la que aparecer. Aquí se reproduce el ataque exacto de la auditoría
#       —bóveda física 36,000 contra 40,000 en el mayor— y se comprueba que
#       PostgreSQL lo rechaza, que no nace ni hecho ni asiento y que el
#       faltante sigue a la vista.
#
#   H1  Un hecho insertado a mano ocupaba el cupo de un tramo de un traspaso y
#       el índice impedía después crear el legítimo; cancelarlo no lo liberaba.
#       Aquí se comprueban los tramos contra el estado real del traspaso y que
#       un hecho cancelado devuelve el cupo.
#
# Todo con SQL crudo del rol runtime: no basta con los servicios.
set -Eeuo pipefail

TEST_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd -- "$TEST_DIR/../.." && pwd)"
DATABASE_DIR="$REPO_ROOT/database"

fail() { printf 'FALLO legacy/tramos 129: %s\n' "$*" >&2; exit 1; }
info() { printf '[legacy-tramos-129] %s\n' "$*"; }

for tool in initdb pg_ctl psql pg_restore sha256sum; do
  command -v "$tool" >/dev/null || { info "OMITIDA: falta $tool en esta máquina."; exit 0; }
done
BASELINE="$DATABASE_DIR/algocredito_baseline_v128.backup"
[[ -f "$BASELINE" ]] || fail "falta $BASELINE."
[[ "$(sha256sum "$BASELINE" | cut -d' ' -f1)" == "$(cut -d' ' -f1 "$BASELINE.sha256")" ]] \
  || fail "checksum del baseline v128 inválido."

WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/algocredito-lg129.XXXXXX")"
SOCKET="$(mktemp -d /tmp/aclg129.XXXXXX)"
CLUSTER="$WORK_DIR/pg"; PORT="$((55000 + RANDOM % 900))"
cleanup() { if [[ -n "${KEEP_LG129:-}" ]]; then echo "KEEP: $MIGRATOR_URL"; return; fi; pg_ctl -D "$CLUSTER" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK_DIR" "$SOCKET"; }
trap cleanup EXIT INT TERM
initdb -D "$CLUSTER" -U postgres --auth=trust --no-locale >/dev/null 2>&1 || fail "no se pudo inicializar el clúster."
pg_ctl -D "$CLUSTER" -o "-F -p $PORT -k $SOCKET" -l "$WORK_DIR/postgres.log" -w start >/dev/null \
  || fail "no se pudo arrancar el clúster."
ADMIN="postgresql://postgres@localhost:$PORT/postgres?host=$SOCKET"
psql "$ADMIN" -X -v ON_ERROR_STOP=1 -Atqc "CREATE ROLE app_migrator LOGIN NOSUPERUSER NOBYPASSRLS" >/dev/null
psql "$ADMIN" -X -v ON_ERROR_STOP=1 -Atqc "CREATE ROLE app_runtime LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE" >/dev/null
psql "$ADMIN" -X -v ON_ERROR_STOP=1 -Atqc "CREATE DATABASE app_lg129 OWNER app_migrator" >/dev/null
MIGRATOR_URL="postgresql://app_migrator@localhost:$PORT/app_lg129?host=$SOCKET"
RUNTIME_URL="postgresql://app_runtime@localhost:$PORT/app_lg129?host=$SOCKET"
export PGOPTIONS='-c client_min_messages=warning'
PSQL=(psql "$MIGRATOR_URL" -X -v ON_ERROR_STOP=1 -P pager=off)
RUNTIME=(psql "$RUNTIME_URL" -X -P pager=off)
pg_restore --exit-on-error --single-transaction --no-owner --no-privileges --dbname="$MIGRATOR_URL" "$BASELINE" \
  || fail "el baseline v128 no se pudo restaurar."
[[ "$("${PSQL[@]}" -Atqc 'SELECT max(version) FROM schema_migrations')" == "128" ]] || fail "el baseline no está en 127."

"${PSQL[@]}" -q 2>/dev/null <<SQL || fail "no se pudieron conceder los privilegios runtime."
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT CONNECT ON DATABASE app_lg129 TO app_runtime;
GRANT USAGE ON SCHEMA public TO app_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO app_runtime;
GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA public TO app_runtime;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO app_runtime;
REVOKE UPDATE, DELETE ON accounting_periods FROM app_runtime;
REVOKE INSERT, UPDATE, DELETE ON accounting_period_transitions FROM app_runtime;
REVOKE EXECUTE ON FUNCTION accounting_period_transition_124(uuid, uuid, varchar, uuid, varchar, jsonb) FROM app_runtime;
SQL


TENANT=11111111-1111-4111-8111-111111111129
OWNER=22222222-2222-4222-8222-222222222129
ROLE=44444444-4444-4444-8444-444444444129
POLICY=55555555-5555-4555-8555-555555555129
CLIENT=66666666-6666-4666-8666-666666666129
LOAN=77777777-7777-4777-8777-777777777129
PAYMENT=88888888-8888-4888-8888-888888888129
NORTH=cccccccc-cccc-4ccc-8ccc-ccccccccc129
VAULT_MAIN=cccccccc-cccc-4ccc-8ccc-ccccccccc130
VAULT_NORTH=cccccccc-cccc-4ccc-8ccc-ccccccccc131
TRANSFER=99999999-9999-4999-8999-999999999129
ACC_VAULT=aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaa140
ACC_CASHIER=aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaa141
ACC_OFFICER=aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaa142
ACC_RECEIVABLE=aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaa143
ACC_BANK=aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaa144
ACC_INTEREST=aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaa145
ACC_LATE=aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaa146
ACC_CHARGES=aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaa147
ACC_TRANSIT=aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaa148
ACC_LEGACY=aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaa149
EV_PAYMENT=bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbb140
EN_PAYMENT=bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbb141
EV_VAULT=bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbb142
EN_VAULT=bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbb143
VAULT_MOVE=bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbb144

"${PSQL[@]}" -q <<SQL || fail "no se pudo sembrar la empresa."
BEGIN;
SELECT set_config('app.tenant_id', '$TENANT', false);
INSERT INTO organizations (id, name, slug, currency, timezone, cash_module_enabled) VALUES ('$TENANT', 'Guardas 129', 'guardas-129', 'DOP', 'America/Santo_Domingo', true);
INSERT INTO users (id, name, email, username, password_hash) VALUES ('$OWNER', 'Propietario', 'owner-lg129@example.test', 'owner-lg129', 'x');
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
  ('$ACC_OFFICER', '$TENANT', '1108', 'Efectivo del oficial', 'ASSET', 'DEBIT', '$OWNER', 'CASH'),
  ('$ACC_RECEIVABLE', '$TENANT', '1200', 'Cartera', 'ASSET', 'DEBIT', '$OWNER', 'LOANS'),
  ('$ACC_BANK', '$TENANT', '1120', 'Bancos', 'ASSET', 'DEBIT', '$OWNER', 'BANK'),
  ('$ACC_INTEREST', '$TENANT', '4100', 'Ingresos por interés', 'INCOME', 'CREDIT', '$OWNER', NULL),
  ('$ACC_LATE', '$TENANT', '4200', 'Ingresos por mora', 'INCOME', 'CREDIT', '$OWNER', NULL),
  ('$ACC_CHARGES', '$TENANT', '4300', 'Ingresos por cargos', 'INCOME', 'CREDIT', '$OWNER', NULL),
  ('$ACC_TRANSIT', '$TENANT', '1110', 'Efectivo en tránsito entre custodias', 'ASSET', 'DEBIT', '$OWNER', 'CASH'),
  ('$ACC_LEGACY', '$TENANT', '1195', 'Efectivo histórico sin respaldo físico', 'ASSET', 'DEBIT', '$OWNER', 'CASH');
INSERT INTO accounting_account_roles (tenant_id, branch_id, role_code, currency, account_id, change_reason, created_by) VALUES
  ('$TENANT', NULL, 'LOAN_PRINCIPAL_RECEIVABLE', 'DOP', '$ACC_RECEIVABLE', 'Semilla', '$OWNER'),
  ('$TENANT', NULL, 'PAYMENT_CASH_CONTROL', 'DOP', '$ACC_CASHIER', 'Semilla', '$OWNER'),
  ('$TENANT', NULL, 'PAYMENT_BANK_CONTROL', 'DOP', '$ACC_BANK', 'Semilla', '$OWNER'),
  ('$TENANT', NULL, 'VAULT_CASH_CONTROL', 'DOP', '$ACC_VAULT', 'Semilla', '$OWNER'),
  ('$TENANT', NULL, 'CASHIER_CASH_CONTROL', 'DOP', '$ACC_CASHIER', 'Semilla', '$OWNER'),
  ('$TENANT', NULL, 'OFFICER_CASH_CONTROL', 'DOP', '$ACC_OFFICER', 'Semilla', '$OWNER'),
  ('$TENANT', NULL, 'INTEREST_INCOME', 'DOP', '$ACC_INTEREST', 'Semilla', '$OWNER'),
  ('$TENANT', NULL, 'LATE_FEE_INCOME', 'DOP', '$ACC_LATE', 'Semilla', '$OWNER'),
  ('$TENANT', NULL, 'OTHER_CHARGE_INCOME', 'DOP', '$ACC_CHARGES', 'Semilla', '$OWNER'),
  ('$TENANT', NULL, 'CASH_IN_TRANSIT_CONTROL', 'DOP', '$ACC_TRANSIT', 'Semilla', '$OWNER'),
  ('$TENANT', NULL, 'LEGACY_CASH_OPENING', 'DOP', '$ACC_LEGACY', 'Semilla', '$OWNER');
INSERT INTO accounting_periods (tenant_id, period_start, period_end, status)
VALUES ('$TENANT', date_trunc('month', CURRENT_DATE)::date, (date_trunc('month', CURRENT_DATE) + interval '1 month' - interval '1 day')::date, 'OPEN');
-- Bóveda fondeada con 40,000 y su asiento.
INSERT INTO cash_branch_vaults (id, tenant_id, branch_id, currency, created_by) VALUES
  ('$VAULT_MAIN', '$TENANT', (SELECT id FROM branches WHERE tenant_id = '$TENANT' AND is_main LIMIT 1), 'DOP', '$OWNER'),
  ('$VAULT_NORTH', '$TENANT', '$NORTH', 'DOP', '$OWNER');
INSERT INTO cash_vault_days (tenant_id, branch_id, vault_id, currency, business_date, status, opening_expected, opening_declared, opening_difference, opened_by, opened_at, idempotency_key)
VALUES ('$TENANT', (SELECT id FROM branches WHERE tenant_id = '$TENANT' AND is_main LIMIT 1), '$VAULT_MAIN', 'DOP', CURRENT_DATE, 'OPEN', 0, 0, 0, '$OWNER', CURRENT_TIMESTAMP, gen_random_uuid());
INSERT INTO cash_vault_movements (id, tenant_id, branch_id, vault_id, currency, movement_type, direction, amount, operational_date, reason, created_by, idempotency_key, denominated)
VALUES ('$VAULT_MOVE', '$TENANT', (SELECT id FROM branches WHERE tenant_id = '$TENANT' AND is_main LIMIT 1), '$VAULT_MAIN', 'DOP', 'FUND_IN', 'INFLOW', 40000, CURRENT_DATE, 'Fondeo', '$OWNER', gen_random_uuid(), false);
INSERT INTO accounting_events (id, tenant_id, branch_id, operation_type, source_type, source_id, business_date, currency, amount, description, status, idempotency_key, created_by)
VALUES ('$EV_VAULT', '$TENANT', (SELECT id FROM branches WHERE tenant_id = '$TENANT' AND is_main LIMIT 1), 'VAULT_FUNDING', 'cash_vault_movement', '$VAULT_MOVE', CURRENT_DATE, 'DOP', 40000, 'Fondeo de bóveda', 'PENDING', 'VAULT_FUNDING:cash_vault_movement:$VAULT_MOVE', '$OWNER');
INSERT INTO accounting_journal_entries (id, tenant_id, branch_id, entry_kind, operation_type, source_type, source_id, currency, operational_date, period_id, amount, description, idempotency_key, created_by, event_id)
VALUES ('$EN_VAULT', '$TENANT', (SELECT id FROM branches WHERE tenant_id = '$TENANT' AND is_main LIMIT 1), 'POSTING', 'VAULT_FUNDING', 'cash_vault_movement', '$VAULT_MOVE', 'DOP', CURRENT_DATE, (SELECT id FROM accounting_periods WHERE tenant_id = '$TENANT'), 40000, 'Fondeo de bóveda', 'VAULT_FUNDING:cash_vault_movement:$VAULT_MOVE', '$OWNER', '$EV_VAULT');
INSERT INTO accounting_journal_lines (tenant_id, entry_id, account_id, direction, amount, branch_id)
SELECT '$TENANT'::uuid, '$EN_VAULT'::uuid, l.account_id::uuid, l.direction, 40000, b.id
  FROM (VALUES ('$ACC_VAULT', 'DEBIT'), ('$ACC_BANK', 'CREDIT')) AS l (account_id, direction)
  CROSS JOIN (SELECT id FROM branches WHERE tenant_id = '$TENANT' AND is_main LIMIT 1) b;
UPDATE accounting_events SET status = 'POSTED', journal_entry_id = '$EN_VAULT', posted_at = CURRENT_TIMESTAMP WHERE id = '$EV_VAULT';
-- Traspaso entre bóvedas todavía sin despachar.
INSERT INTO cash_transfers (id, tenant_id, transfer_code, transfer_type, source_branch_id, destination_branch_id, source_vault_id, destination_vault_id, currency, amount, status, requested_by, requested_at, operational_date, reason, evidence_urls, is_extraordinary, requires_approval, idempotency_key)
VALUES ('$TRANSFER', '$TENANT', 'LG-129-TR', 'VAULT_TO_VAULT', (SELECT id FROM branches WHERE tenant_id = '$TENANT' AND is_main LIMIT 1), '$NORTH', '$VAULT_MAIN', '$VAULT_NORTH', 'DOP', 9000, 'APPROVED', '$OWNER', CURRENT_TIMESTAMP, CURRENT_DATE, 'Fondeo de Norte', '{}', false, false, gen_random_uuid());
-- Faltante físico real de 4,000: salida de bóveda sin hecho contable y sin
-- procedencia, que es lo que la hace un faltante. Desde la 130 una salida
-- atada a un traspaso es la prueba de su despacho, y desde la 131 decir
-- 'CASH_TRANSFER' obliga a nombrar el traspaso.
INSERT INTO cash_vault_movements (tenant_id, branch_id, vault_id, currency, movement_type, direction, amount, operational_date, reason, created_by, idempotency_key, denominated)
VALUES ('$TENANT', (SELECT id FROM branches WHERE tenant_id = '$TENANT' AND is_main LIMIT 1), '$VAULT_MAIN', 'DOP', 'WITHDRAWAL', 'OUTFLOW', 4000, CURRENT_DATE, 'Faltante', '$OWNER', gen_random_uuid(), false);
COMMIT;
SQL

query() { "${PSQL[@]}" -Atqc "SELECT set_config('app.tenant_id','$TENANT',false); $1" | tail -1; }
saldo() { query "SELECT coalesce(sum(CASE WHEN l.direction='DEBIT' THEN l.amount ELSE -l.amount END),0)::numeric(18,2)::text FROM accounting_journal_lines l JOIN accounting_chart_of_accounts a ON a.id=l.account_id JOIN accounting_journal_entries e ON e.id=l.entry_id WHERE a.code='$1' AND e.entry_kind='POSTING'"; }
bloqueadores() { query "SELECT coalesce(string_agg(b->>'code', ',' ORDER BY b->>'code'), '') FROM jsonb_array_elements(accounting_period_blockers_124('$TENANT', (SELECT id FROM accounting_periods WHERE tenant_id='$TENANT'))) AS b"; }
runtime_sql() { "${RUNTIME[@]}" -Atq <<SQL 2>&1
SELECT set_config('app.tenant_id','$TENANT',false);
$1
SQL
}
runtime_rejects() {
  local esperado="$1" sql="$2" salida
  salida="$(runtime_sql "$sql")"
  grep -qE "$esperado" <<<"$salida" || { printf '%s\n' "$salida" >&2; fail "el runtime debía recibir $esperado."; }
}

for file in $(ls "$DATABASE_DIR" | sed -nE 's/^(algocredito_upgrade_([0-9]{3})_.*\.sql)$/\2 \1/p' | sort -n | awk '$1 >= 129 { print $2 }'); do
  "${PSQL[@]}" -q -f "$DATABASE_DIR/$file" >/dev/null 2>"$WORK_DIR/migration.err" \
    || { cat "$WORK_DIR/migration.err" >&2; fail "$file no se aplicó."; }
done
"${PSQL[@]}" -q 2>/dev/null <<SQL || fail "no se pudieron renovar los privilegios runtime."
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO app_runtime;
GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA public TO app_runtime;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO app_runtime;
REVOKE UPDATE, DELETE ON accounting_periods FROM app_runtime;
REVOKE INSERT, UPDATE, DELETE ON accounting_period_transitions FROM app_runtime;
REVOKE EXECUTE ON FUNCTION accounting_period_transition_124(uuid, uuid, varchar, uuid, varchar, jsonb) FROM app_runtime;
SQL
info "Migraciones desde la 129 aplicadas."

# ---------------------------------------------------------------------------
# C1: el ataque exacto de la auditoría.
# ---------------------------------------------------------------------------
[[ "$(query "SELECT coalesce(sum(CASE WHEN direction='INFLOW' THEN amount ELSE -amount END),0)::numeric(18,2)::text FROM cash_vault_movements WHERE vault_id='$VAULT_MAIN'")" == "36000.00" ]] \
  || fail "la bóveda física debía quedar en 36,000."
[[ "$(saldo 1100)" == "40000.00" ]] || fail "el mayor de la bóveda debía seguir en 40,000."
ANTES_EVENTOS="$(query "SELECT count(*) FROM accounting_events")"
ANTES_ASIENTOS="$(query "SELECT count(*) FROM accounting_journal_entries")"
runtime_rejects 'CASH_LEGACY_NOTHING_TO_REGULARIZE' \
  "INSERT INTO cash_legacy_regularizations (tenant_id, branch_id, currency, custody, amount, reason, operational_date, evidence, created_by) VALUES ('$TENANT', (SELECT id FROM public.branches WHERE tenant_id='$TENANT' AND is_main LIMIT 1), 'DOP', 'VAULT', 4000, 'Reconocimiento inventado de saldo historico', CURRENT_DATE, '{}'::jsonb, '$OWNER')"
[[ "$(query "SELECT count(*) FROM cash_legacy_regularizations")" == "0" ]] || fail "no puede quedar expediente de la regularización inventada."
[[ "$(query "SELECT count(*) FROM accounting_events")" == "$ANTES_EVENTOS" ]] || fail "la regularización rechazada no puede dejar hechos."
[[ "$(query "SELECT count(*) FROM accounting_journal_entries")" == "$ANTES_ASIENTOS" ]] || fail "la regularización rechazada no puede dejar asientos."
[[ "$(saldo 1100)" == "40000.00" ]] || fail "el faltante no puede desaparecer del mayor."
grep -q 'CASH_RECONCILIATION_MISMATCH' <<<"$(bloqueadores)" || fail "el faltante físico debía seguir bloqueando el cierre."
[[ "$(query "SELECT (accounting_period_close_124('$TENANT', (SELECT id FROM accounting_periods WHERE tenant_id='$TENANT'), '$OWNER', 'Intento de cierre')->>'closed')")" == "false" ]] \
  || fail "el período no puede cerrar por esa vía."
info "C1: la regularización inventada se rechaza y el faltante sigue a la vista."

# Con histórico real: el importe lo impone la base, no quien escribe.
"${PSQL[@]}" -q <<SQL || fail "no se pudo sembrar el cobro histórico."
BEGIN;
SELECT set_config('app.tenant_id', '$TENANT', false);
INSERT INTO clients (id, tenant_id, first_name, last_name, phone, created_by, reviewed_by, reviewed_at, approval_status, status, policy_version_id, policy_snapshot, origin_branch_id, servicing_branch_id)
VALUES ('$CLIENT', '$TENANT', 'Ana', 'Reyes', '8095550129', '$OWNER', '$OWNER', CURRENT_TIMESTAMP, 'APPROVED', 'ACTIVE', '$POLICY', '{}', (SELECT id FROM branches WHERE tenant_id = '$TENANT' AND is_main LIMIT 1), (SELECT id FROM branches WHERE tenant_id = '$TENANT' AND is_main LIMIT 1));
INSERT INTO loans (id, tenant_id, client_id, loan_number, principal, annual_interest_rate, installment_count, frequency, disbursement_date, first_payment_date, planned_first_payment_date, total_interest, total_payable, status, created_by, currency, policy_version_id, policy_snapshot, product_snapshot, origin_branch_id, servicing_branch_id)
VALUES ('$LOAN', '$TENANT', '$CLIENT', 'LG-129', 5000, 12, 2, 'MONTHLY', CURRENT_DATE, CURRENT_DATE + 30, CURRENT_DATE + 30, 0, 5000, 'ACTIVE', '$OWNER', 'DOP', '$POLICY', '{}', '{}', (SELECT id FROM branches WHERE tenant_id = '$TENANT' AND is_main LIMIT 1), (SELECT id FROM branches WHERE tenant_id = '$TENANT' AND is_main LIMIT 1));
INSERT INTO payments (id, tenant_id, loan_id, receipt_number, currency, amount, payment_date, method, payment_type, received_by, status, operational_date, balance_before, balance_after, recorded_by, collection_branch_id, collection_branch_source, payment_channel, cash_link_status, synchronized_at)
VALUES ('$PAYMENT', '$TENANT', '$LOAN', 'LG-129-0001', 'DOP', 1200, CURRENT_TIMESTAMP, 'CASH', 'INSTALLMENT', '$OWNER', 'CONFIRMED', CURRENT_DATE, 5000, 3800, '$OWNER', (SELECT id FROM branches WHERE tenant_id = '$TENANT' AND is_main LIMIT 1), 'LOAN_SERVICING_BRANCH', 'IN_PERSON', 'DIRECT_OWNER', CURRENT_TIMESTAMP);
INSERT INTO payment_allocations (tenant_id, payment_id, installment_number_snapshot, amount, principal_amount, interest_amount, late_fee_amount, charges_amount, other_amount)
VALUES ('$TENANT', '$PAYMENT', 1, 1200, 1200, 0, 0, 0, 0);
INSERT INTO accounting_events (id, tenant_id, branch_id, operation_type, source_type, source_id, business_date, currency, amount, description, status, idempotency_key, created_by)
VALUES ('$EV_PAYMENT', '$TENANT', (SELECT id FROM branches WHERE tenant_id = '$TENANT' AND is_main LIMIT 1), 'LOAN_PAYMENT', 'payment', '$PAYMENT', CURRENT_DATE, 'DOP', 1200, 'Cobro sin jornada', 'PENDING', 'LOAN_PAYMENT:payment:$PAYMENT', '$OWNER');
INSERT INTO accounting_journal_entries (id, tenant_id, branch_id, entry_kind, operation_type, source_type, source_id, currency, operational_date, period_id, amount, description, idempotency_key, created_by, event_id)
VALUES ('$EN_PAYMENT', '$TENANT', (SELECT id FROM branches WHERE tenant_id = '$TENANT' AND is_main LIMIT 1), 'POSTING', 'LOAN_PAYMENT', 'payment', '$PAYMENT', 'DOP', CURRENT_DATE, (SELECT id FROM accounting_periods WHERE tenant_id = '$TENANT'), 1200, 'Cobro sin jornada', 'LOAN_PAYMENT:payment:$PAYMENT', '$OWNER', '$EV_PAYMENT');
INSERT INTO accounting_journal_lines (tenant_id, entry_id, account_id, direction, amount, branch_id)
SELECT '$TENANT'::uuid, '$EN_PAYMENT'::uuid, l.account_id::uuid, l.direction, 1200, b.id
  FROM (VALUES ('$ACC_CASHIER', 'DEBIT'), ('$ACC_RECEIVABLE', 'CREDIT')) AS l (account_id, direction)
  CROSS JOIN (SELECT id FROM branches WHERE tenant_id = '$TENANT' AND is_main LIMIT 1) b;
UPDATE accounting_events SET status = 'POSTED', journal_entry_id = '$EN_PAYMENT', posted_at = CURRENT_TIMESTAMP WHERE id = '$EV_PAYMENT';
COMMIT;
SQL
grep -q 'PENDING_LEGACY_CASH' <<<"$(bloqueadores)" || fail "el efectivo sin jornada debía verse como saldo histórico pendiente."
MAIN_BRANCH="$(query "SELECT id FROM branches WHERE tenant_id='$TENANT' AND is_main LIMIT 1")"
runtime_rejects 'CASH_LEGACY_AMOUNT_MISMATCH' \
  "INSERT INTO cash_legacy_regularizations (tenant_id, branch_id, currency, custody, amount, reason, operational_date, evidence, created_by) VALUES ('$TENANT','$MAIN_BRANCH','DOP','CASHIER', 9999, 'Importe elegido por quien escribe', CURRENT_DATE, '{}'::jsonb, '$OWNER')"
runtime_rejects 'CASH_LEGACY_NOTHING_TO_REGULARIZE' \
  "INSERT INTO cash_legacy_regularizations (tenant_id, branch_id, currency, custody, amount, reason, operational_date, evidence, created_by) VALUES ('$TENANT','$NORTH','DOP','CASHIER', 1200, 'Sucursal sin historico alguno', CURRENT_DATE, '{}'::jsonb, '$OWNER')"
REGULARIZACION="$("${RUNTIME[@]}" -Atq -v ON_ERROR_STOP=1 <<SQL | tail -1
SELECT set_config('app.tenant_id','$TENANT',false);
WITH nueva AS (
  INSERT INTO cash_legacy_regularizations (tenant_id, branch_id, currency, custody, amount, reason, operational_date, evidence, created_by)
  VALUES ('$TENANT','$MAIN_BRANCH','DOP','CASHIER', 1200, 'Reconocimiento del efectivo sin jornada', CURRENT_DATE, '{"payments": 1}'::jsonb, '$OWNER')
  RETURNING id
)
SELECT id FROM nueva;
SQL
)"
[[ "$REGULARIZACION" =~ ^[0-9a-f-]{36}$ ]] || fail "el reconocimiento legítimo debía pasar: $REGULARIZACION."
# Su hecho contable y su asiento, como los escribe el servicio.
"${RUNTIME[@]}" -q -v ON_ERROR_STOP=1 >/dev/null 2>&1 <<SQL || fail "no se pudo asentar el reconocimiento legítimo."
SELECT set_config('app.tenant_id','$TENANT',false);
BEGIN;
INSERT INTO accounting_events (id, tenant_id, branch_id, operation_type, source_type, source_id, business_date, currency, amount, description, status, idempotency_key, created_by)
VALUES ('dddddddd-dddd-4ddd-8ddd-ddddddddd129', '$TENANT', '$MAIN_BRANCH', 'LEGACY_CASH_REGULARIZATION', 'cash_legacy_regularization', '$REGULARIZACION', CURRENT_DATE, 'DOP', 1200, 'Reconocimiento del efectivo histórico', 'PENDING', 'LEGACY_CASH_REGULARIZATION:cash_legacy_regularization:$REGULARIZACION', '$OWNER');
INSERT INTO accounting_journal_entries (id, tenant_id, branch_id, entry_kind, operation_type, source_type, source_id, currency, operational_date, period_id, amount, description, idempotency_key, created_by, event_id)
VALUES ('dddddddd-dddd-4ddd-8ddd-ddddddddd130', '$TENANT', '$MAIN_BRANCH', 'POSTING', 'LEGACY_CASH_REGULARIZATION', 'cash_legacy_regularization', '$REGULARIZACION', 'DOP', CURRENT_DATE, (SELECT id FROM accounting_periods WHERE tenant_id='$TENANT'), 1200, 'Reconocimiento del efectivo histórico', 'LEGACY_CASH_REGULARIZATION:cash_legacy_regularization:$REGULARIZACION', '$OWNER', 'dddddddd-dddd-4ddd-8ddd-ddddddddd129');
INSERT INTO accounting_journal_lines (tenant_id, entry_id, account_id, direction, amount, branch_id)
SELECT '$TENANT', 'dddddddd-dddd-4ddd-8ddd-ddddddddd130', cuenta.id, linea.direction, 1200, '$MAIN_BRANCH'
  FROM (VALUES ('1195','DEBIT'), ('1105','CREDIT')) AS linea(code, direction)
  JOIN accounting_chart_of_accounts cuenta ON cuenta.tenant_id='$TENANT' AND cuenta.code = linea.code;
UPDATE accounting_events SET status='POSTED', journal_entry_id='dddddddd-dddd-4ddd-8ddd-ddddddddd130', posted_at=now() WHERE id='dddddddd-dddd-4ddd-8ddd-ddddddddd129';
COMMIT;
SQL
[[ "$(saldo 1105)" == "0.00" ]] || fail "reconocido el saldo, la caja debía quedar en cero: $(saldo 1105)."
grep -q 'PENDING_LEGACY_CASH' <<<"$(bloqueadores)" \
  && fail "reconocido el saldo, ya no puede seguir pendiente."
[[ "$(query "SELECT string_agg(a.code || ':' || l.direction, ',' ORDER BY l.direction DESC) FROM accounting_journal_lines l JOIN accounting_chart_of_accounts a ON a.id=l.account_id WHERE l.entry_id='$EN_PAYMENT'")" == "1105:DEBIT,1200:CREDIT" ]] \
  || fail "el asiento del cobro histórico fue alterado." 
runtime_rejects 'CASH_LEGACY_NOTHING_TO_REGULARIZE' \
  "INSERT INTO cash_legacy_regularizations (tenant_id, branch_id, currency, custody, amount, reason, operational_date, evidence, created_by) VALUES ('$TENANT','$MAIN_BRANCH','DOP','CASHIER', 1200, 'Segundo reconocimiento del mismo saldo', CURRENT_DATE, '{}'::jsonb, '$OWNER')"
info "C1: el importe lo impone la base; sin histórico no hay reconocimiento y no se repite."

# ---------------------------------------------------------------------------
# H1: los tramos de un traspaso, contra su estado real.
# ---------------------------------------------------------------------------
evento_tramo() {
  local op="$1" clave="$2"
  echo "INSERT INTO accounting_events (tenant_id, branch_id, operation_type, source_type, source_id, business_date, currency, amount, description, status, idempotency_key, created_by) VALUES ('$TENANT', '$MAIN_BRANCH', '$op', 'cash_transfer', '$TRANSFER', CURRENT_DATE, 'DOP', 9000, 'fabricado', 'PENDING', '$clave', '$OWNER')"
}
runtime_rejects 'ACCOUNTING_TRANSFER_LEG_NOT_ALLOWED' "$(evento_tramo CASH_TRANSFER_RECEIPT 'H1-RECEIPT-SIN-DISPATCH')"
runtime_rejects 'ACCOUNTING_TRANSFER_LEG_NOT_ALLOWED' "$(evento_tramo CASH_TRANSFER_DISPATCH 'H1-DISPATCH-ANTES')"
runtime_rejects 'ACCOUNTING_EVENT_OPERATION_NOT_ALLOWED' "$(evento_tramo CASH_TRANSFER 'H1-MAIN-ARTIFICIAL')"
runtime_rejects 'ACCOUNTING_EVENT_OPERATION_NOT_ALLOWED' "$(evento_tramo OFFICER_FUNDING 'H1-OTRO-TIPO')"
info "H1: sin despacho real no hay tramo, y ningún otro tipo de operación reserva cupo."

# El traspaso sale de verdad: ahora el despacho es legítimo, una sola vez.
# 130: un despacho se contabiliza contra la salida física que lo respalda, así
# que el traspaso sale de la bóveda de verdad antes de despacharse.
"${PSQL[@]}" -q -c "SELECT set_config('app.tenant_id','$TENANT',false); INSERT INTO cash_vault_movements (tenant_id, branch_id, vault_id, currency, movement_type, direction, amount, operational_date, reason, created_by, idempotency_key, denominated, source_type, source_id) VALUES ('$TENANT', (SELECT id FROM branches WHERE tenant_id='$TENANT' AND is_main LIMIT 1), '$VAULT_MAIN', 'DOP', 'WITHDRAWAL', 'OUTFLOW', 9000, CURRENT_DATE, 'Despacho del traspaso', '$OWNER', '$TRANSFER', false, 'CASH_TRANSFER', '$TRANSFER')" >/dev/null \
  || fail "no se pudo registrar la salida física del traspaso."
"${PSQL[@]}" -q -c "SELECT set_config('app.tenant_id','$TENANT',false); UPDATE cash_transfers SET status='DISPATCHED', dispatched_by='$OWNER', dispatched_at=CURRENT_TIMESTAMP WHERE id='$TRANSFER'" >/dev/null \
  || fail "no se pudo despachar el traspaso."
"${RUNTIME[@]}" -Atq -v ON_ERROR_STOP=1 >/dev/null <<SQL || fail "el tramo de despacho legítimo debía pasar."
SELECT set_config('app.tenant_id','$TENANT',false);
$(evento_tramo CASH_TRANSFER_DISPATCH 'CASH_TRANSFER_DISPATCH:cash_transfer:'"$TRANSFER");
SQL
runtime_rejects 'accounting_event_one_live_per_source_129' "$(evento_tramo CASH_TRANSFER_DISPATCH 'H1-SEGUNDO-DISPATCH')"
runtime_rejects 'ACCOUNTING_TRANSFER_LEG_NOT_ALLOWED' "$(evento_tramo CASH_TRANSFER_RECEIPT 'H1-RECEIPT-SIN-RECIBIR')"
info "H1: un solo despacho, y la recepción espera a que el traspaso entre."

# Un hecho cancelado devuelve el cupo: el traspaso no queda bloqueado para siempre.
"${RUNTIME[@]}" -Atq -v ON_ERROR_STOP=1 >/dev/null <<SQL || fail "no se pudo cancelar el tramo."
SELECT set_config('app.tenant_id','$TENANT',false);
UPDATE accounting_events SET status='CANCELED' WHERE tenant_id='$TENANT' AND source_id='$TRANSFER' AND operation_type='CASH_TRANSFER_DISPATCH';
SQL
"${RUNTIME[@]}" -Atq -v ON_ERROR_STOP=1 >/dev/null <<SQL || fail "un hecho cancelado no puede secuestrar el cupo del tramo."
SELECT set_config('app.tenant_id','$TENANT',false);
$(evento_tramo CASH_TRANSFER_DISPATCH 'H1-DISPATCH-TRAS-CANCELAR');
SQL
[[ "$(query "SELECT count(*) FROM accounting_events WHERE source_id='$TRANSFER' AND operation_type='CASH_TRANSFER_DISPATCH' AND status <> 'CANCELED'")" == "1" ]] \
  || fail "solo puede quedar un despacho vivo."
info "H1: un hecho cancelado libera el cupo del tramo legítimo."

# La recepción, cuando el traspaso entra de verdad.
"${PSQL[@]}" -q -c "SELECT set_config('app.tenant_id','$TENANT',false); UPDATE cash_transfers SET status='RECEIVED', received_by='$OWNER', received_at=CURRENT_TIMESTAMP, confirmed_amount=9000 WHERE id='$TRANSFER'" >/dev/null \
  || fail "no se pudo recibir el traspaso."
"${RUNTIME[@]}" -Atq -v ON_ERROR_STOP=1 >/dev/null <<SQL || fail "el tramo de recepción legítimo debía pasar."
SELECT set_config('app.tenant_id','$TENANT',false);
$(evento_tramo CASH_TRANSFER_RECEIPT 'CASH_TRANSFER_RECEIPT:cash_transfer:'"$TRANSFER");
SQL
runtime_rejects 'accounting_event_one_live_per_source_129' "$(evento_tramo CASH_TRANSFER_RECEIPT 'H1-SEGUNDO-RECEIPT')"
[[ "$(query "SELECT count(*) FROM accounting_journal_lines l JOIN accounting_chart_of_accounts a ON a.id=l.account_id WHERE a.account_type IN ('INCOME','EXPENSE')")" == "0" ]] \
  || fail "ninguno de estos escenarios puede reconocer ingreso ni gasto."
info "H1: una recepción, sin segundos, y sin resultado en ningún escenario."

# ---------------------------------------------------------------------------
# Verificaciones de solo lectura y reaplicación idempotente.
# ---------------------------------------------------------------------------
for version in 120 121 122 124 125 126 127 128 129; do
  for verification in "$DATABASE_DIR"/algocredito_verify_"$version"_*.sql; do
    [[ -f "$verification" ]] || continue
    "${PSQL[@]}" -c "SET default_transaction_read_only = on" -f "$verification" >/dev/null 2>"$WORK_DIR/verify.err" \
      || { tail -3 "$WORK_DIR/verify.err" >&2; fail "verify $version falló."; }
  done
done
antes="$(query "SELECT count(*) FROM accounting_journal_entries")"
"${PSQL[@]}" -q -f "$DATABASE_DIR/algocredito_upgrade_129_legacy_and_leg_guards.sql" >/dev/null \
  || fail "reaplicar la 129 falló."
[[ "$(query "SELECT count(*) FROM accounting_journal_entries")" == "$antes" ]] || fail "reaplicar la 129 cambió datos."
[[ "$("${PSQL[@]}" -Atqc "SELECT count(*) FROM pg_class WHERE relname IN ('accounting_events','accounting_journal_entries','cash_legacy_regularizations') AND relforcerowsecurity")" == "3" ]] \
  || fail "la RLS forzada dejó de estar activa."
info "Verificaciones 120–129 en solo lectura, reaplicación idempotente y RLS forzada intacta."

printf 'OK legacy/tramos 129: el saldo histórico lo demuestra la base y los tramos siguen su traspaso.\n'
