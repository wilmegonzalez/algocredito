#!/usr/bin/env bash
#
# La migración 128 sobre una instalación que viene de antes, aplicada como en
# producción y con el rol runtime separado del dueño del esquema.
#
#   M-legacy   Una empresa con cobros en efectivo anteriores al módulo de Caja
#              (`LEGACY_UNLINKED`, sin jornada): su importe está en la cuenta
#              de control de la caja y no hay billete que lo respalde. Tras
#              migrar, ese saldo se detecta como histórico —no como descuadre
#              genérico—, impide cerrar el período mientras nadie lo reconozca
#              y se resuelve por su trámite: `Dr efectivo histórico /
#              Cr control de la caja`, sin tocar los cobros ni sus asientos.
#
#   M-transit  Un traspaso ya despachado y todavía no recibido cuando llega la
#              migración: su tramo de despacho se escribe con el relleno, el
#              tránsito del mayor pasa a decir lo que dice el traspaso en
#              curso y la bóveda de origen cuadra con su conteo.
set -Eeuo pipefail

TEST_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd -- "$TEST_DIR/../.." && pwd)"
DATABASE_DIR="$REPO_ROOT/database"

fail() { printf 'FALLO legacy/tránsito 128: %s\n' "$*" >&2; exit 1; }
info() { printf '[legacy-transito-128] %s\n' "$*"; }

for tool in initdb pg_ctl psql pg_restore sha256sum; do
  command -v "$tool" >/dev/null || { info "OMITIDA: falta $tool en esta máquina."; exit 0; }
done
BASELINE="$DATABASE_DIR/algocredito_baseline_v127.backup"
[[ -f "$BASELINE" ]] || fail "falta $BASELINE."
[[ "$(sha256sum "$BASELINE" | cut -d' ' -f1)" == "$(cut -d' ' -f1 "$BASELINE.sha256")" ]] \
  || fail "checksum del baseline v127 inválido."

WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/algocredito-lt128.XXXXXX")"
SOCKET="$(mktemp -d /tmp/aclt128.XXXXXX)"
CLUSTER="$WORK_DIR/pg"; PORT="$((55000 + RANDOM % 900))"
cleanup() { if [[ -n "${KEEP_LT128:-}" ]]; then echo "KEEP: $MIGRATOR_URL"; return; fi; pg_ctl -D "$CLUSTER" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK_DIR" "$SOCKET"; }
trap cleanup EXIT INT TERM
initdb -D "$CLUSTER" -U postgres --auth=trust --no-locale >/dev/null 2>&1 || fail "no se pudo inicializar el clúster."
pg_ctl -D "$CLUSTER" -o "-F -p $PORT -k $SOCKET" -l "$WORK_DIR/postgres.log" -w start >/dev/null \
  || fail "no se pudo arrancar el clúster."
ADMIN="postgresql://postgres@localhost:$PORT/postgres?host=$SOCKET"
psql "$ADMIN" -X -v ON_ERROR_STOP=1 -Atqc "CREATE ROLE app_migrator LOGIN NOSUPERUSER NOBYPASSRLS" >/dev/null
psql "$ADMIN" -X -v ON_ERROR_STOP=1 -Atqc "CREATE ROLE app_runtime LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE" >/dev/null
psql "$ADMIN" -X -v ON_ERROR_STOP=1 -Atqc "CREATE DATABASE app_lt128 OWNER app_migrator" >/dev/null
MIGRATOR_URL="postgresql://app_migrator@localhost:$PORT/app_lt128?host=$SOCKET"
RUNTIME_URL="postgresql://app_runtime@localhost:$PORT/app_lt128?host=$SOCKET"
export PGOPTIONS='-c client_min_messages=warning'
PSQL=(psql "$MIGRATOR_URL" -X -v ON_ERROR_STOP=1 -P pager=off)
RUNTIME=(psql "$RUNTIME_URL" -X -P pager=off)
pg_restore --exit-on-error --single-transaction --no-owner --no-privileges --dbname="$MIGRATOR_URL" "$BASELINE" \
  || fail "el baseline v127 no se pudo restaurar."
[[ "$("${PSQL[@]}" -Atqc 'SELECT max(version) FROM schema_migrations')" == "127" ]] || fail "el baseline no está en 127."

"${PSQL[@]}" -q 2>/dev/null <<SQL || fail "no se pudieron conceder los privilegios runtime."
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT CONNECT ON DATABASE app_lt128 TO app_runtime;
GRANT USAGE ON SCHEMA public TO app_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO app_runtime;
GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA public TO app_runtime;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO app_runtime;
REVOKE UPDATE, DELETE ON accounting_periods FROM app_runtime;
REVOKE INSERT, UPDATE, DELETE ON accounting_period_transitions FROM app_runtime;
REVOKE EXECUTE ON FUNCTION accounting_period_transition_124(uuid, uuid, varchar, uuid, varchar, jsonb) FROM app_runtime;
SQL

TENANT=11111111-1111-4111-8111-111111111128
OWNER=22222222-2222-4222-8222-222222222128
ROLE=44444444-4444-4444-8444-444444444128
POLICY=55555555-5555-4555-8555-555555555128
CLIENT=66666666-6666-4666-8666-666666666128
LOAN=77777777-7777-4777-8777-777777777128
PAYMENT=88888888-8888-4888-8888-888888888128
TRANSFER=99999999-9999-4999-8999-999999999128
NORTH=cccccccc-cccc-4ccc-8ccc-ccccccccc128
VAULT_MAIN=cccccccc-cccc-4ccc-8ccc-ccccccccc129
VAULT_NORTH=cccccccc-cccc-4ccc-8ccc-ccccccccc130
ACC_VAULT=aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaa128
ACC_CASHIER=aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaa129
ACC_OFFICER=aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaa130
ACC_RECEIVABLE=aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaa131
ACC_BANK=aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaa132
ACC_INTEREST=aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaa133
ACC_LATE=aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaa134
ACC_CHARGES=aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaa135
DISBURSEMENT=88888888-8888-4888-8888-888888888129
EV_DISB=bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbb130
EN_DISB=bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbb131
EV_VAULT=bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbb132
EN_VAULT=bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbb133
VAULT_MOVE=bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbb134
EV_PAYMENT=bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbb128
EN_PAYMENT=bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbb129

"${PSQL[@]}" -q <<SQL || fail "no se pudo sembrar la empresa."
BEGIN;
SELECT set_config('app.tenant_id', '$TENANT', false);
INSERT INTO organizations (id, name, slug, currency, timezone, cash_module_enabled) VALUES ('$TENANT', 'Histórico 128', 'historico-128', 'DOP', 'America/Santo_Domingo', true);
INSERT INTO users (id, name, email, username, password_hash) VALUES ('$OWNER', 'Propietario', 'owner-lt128@example.test', 'owner-lt128', 'x');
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
  ('$ACC_CHARGES', '$TENANT', '4300', 'Ingresos por cargos', 'INCOME', 'CREDIT', '$OWNER', NULL);
INSERT INTO accounting_account_roles (tenant_id, branch_id, role_code, currency, account_id, change_reason, created_by) VALUES
  ('$TENANT', NULL, 'LOAN_PRINCIPAL_RECEIVABLE', 'DOP', '$ACC_RECEIVABLE', 'Semilla', '$OWNER'),
  ('$TENANT', NULL, 'PAYMENT_CASH_CONTROL', 'DOP', '$ACC_CASHIER', 'Semilla', '$OWNER'),
  ('$TENANT', NULL, 'VAULT_CASH_CONTROL', 'DOP', '$ACC_VAULT', 'Semilla', '$OWNER'),
  ('$TENANT', NULL, 'CASHIER_CASH_CONTROL', 'DOP', '$ACC_CASHIER', 'Semilla', '$OWNER'),
  ('$TENANT', NULL, 'OFFICER_CASH_CONTROL', 'DOP', '$ACC_OFFICER', 'Semilla', '$OWNER'),
  ('$TENANT', NULL, 'PAYMENT_BANK_CONTROL', 'DOP', '$ACC_BANK', 'Semilla', '$OWNER'),
  ('$TENANT', NULL, 'INTEREST_INCOME', 'DOP', '$ACC_INTEREST', 'Semilla', '$OWNER'),
  ('$TENANT', NULL, 'LATE_FEE_INCOME', 'DOP', '$ACC_LATE', 'Semilla', '$OWNER'),
  ('$TENANT', NULL, 'OTHER_CHARGE_INCOME', 'DOP', '$ACC_CHARGES', 'Semilla', '$OWNER');
INSERT INTO accounting_periods (tenant_id, period_start, period_end, status)
VALUES ('$TENANT', date_trunc('month', CURRENT_DATE)::date, (date_trunc('month', CURRENT_DATE) + interval '1 month' - interval '1 day')::date, 'OPEN');
INSERT INTO clients (id, tenant_id, first_name, last_name, phone, created_by, reviewed_by, reviewed_at, approval_status, status, policy_version_id, policy_snapshot, origin_branch_id, servicing_branch_id)
VALUES ('$CLIENT', '$TENANT', 'Ana', 'Reyes', '8095550128', '$OWNER', '$OWNER', CURRENT_TIMESTAMP, 'APPROVED', 'ACTIVE', '$POLICY', '{}', (SELECT id FROM branches WHERE tenant_id = '$TENANT' AND is_main LIMIT 1), (SELECT id FROM branches WHERE tenant_id = '$TENANT' AND is_main LIMIT 1));
INSERT INTO loans (id, tenant_id, client_id, loan_number, principal, annual_interest_rate, installment_count, frequency, disbursement_date, first_payment_date, planned_first_payment_date, total_interest, total_payable, status, created_by, currency, policy_version_id, policy_snapshot, product_snapshot, origin_branch_id, servicing_branch_id)
VALUES ('$LOAN', '$TENANT', '$CLIENT', 'LT-128', 5000, 12, 2, 'MONTHLY', CURRENT_DATE, CURRENT_DATE + 30, CURRENT_DATE + 30, 0, 5000, 'ACTIVE', '$OWNER', 'DOP', '$POLICY', '{}', '{}', (SELECT id FROM branches WHERE tenant_id = '$TENANT' AND is_main LIMIT 1), (SELECT id FROM branches WHERE tenant_id = '$TENANT' AND is_main LIMIT 1));
-- Desembolso por banco: la cartera del mayor nace de un hecho real.
INSERT INTO loan_disbursements (id, tenant_id, loan_id, idempotency_key, request_hash, operational_date, disbursed_by, method, amount, currency, branch_id)
VALUES ('$DISBURSEMENT', '$TENANT', '$LOAN', gen_random_uuid(), repeat('d', 64), CURRENT_DATE, '$OWNER', 'TRANSFER', 5000, 'DOP', (SELECT id FROM branches WHERE tenant_id = '$TENANT' AND is_main LIMIT 1));
INSERT INTO accounting_events (id, tenant_id, branch_id, operation_type, source_type, source_id, business_date, currency, amount, description, status, idempotency_key, created_by)
VALUES ('$EV_DISB', '$TENANT', (SELECT id FROM branches WHERE tenant_id = '$TENANT' AND is_main LIMIT 1), 'LOAN_DISBURSEMENT', 'loan_disbursement', '$DISBURSEMENT', CURRENT_DATE, 'DOP', 5000, 'Desembolso', 'PENDING', 'LOAN_DISBURSEMENT:loan_disbursement:$DISBURSEMENT', '$OWNER');
INSERT INTO accounting_journal_entries (id, tenant_id, branch_id, entry_kind, operation_type, source_type, source_id, currency, operational_date, period_id, amount, description, idempotency_key, created_by, event_id)
VALUES ('$EN_DISB', '$TENANT', (SELECT id FROM branches WHERE tenant_id = '$TENANT' AND is_main LIMIT 1), 'POSTING', 'LOAN_DISBURSEMENT', 'loan_disbursement', '$DISBURSEMENT', 'DOP', CURRENT_DATE, (SELECT id FROM accounting_periods WHERE tenant_id = '$TENANT'), 5000, 'Desembolso', 'LOAN_DISBURSEMENT:loan_disbursement:$DISBURSEMENT', '$OWNER', '$EV_DISB');
INSERT INTO accounting_journal_lines (tenant_id, entry_id, account_id, direction, amount, branch_id)
SELECT '$TENANT'::uuid, '$EN_DISB'::uuid, l.account_id::uuid, l.direction, 5000, b.id
  FROM (VALUES ('$ACC_RECEIVABLE', 'DEBIT'), ('$ACC_BANK', 'CREDIT')) AS l (account_id, direction)
  CROSS JOIN (SELECT id FROM branches WHERE tenant_id = '$TENANT' AND is_main LIMIT 1) b;
UPDATE accounting_events SET status = 'POSTED', journal_entry_id = '$EN_DISB', posted_at = CURRENT_TIMESTAMP WHERE id = '$EV_DISB';
-- Cobro en efectivo de los de antes del módulo de Caja: sin jornada y sin billetes.
INSERT INTO payments (id, tenant_id, loan_id, receipt_number, currency, amount, payment_date, method, payment_type, received_by, status, operational_date, balance_before, balance_after, recorded_by, collection_branch_id, collection_branch_source, payment_channel, cash_link_status, synchronized_at)
VALUES ('$PAYMENT', '$TENANT', '$LOAN', 'LT-128-0001', 'DOP', 1200, CURRENT_TIMESTAMP, 'CASH', 'INSTALLMENT', '$OWNER', 'CONFIRMED', CURRENT_DATE, 5000, 3800, '$OWNER', (SELECT id FROM branches WHERE tenant_id = '$TENANT' AND is_main LIMIT 1), 'LOAN_SERVICING_BRANCH', 'IN_PERSON', 'LEGACY_UNLINKED', CURRENT_TIMESTAMP);
INSERT INTO payment_allocations (tenant_id, payment_id, installment_number_snapshot, amount, principal_amount, interest_amount, late_fee_amount, charges_amount, other_amount)
VALUES ('$TENANT', '$PAYMENT', 1, 1200, 1200, 0, 0, 0, 0);
INSERT INTO accounting_events (id, tenant_id, branch_id, operation_type, source_type, source_id, business_date, currency, amount, description, status, idempotency_key, created_by)
VALUES ('$EV_PAYMENT', '$TENANT', (SELECT id FROM branches WHERE tenant_id = '$TENANT' AND is_main LIMIT 1), 'LOAN_PAYMENT', 'payment', '$PAYMENT', CURRENT_DATE, 'DOP', 1200, 'Cobro anterior al módulo de Caja', 'PENDING', 'LOAN_PAYMENT:payment:$PAYMENT', '$OWNER');
INSERT INTO accounting_journal_entries (id, tenant_id, branch_id, entry_kind, operation_type, source_type, source_id, currency, operational_date, period_id, amount, description, idempotency_key, created_by, event_id)
VALUES ('$EN_PAYMENT', '$TENANT', (SELECT id FROM branches WHERE tenant_id = '$TENANT' AND is_main LIMIT 1), 'POSTING', 'LOAN_PAYMENT', 'payment', '$PAYMENT', 'DOP', CURRENT_DATE, (SELECT id FROM accounting_periods WHERE tenant_id = '$TENANT'), 1200, 'Cobro anterior al módulo de Caja', 'LOAN_PAYMENT:payment:$PAYMENT', '$OWNER', '$EV_PAYMENT');
INSERT INTO accounting_journal_lines (tenant_id, entry_id, account_id, direction, amount, branch_id)
SELECT '$TENANT'::uuid, '$EN_PAYMENT'::uuid, l.account_id::uuid, l.direction, 1200, b.id
  FROM (VALUES ('$ACC_CASHIER', 'DEBIT'), ('$ACC_RECEIVABLE', 'CREDIT')) AS l (account_id, direction)
  CROSS JOIN (SELECT id FROM branches WHERE tenant_id = '$TENANT' AND is_main LIMIT 1) b;
UPDATE accounting_events SET status = 'POSTED', journal_entry_id = '$EN_PAYMENT', posted_at = CURRENT_TIMESTAMP WHERE id = '$EV_PAYMENT';
-- Traspaso entre bóvedas ya despachado y todavía no recibido: efectivo en camino.
INSERT INTO cash_branch_vaults (id, tenant_id, branch_id, currency, created_by) VALUES
  ('$VAULT_MAIN', '$TENANT', (SELECT id FROM branches WHERE tenant_id = '$TENANT' AND is_main LIMIT 1), 'DOP', '$OWNER'),
  ('$VAULT_NORTH', '$TENANT', '$NORTH', 'DOP', '$OWNER');
-- La bóveda de origen: fondeada y con la salida física del despacho ya hecha.
INSERT INTO cash_vault_days (tenant_id, branch_id, vault_id, currency, business_date, status, opening_expected, opening_declared, opening_difference, opened_by, opened_at, idempotency_key)
VALUES ('$TENANT', (SELECT id FROM branches WHERE tenant_id = '$TENANT' AND is_main LIMIT 1), '$VAULT_MAIN', 'DOP', CURRENT_DATE, 'OPEN', 0, 0, 0, '$OWNER', CURRENT_TIMESTAMP, gen_random_uuid());
INSERT INTO cash_vault_movements (id, tenant_id, branch_id, vault_id, currency, movement_type, direction, amount, operational_date, reason, created_by, idempotency_key, denominated)
VALUES ('$VAULT_MOVE', '$TENANT', (SELECT id FROM branches WHERE tenant_id = '$TENANT' AND is_main LIMIT 1), '$VAULT_MAIN', 'DOP', 'FUND_IN', 'INFLOW', 20000, CURRENT_DATE, 'Fondeo inicial de la bóveda', '$OWNER', gen_random_uuid(), false);
INSERT INTO accounting_events (id, tenant_id, branch_id, operation_type, source_type, source_id, business_date, currency, amount, description, status, idempotency_key, created_by)
VALUES ('$EV_VAULT', '$TENANT', (SELECT id FROM branches WHERE tenant_id = '$TENANT' AND is_main LIMIT 1), 'VAULT_FUNDING', 'cash_vault_movement', '$VAULT_MOVE', CURRENT_DATE, 'DOP', 20000, 'Fondeo de bóveda', 'PENDING', 'VAULT_FUNDING:cash_vault_movement:$VAULT_MOVE', '$OWNER');
INSERT INTO accounting_journal_entries (id, tenant_id, branch_id, entry_kind, operation_type, source_type, source_id, currency, operational_date, period_id, amount, description, idempotency_key, created_by, event_id)
VALUES ('$EN_VAULT', '$TENANT', (SELECT id FROM branches WHERE tenant_id = '$TENANT' AND is_main LIMIT 1), 'POSTING', 'VAULT_FUNDING', 'cash_vault_movement', '$VAULT_MOVE', 'DOP', CURRENT_DATE, (SELECT id FROM accounting_periods WHERE tenant_id = '$TENANT'), 20000, 'Fondeo de bóveda', 'VAULT_FUNDING:cash_vault_movement:$VAULT_MOVE', '$OWNER', '$EV_VAULT');
INSERT INTO accounting_journal_lines (tenant_id, entry_id, account_id, direction, amount, branch_id)
SELECT '$TENANT'::uuid, '$EN_VAULT'::uuid, l.account_id::uuid, l.direction, 20000, b.id
  FROM (VALUES ('$ACC_VAULT', 'DEBIT'), ('$ACC_BANK', 'CREDIT')) AS l (account_id, direction)
  CROSS JOIN (SELECT id FROM branches WHERE tenant_id = '$TENANT' AND is_main LIMIT 1) b;
UPDATE accounting_events SET status = 'POSTED', journal_entry_id = '$EN_VAULT', posted_at = CURRENT_TIMESTAMP WHERE id = '$EV_VAULT';
INSERT INTO cash_vault_movements (tenant_id, branch_id, vault_id, currency, movement_type, direction, amount, operational_date, reason, created_by, idempotency_key, denominated, source_type, source_id)
VALUES ('$TENANT', (SELECT id FROM branches WHERE tenant_id = '$TENANT' AND is_main LIMIT 1), '$VAULT_MAIN', 'DOP', 'WITHDRAWAL', 'OUTFLOW', 9000, CURRENT_DATE, 'Despacho de la transferencia LT-128-TR', '$OWNER', '$TRANSFER', false, 'CASH_TRANSFER', '$TRANSFER');
INSERT INTO cash_transfers (id, tenant_id, transfer_code, transfer_type, source_branch_id, destination_branch_id, source_vault_id, destination_vault_id, currency, amount, status, requested_by, requested_at, dispatched_by, dispatched_at, operational_date, reason, evidence_urls, is_extraordinary, requires_approval, idempotency_key)
VALUES ('$TRANSFER', '$TENANT', 'LT-128-TR', 'VAULT_TO_VAULT', (SELECT id FROM branches WHERE tenant_id = '$TENANT' AND is_main LIMIT 1), '$NORTH', '$VAULT_MAIN', '$VAULT_NORTH', 'DOP', 9000, 'DISPATCHED', '$OWNER', CURRENT_TIMESTAMP, '$OWNER', CURRENT_TIMESTAMP, CURRENT_DATE, 'Fondeo de Norte', '{}', false, false, gen_random_uuid());
COMMIT;
SQL

query() { "${PSQL[@]}" -Atqc "SELECT set_config('app.tenant_id','$TENANT',false); $1" | tail -1; }
saldo() { query "SELECT coalesce(sum(CASE WHEN l.direction='DEBIT' THEN l.amount ELSE -l.amount END),0)::numeric(18,2)::text FROM accounting_journal_lines l JOIN accounting_chart_of_accounts a ON a.id=l.account_id JOIN accounting_journal_entries e ON e.id=l.entry_id WHERE a.code='$1' AND e.entry_kind='POSTING'"; }
bloqueadores() { query "SELECT coalesce(string_agg(bloqueador->>'code', ',' ORDER BY bloqueador->>'code'), '') FROM jsonb_array_elements(accounting_period_blockers_124('$TENANT', (SELECT id FROM accounting_periods WHERE tenant_id='$TENANT'))) AS bloqueador"; }

# La 128 se aplica y se reaplica sobre su propio esquema: repetirla no duplica
# nada. Reaplicarla más tarde, sobre esquemas posteriores, no es un caso real
# (migrate.sh nunca reejecuta una versión registrada) y chocaría con
# vocabulario que versiones siguientes ampliaron a propósito.
"${PSQL[@]}" -q -f "$DATABASE_DIR/algocredito_upgrade_128_cash_transit_and_legacy.sql" >/dev/null 2>"$WORK_DIR/migration.err" \
  || { cat "$WORK_DIR/migration.err" >&2; fail "la 128 no se aplicó."; }
antes_128="$("${PSQL[@]}" -Atqc "SELECT set_config('app.tenant_id','$TENANT',false); SELECT count(*) FROM accounting_journal_entries" | tail -1)"
"${PSQL[@]}" -q -f "$DATABASE_DIR/algocredito_upgrade_128_cash_transit_and_legacy.sql" >/dev/null 2>"$WORK_DIR/migration.err" \
  || { cat "$WORK_DIR/migration.err" >&2; fail "reaplicar la 128 falló."; }
[[ "$("${PSQL[@]}" -Atqc "SELECT set_config('app.tenant_id','$TENANT',false); SELECT count(*) FROM accounting_journal_entries" | tail -1)" == "$antes_128" ]] \
  || fail "reaplicar la 128 duplicó asientos."
for file in $(ls "$DATABASE_DIR" | sed -nE 's/^(algocredito_upgrade_([0-9]{3})_.*\.sql)$/\2 \1/p' | sort -n | awk '$1 >= 129 { print $2 }'); do
  "${PSQL[@]}" -q -f "$DATABASE_DIR/$file" >/dev/null 2>"$WORK_DIR/migration.err" \
    || { cat "$WORK_DIR/migration.err" >&2; fail "$file no se aplicó."; }
done
# Los privilegios del runtime se renuevan después de migrar, como hace
# migrate.sh: la 128 crea una tabla que antes no existía.
"${PSQL[@]}" -q 2>/dev/null <<SQL || fail "no se pudieron renovar los privilegios runtime."
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO app_runtime;
GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA public TO app_runtime;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO app_runtime;
REVOKE UPDATE, DELETE ON accounting_periods FROM app_runtime;
REVOKE INSERT, UPDATE, DELETE ON accounting_period_transitions FROM app_runtime;
REVOKE EXECUTE ON FUNCTION accounting_period_transition_124(uuid, uuid, varchar, uuid, varchar, jsonb) FROM app_runtime;
SQL
info "Migraciones desde la 128 aplicadas."

# ---------------------------------------------------------------------------
# M-transit: el traspaso que estaba en camino recibe su tramo de despacho.
# ---------------------------------------------------------------------------
[[ "$(query "SELECT status || '|' || amount::text FROM accounting_events WHERE operation_type='CASH_TRANSFER_DISPATCH' AND source_id='$TRANSFER'")" == "POSTED|9000.00" ]] \
  || fail "el traspaso en camino no recibió su tramo de despacho."
[[ "$(saldo 1110)" == "9000.00" ]] || fail "el tránsito del mayor no recoge el traspaso en camino: $(saldo 1110)."
[[ "$(query "SELECT string_agg(a.code || ':' || l.direction, ',' ORDER BY l.direction DESC) FROM accounting_journal_lines l JOIN accounting_chart_of_accounts a ON a.id=l.account_id JOIN accounting_journal_entries e ON e.id=l.entry_id WHERE e.operation_type='CASH_TRANSFER_DISPATCH'")" == "1110:DEBIT,1100:CREDIT" ]] \
  || fail "el despacho no sale de la bóveda hacia el tránsito."
grep -q 'CASH_IN_TRANSIT_MISMATCH' <<<"$(bloqueadores)" \
  && fail "un traspaso en camino bien documentado no puede bloquear el cierre."
info "M-transit: el efectivo en camino está en el tránsito y no bloquea."

# ---------------------------------------------------------------------------
# M-legacy: el saldo histórico se detecta, bloquea y se reconoce.
# ---------------------------------------------------------------------------
[[ "$(saldo 1105)" == "1200.00" ]] || fail "el cobro histórico debía dejar 1,200 en la cuenta de caja."
BLOQUEADORES="$(bloqueadores)"
grep -q 'PENDING_LEGACY_CASH' <<<"$BLOQUEADORES" \
  || fail "el saldo histórico sin reconocer debía impedir el cierre: $BLOQUEADORES"
[[ "$(query "SELECT (accounting_period_close_124('$TENANT', (SELECT id FROM accounting_periods WHERE tenant_id='$TENANT'), '$OWNER', 'Intento de cierre')->>'closed')")" == "false" ]] \
  || fail "el período no podía cerrarse con saldo histórico sin reconocer."
info "M-legacy: fail-closed mientras nadie reconozca el saldo histórico."

# El trámite, tal como lo escribe el servicio, con el rol runtime.
REGULARIZATION=$("${RUNTIME[@]}" -Atq -v ON_ERROR_STOP=1 <<SQL | tail -1
SELECT set_config('app.tenant_id','$TENANT',false);
WITH nueva AS (
  INSERT INTO cash_legacy_regularizations (tenant_id, branch_id, currency, custody, amount, reason, operational_date, evidence, created_by)
  SELECT '$TENANT', (SELECT id FROM branches WHERE tenant_id='$TENANT' AND is_main LIMIT 1), 'DOP', 'CASHIER', 1200,
         'Reconocimiento del efectivo anterior al módulo de Caja', CURRENT_DATE, '{"payments": 1}'::jsonb, '$OWNER'
  RETURNING id
)
SELECT id FROM nueva;
SQL
)
[[ "$REGULARIZATION" =~ ^[0-9a-f-]{36}$ ]] || fail "no se pudo abrir el expediente del saldo histórico: $REGULARIZATION."
"${RUNTIME[@]}" -q -v ON_ERROR_STOP=1 <<SQL >/dev/null 2>&1 || fail "el runtime no pudo asentar el reconocimiento."
SELECT set_config('app.tenant_id','$TENANT',false);
BEGIN;
INSERT INTO accounting_events (id, tenant_id, branch_id, operation_type, source_type, source_id, business_date, currency, amount, description, status, idempotency_key, created_by)
VALUES ('dddddddd-dddd-4ddd-8ddd-ddddddddd128', '$TENANT', (SELECT id FROM branches WHERE tenant_id='$TENANT' AND is_main LIMIT 1), 'LEGACY_CASH_REGULARIZATION', 'cash_legacy_regularization', '$REGULARIZATION', CURRENT_DATE, 'DOP', 1200, 'Reconocimiento del efectivo histórico', 'PENDING', 'LEGACY_CASH_REGULARIZATION:cash_legacy_regularization:$REGULARIZATION', '$OWNER');
INSERT INTO accounting_journal_entries (id, tenant_id, branch_id, entry_kind, operation_type, source_type, source_id, currency, operational_date, period_id, amount, description, idempotency_key, created_by, event_id)
VALUES ('dddddddd-dddd-4ddd-8ddd-ddddddddd129', '$TENANT', (SELECT id FROM branches WHERE tenant_id='$TENANT' AND is_main LIMIT 1), 'POSTING', 'LEGACY_CASH_REGULARIZATION', 'cash_legacy_regularization', '$REGULARIZATION', 'DOP', CURRENT_DATE, (SELECT id FROM accounting_periods WHERE tenant_id='$TENANT'), 1200, 'Reconocimiento del efectivo histórico', 'LEGACY_CASH_REGULARIZATION:cash_legacy_regularization:$REGULARIZATION', '$OWNER', 'dddddddd-dddd-4ddd-8ddd-ddddddddd128');
INSERT INTO accounting_journal_lines (tenant_id, entry_id, account_id, direction, amount, branch_id)
SELECT '$TENANT', 'dddddddd-dddd-4ddd-8ddd-ddddddddd129', cuenta.id, linea.direction, 1200, (SELECT id FROM branches WHERE tenant_id='$TENANT' AND is_main LIMIT 1)
  FROM (VALUES ('1195','DEBIT'), ('1105','CREDIT')) AS linea(code, direction)
  JOIN accounting_chart_of_accounts cuenta ON cuenta.tenant_id='$TENANT' AND cuenta.code = linea.code;
UPDATE accounting_events SET status='POSTED', journal_entry_id='dddddddd-dddd-4ddd-8ddd-ddddddddd129', posted_at=now() WHERE id='dddddddd-dddd-4ddd-8ddd-ddddddddd128';
COMMIT;
SQL
[[ "$(saldo 1105)" == "0.00" ]] || fail "reconocido el saldo histórico, la cuenta de caja debía quedar en cero: $(saldo 1105)."
[[ "$(saldo 1195)" == "1200.00" ]] || fail "el saldo histórico debía quedar en su propia cuenta."
[[ "$(query "SELECT count(*) FROM accounting_journal_lines l JOIN accounting_chart_of_accounts a ON a.id=l.account_id WHERE a.account_type IN ('INCOME','EXPENSE')")" == "0" ]] \
  || fail "reconocer un saldo histórico no reconoce ingreso ni gasto."
[[ "$(query "SELECT string_agg(a.code || ':' || l.direction, ',' ORDER BY l.direction DESC) FROM accounting_journal_lines l JOIN accounting_chart_of_accounts a ON a.id=l.account_id WHERE l.entry_id='$EN_PAYMENT'")" == "1105:DEBIT,1200:CREDIT" ]] \
  || fail "el asiento del cobro histórico fue alterado."
BLOQUEADORES="$(bloqueadores)"
grep -q 'PENDING_LEGACY_CASH' <<<"$BLOQUEADORES" \
  && fail "reconocido el saldo, ya no puede seguir bloqueando: $BLOQUEADORES"
grep -q 'CASH_RECONCILIATION_MISMATCH' <<<"$BLOQUEADORES" \
  && fail "reconocido el saldo, la caja debía cuadrar: $BLOQUEADORES"
info "M-legacy: reconocido, la conciliación cuadra y el original queda intacto."

# Idempotencia: ya no queda nada pendiente que reconocer.
PENDIENTE="$(query "WITH control AS (SELECT account_id FROM accounting_account_roles WHERE tenant_id='$TENANT' AND role_code IN ('VAULT_CASH_CONTROL','CASHIER_CASH_CONTROL','OFFICER_CASH_CONTROL') AND status='ACTIVE'), historico AS (SELECT coalesce(sum(CASE WHEN l.direction='DEBIT' THEN l.amount ELSE -l.amount END),0) AS importe FROM accounting_journal_lines l JOIN accounting_journal_entries e ON e.id=l.entry_id JOIN payments p ON p.id=e.source_id WHERE e.source_type='payment' AND p.cash_link_status='LEGACY_UNLINKED' AND p.cash_session_id IS NULL AND l.account_id IN (SELECT account_id FROM control)), reconocido AS (SELECT coalesce(sum(amount),0) AS importe FROM cash_legacy_regularizations WHERE tenant_id='$TENANT' AND status='POSTED') SELECT (historico.importe - reconocido.importe)::numeric(18,2)::text FROM historico, reconocido")"
[[ "$PENDIENTE" == "0.00" ]] || fail "tras el trámite no puede quedar saldo histórico pendiente: $PENDIENTE."

# El expediente no se edita ni se borra.
salida="$("${RUNTIME[@]}" -Atqc "SELECT set_config('app.tenant_id','$TENANT',false); UPDATE cash_legacy_regularizations SET amount = amount + 1 WHERE id='$REGULARIZATION'" 2>&1 || true)"
grep -q 'CASH_LEGACY_REGULARIZATION_IMMUTABLE' <<<"$salida" || fail "el expediente del saldo histórico debía ser inmutable."
salida="$("${RUNTIME[@]}" -Atqc "SELECT set_config('app.tenant_id','$TENANT',false); DELETE FROM cash_legacy_regularizations WHERE id='$REGULARIZATION'" 2>&1 || true)"
grep -q 'CASH_LEGACY_REGULARIZATION_CANNOT_BE_DELETED' <<<"$salida" || fail "el expediente del saldo histórico no se borra."

# ---------------------------------------------------------------------------
# Verificaciones de solo lectura y reaplicación idempotente.
# ---------------------------------------------------------------------------
for version in 120 121 122 124 125 126 127 128; do
  for verification in "$DATABASE_DIR"/algocredito_verify_"$version"_*.sql; do
    [[ -f "$verification" ]] || continue
    "${PSQL[@]}" -c "SET default_transaction_read_only = on" -f "$verification" >/dev/null 2>"$WORK_DIR/verify.err" \
      || { tail -3 "$WORK_DIR/verify.err" >&2; fail "verify $version falló."; }
  done
done
[[ "$("${PSQL[@]}" -Atqc "SELECT count(*) FROM pg_class WHERE relname IN ('accounting_events','accounting_journal_entries','cash_legacy_regularizations') AND relforcerowsecurity")" == "3" ]] \
  || fail "la RLS forzada dejó de estar activa."
info "Verificaciones 120–128 en solo lectura, reaplicación idempotente y RLS forzada intacta."

printf 'OK legacy/tránsito 128: efectivo histórico reconocido por su trámite y efectivo en camino en su tránsito.\n'
