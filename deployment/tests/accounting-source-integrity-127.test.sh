#!/usr/bin/env bash
#
# La migración 127 frente al rol runtime de producción, con el dueño del
# esquema separado de la aplicación (como install.sh).
#
# Cubre los dos defectos que la auditoría posterior a la 124 encontró:
#
#   H5-A  el rol de la aplicación creaba `pg_temp.payments` con una fila
#         inventada y la comprobación del origen —que leía `payments` sin
#         calificar y sin `search_path` propio— la daba por buena, así que
#         podía fabricar un hecho contable y su asiento sobre un origen
#         inexistente;
#   H5-B  nada impedía un segundo hecho contable sobre un cobro ya
#         contabilizado usando otra `idempotency_key`.
#
# Se comprueba además que la migración ABORTA si la base ya trae duplicados
# (no los corrige), que resuelto el duplicado a mano sí aplica, y que después
# el camino honesto sigue intacto: un hecho, un asiento, balanza cuadrada,
# mayor sin contaminar y cierre formal con su rastro.
set -Eeuo pipefail

TEST_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd -- "$TEST_DIR/../.." && pwd)"
DATABASE_DIR="$REPO_ROOT/database"

fail() { printf 'FALLO integridad 127: %s\n' "$*" >&2; exit 1; }
info() { printf '[integridad-127] %s\n' "$*"; }

for tool in initdb pg_ctl psql pg_restore sha256sum; do
  command -v "$tool" >/dev/null || { info "OMITIDA: falta $tool en esta máquina."; exit 0; }
done
BASELINE="$DATABASE_DIR/algocredito_baseline_v126.backup"
[[ -f "$BASELINE" ]] || fail "falta $BASELINE."
[[ "$(sha256sum "$BASELINE" | cut -d' ' -f1)" == "$(cut -d' ' -f1 "$BASELINE.sha256")" ]] \
  || fail "checksum del baseline v126 inválido."

WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/algocredito-si127.XXXXXX")"
SOCKET="$(mktemp -d /tmp/acsi127.XXXXXX)"
CLUSTER="$WORK_DIR/pg"; PORT="$((55000 + RANDOM % 900))"
cleanup() { if [[ -n "${KEEP_SI127:-}" ]]; then echo "KEEP: $MIGRATOR_URL"; return; fi; pg_ctl -D "$CLUSTER" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK_DIR" "$SOCKET"; }
trap cleanup EXIT INT TERM
initdb -D "$CLUSTER" -U postgres --auth=trust --no-locale >/dev/null 2>&1 || fail "no se pudo inicializar el clúster."
pg_ctl -D "$CLUSTER" -o "-F -p $PORT -k $SOCKET" -l "$WORK_DIR/postgres.log" -w start >/dev/null \
  || fail "no se pudo arrancar el clúster."
ADMIN="postgresql://postgres@localhost:$PORT/postgres?host=$SOCKET"
psql "$ADMIN" -X -v ON_ERROR_STOP=1 -Atqc "CREATE ROLE app_migrator LOGIN NOSUPERUSER NOBYPASSRLS" >/dev/null
psql "$ADMIN" -X -v ON_ERROR_STOP=1 -Atqc "CREATE ROLE app_runtime LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE" >/dev/null
psql "$ADMIN" -X -v ON_ERROR_STOP=1 -Atqc "CREATE DATABASE app_si127 OWNER app_migrator" >/dev/null
MIGRATOR_URL="postgresql://app_migrator@localhost:$PORT/app_si127?host=$SOCKET"
RUNTIME_URL="postgresql://app_runtime@localhost:$PORT/app_si127?host=$SOCKET"
export PGOPTIONS='-c client_min_messages=warning'
PSQL=(psql "$MIGRATOR_URL" -X -v ON_ERROR_STOP=1 -P pager=off)
RUNTIME=(psql "$RUNTIME_URL" -X -P pager=off)
pg_restore --exit-on-error --single-transaction --no-owner --no-privileges --dbname="$MIGRATOR_URL" "$BASELINE" \
  || fail "el baseline v126 no se pudo restaurar."
[[ "$("${PSQL[@]}" -Atqc 'SELECT max(version) FROM schema_migrations')" == "126" ]] || fail "el baseline no está en 126."

"${PSQL[@]}" -q 2>/dev/null <<SQL || fail "no se pudieron conceder los privilegios runtime."
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT CONNECT ON DATABASE app_si127 TO app_runtime;
GRANT USAGE ON SCHEMA public TO app_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO app_runtime;
GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA public TO app_runtime;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO app_runtime;
REVOKE UPDATE, DELETE ON accounting_periods FROM app_runtime;
REVOKE INSERT, UPDATE, DELETE ON accounting_period_transitions FROM app_runtime;
REVOKE EXECUTE ON FUNCTION accounting_period_transition_124(uuid, uuid, varchar, uuid, varchar, jsonb) FROM app_runtime;
SQL

# ---------------------------------------------------------------------------
# Una empresa con un desembolso y un cobro ya contabilizados, y —como traía la
# base defectuosa— un segundo hecho contable sobre el mismo cobro.
# ---------------------------------------------------------------------------
TENANT=11111111-1111-4111-8111-111111111127
OWNER=22222222-2222-4222-8222-222222222127
ROLE=44444444-4444-4444-8444-444444444127
POLICY=55555555-5555-4555-8555-555555555127
CLIENT=66666666-6666-4666-8666-666666666127
LOAN=77777777-7777-4777-8777-777777777127
PAYMENT=88888888-8888-4888-8888-888888888127
DISBURSEMENT=88888888-8888-4888-8888-888888888128
ACC_BANK=aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaa127
ACC_RECEIVABLE=aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaa128
ACC_INTEREST=aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaa129
ACC_LATE=aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaa130
ACC_CHARGES=aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaa131
ACC_EXPENSE=aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaa132
EV_PAYMENT=bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbb127
EN_PAYMENT=bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbb128
EV_DISB=bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbb129
EN_DISB=bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbb130
EV_DUPLICATE=bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbb131

"${PSQL[@]}" -q <<SQL || fail "no se pudo sembrar la empresa."
BEGIN;
SELECT set_config('app.tenant_id', '$TENANT', false);
INSERT INTO organizations (id, name, slug, currency, timezone, cash_module_enabled) VALUES ('$TENANT', 'Integridad 127', 'integridad-127', 'DOP', 'America/Santo_Domingo', false);
INSERT INTO users (id, name, email, username, password_hash) VALUES ('$OWNER', 'Propietario', 'owner-si127@example.test', 'owner-si127', 'x');
INSERT INTO roles (id, tenant_id, code, name, permissions, is_system, is_owner) VALUES ('$ROLE', '$TENANT', 'OWNER', 'Propietario', ARRAY['*']::text[], true, true);
INSERT INTO memberships (tenant_id, user_id, role, role_id) VALUES ('$TENANT', '$OWNER', 'OWNER', '$ROLE');
INSERT INTO tenant_policy_versions (id, tenant_id, version, config, config_hash, change_reason) VALUES ('$POLICY', '$TENANT', 1, '{}'::jsonb, repeat('0', 64), 'Política de prueba');
UPDATE organizations SET current_policy_version_id = '$POLICY' WHERE id = '$TENANT';
UPDATE branches SET currency = 'DOP' WHERE tenant_id = '$TENANT' AND is_main;
INSERT INTO accounting_chart_of_accounts (id, tenant_id, code, name, account_type, normal_balance, created_by, controlled_by) VALUES
  ('$ACC_BANK', '$TENANT', '1120', 'Bancos', 'ASSET', 'DEBIT', '$OWNER', 'BANK'),
  ('$ACC_RECEIVABLE', '$TENANT', '1200', 'Cartera', 'ASSET', 'DEBIT', '$OWNER', 'LOANS'),
  ('$ACC_INTEREST', '$TENANT', '4100', 'Ingresos por interés', 'INCOME', 'CREDIT', '$OWNER', NULL),
  ('$ACC_LATE', '$TENANT', '4200', 'Ingresos por mora', 'INCOME', 'CREDIT', '$OWNER', NULL),
  ('$ACC_CHARGES', '$TENANT', '4300', 'Ingresos por cargos', 'INCOME', 'CREDIT', '$OWNER', NULL),
  ('$ACC_EXPENSE', '$TENANT', '5900', 'Gastos varios', 'EXPENSE', 'DEBIT', '$OWNER', NULL);
INSERT INTO accounting_account_roles (tenant_id, branch_id, role_code, currency, account_id, change_reason, created_by) VALUES
  ('$TENANT', NULL, 'LOAN_PRINCIPAL_RECEIVABLE', 'DOP', '$ACC_RECEIVABLE', 'Semilla', '$OWNER'),
  ('$TENANT', NULL, 'INTEREST_INCOME', 'DOP', '$ACC_INTEREST', 'Semilla', '$OWNER'),
  ('$TENANT', NULL, 'LATE_FEE_INCOME', 'DOP', '$ACC_LATE', 'Semilla', '$OWNER'),
  ('$TENANT', NULL, 'OTHER_CHARGE_INCOME', 'DOP', '$ACC_CHARGES', 'Semilla', '$OWNER'),
  ('$TENANT', NULL, 'PAYMENT_BANK_CONTROL', 'DOP', '$ACC_BANK', 'Semilla', '$OWNER'),
  ('$TENANT', NULL, 'PAYMENT_CASH_CONTROL', 'DOP', '$ACC_BANK', 'Semilla', '$OWNER');
INSERT INTO accounting_periods (tenant_id, period_start, period_end, status)
VALUES ('$TENANT', date_trunc('month', CURRENT_DATE)::date, (date_trunc('month', CURRENT_DATE) + interval '1 month' - interval '1 day')::date, 'OPEN');
INSERT INTO clients (id, tenant_id, first_name, last_name, phone, created_by, reviewed_by, reviewed_at, approval_status, status, policy_version_id, policy_snapshot, origin_branch_id, servicing_branch_id)
VALUES ('$CLIENT', '$TENANT', 'Luis', 'Mejía', '8095550127', '$OWNER', '$OWNER', CURRENT_TIMESTAMP, 'APPROVED', 'ACTIVE', '$POLICY', '{}', (SELECT id FROM branches WHERE tenant_id = '$TENANT' AND is_main LIMIT 1), (SELECT id FROM branches WHERE tenant_id = '$TENANT' AND is_main LIMIT 1));
INSERT INTO loans (id, tenant_id, client_id, loan_number, principal, annual_interest_rate, installment_count, frequency, disbursement_date, first_payment_date, planned_first_payment_date, total_interest, total_payable, status, created_by, currency, policy_version_id, policy_snapshot, product_snapshot, origin_branch_id, servicing_branch_id)
VALUES ('$LOAN', '$TENANT', '$CLIENT', 'SI-127', 1000, 12, 2, 'MONTHLY', CURRENT_DATE, CURRENT_DATE + 30, CURRENT_DATE + 30, 16, 1016, 'ACTIVE', '$OWNER', 'DOP', '$POLICY', '{}', '{}', (SELECT id FROM branches WHERE tenant_id = '$TENANT' AND is_main LIMIT 1), (SELECT id FROM branches WHERE tenant_id = '$TENANT' AND is_main LIMIT 1));
INSERT INTO loan_disbursements (id, tenant_id, loan_id, idempotency_key, request_hash, operational_date, disbursed_by, method, amount, currency, branch_id)
VALUES ('$DISBURSEMENT', '$TENANT', '$LOAN', gen_random_uuid(), repeat('b', 64), CURRENT_DATE, '$OWNER', 'TRANSFER', 1000, 'DOP', (SELECT id FROM branches WHERE tenant_id = '$TENANT' AND is_main LIMIT 1));
INSERT INTO payments (id, tenant_id, loan_id, receipt_number, currency, amount, payment_date, method, payment_type, received_by, status, operational_date, balance_before, balance_after, recorded_by, collection_branch_id, collection_branch_source, payment_channel, cash_link_status, synchronized_at)
VALUES ('$PAYMENT', '$TENANT', '$LOAN', 'SI-127-0001', 'DOP', 100, CURRENT_TIMESTAMP, 'TRANSFER', 'INSTALLMENT', '$OWNER', 'CONFIRMED', CURRENT_DATE, 1016, 916, '$OWNER', (SELECT id FROM branches WHERE tenant_id = '$TENANT' AND is_main LIMIT 1), 'LOAN_SERVICING_BRANCH', 'BANK', 'DIRECT_OWNER', CURRENT_TIMESTAMP);
INSERT INTO payment_allocations (tenant_id, payment_id, installment_number_snapshot, amount, principal_amount, interest_amount, late_fee_amount, charges_amount, other_amount)
VALUES ('$TENANT', '$PAYMENT', 1, 100, 100, 0, 0, 0, 0);
INSERT INTO accounting_events (id, tenant_id, branch_id, operation_type, source_type, source_id, business_date, currency, amount, description, status, idempotency_key, created_by) VALUES
  ('$EV_DISB', '$TENANT', (SELECT id FROM branches WHERE tenant_id = '$TENANT' AND is_main LIMIT 1), 'LOAN_DISBURSEMENT', 'loan_disbursement', '$DISBURSEMENT', CURRENT_DATE, 'DOP', 1000, 'Desembolso', 'PENDING', 'LOAN_DISBURSEMENT:loan_disbursement:$DISBURSEMENT', '$OWNER'),
  ('$EV_PAYMENT', '$TENANT', (SELECT id FROM branches WHERE tenant_id = '$TENANT' AND is_main LIMIT 1), 'LOAN_PAYMENT_BANK', 'payment', '$PAYMENT', CURRENT_DATE, 'DOP', 100, 'Cobro', 'PENDING', 'LOAN_PAYMENT_BANK:payment:$PAYMENT', '$OWNER');
INSERT INTO accounting_journal_entries (id, tenant_id, branch_id, entry_kind, operation_type, source_type, source_id, currency, operational_date, period_id, amount, description, idempotency_key, created_by, event_id) VALUES
  ('$EN_DISB', '$TENANT', (SELECT id FROM branches WHERE tenant_id = '$TENANT' AND is_main LIMIT 1), 'POSTING', 'LOAN_DISBURSEMENT', 'loan_disbursement', '$DISBURSEMENT', 'DOP', CURRENT_DATE, (SELECT id FROM accounting_periods WHERE tenant_id = '$TENANT'), 1000, 'Desembolso', 'LOAN_DISBURSEMENT:loan_disbursement:$DISBURSEMENT', '$OWNER', '$EV_DISB'),
  ('$EN_PAYMENT', '$TENANT', (SELECT id FROM branches WHERE tenant_id = '$TENANT' AND is_main LIMIT 1), 'POSTING', 'LOAN_PAYMENT_BANK', 'payment', '$PAYMENT', 'DOP', CURRENT_DATE, (SELECT id FROM accounting_periods WHERE tenant_id = '$TENANT'), 100, 'Cobro', 'LOAN_PAYMENT_BANK:payment:$PAYMENT', '$OWNER', '$EV_PAYMENT');
INSERT INTO accounting_journal_lines (tenant_id, entry_id, account_id, direction, amount, branch_id)
SELECT '$TENANT'::uuid, l.entry_id::uuid, l.account_id::uuid, l.direction, l.amount, b.id
  FROM (VALUES ('$EN_DISB', '$ACC_RECEIVABLE', 'DEBIT', 1000), ('$EN_DISB', '$ACC_BANK', 'CREDIT', 1000),
               ('$EN_PAYMENT', '$ACC_BANK', 'DEBIT', 100), ('$EN_PAYMENT', '$ACC_RECEIVABLE', 'CREDIT', 100)) AS l (entry_id, account_id, direction, amount)
  CROSS JOIN (SELECT id FROM branches WHERE tenant_id = '$TENANT' AND is_main LIMIT 1) b;
UPDATE accounting_events SET status = 'POSTED', journal_entry_id = '$EN_DISB', posted_at = CURRENT_TIMESTAMP WHERE id = '$EV_DISB';
UPDATE accounting_events SET status = 'POSTED', journal_entry_id = '$EN_PAYMENT', posted_at = CURRENT_TIMESTAMP WHERE id = '$EV_PAYMENT';
-- El defecto H5-B tal como la 126 lo permitía: otro hecho contable vivo sobre
-- el mismo cobro, con otra idempotency_key.
INSERT INTO accounting_events (id, tenant_id, branch_id, operation_type, source_type, source_id, business_date, currency, amount, description, status, idempotency_key, created_by)
VALUES ('$EV_DUPLICATE', '$TENANT', (SELECT id FROM branches WHERE tenant_id = '$TENANT' AND is_main LIMIT 1), 'LOAN_PAYMENT', 'payment', '$PAYMENT', CURRENT_DATE, 'DOP', 999, 'Segundo hecho del mismo cobro', 'PENDING', 'LOAN_PAYMENT:payment:$PAYMENT', '$OWNER');
COMMIT;
SQL

query() { "${PSQL[@]}" -Atqc "SELECT set_config('app.tenant_id','$TENANT',false); $1" | tail -1; }
[[ "$(query "SELECT count(*) FROM accounting_events WHERE source_id='$PAYMENT'")" == "2" ]] \
  || fail "la siembra debía dejar dos hechos contables sobre el mismo cobro."

apply_from_127() {
  for file in $(ls "$DATABASE_DIR" | sed -nE 's/^(algocredito_upgrade_([0-9]{3})_.*\.sql)$/\2 \1/p' | sort -n | awk '$1 >= 127 { print $2 }'); do
    "${PSQL[@]}" -q -f "$DATABASE_DIR/$file" >/dev/null 2>"$WORK_DIR/migration.err" \
      || { printf 'ULTIMO_ERROR=%s\n' "$file"; cat "$WORK_DIR/migration.err"; return 1; }
  done
  return 0
}

# ---------------------------------------------------------------------------
# 1. Con duplicados, la migración aborta y no toca nada.
# ---------------------------------------------------------------------------
if salida="$(apply_from_127 2>&1)"; then
  fail "la 127 debía abortar con un cobro que ya tenía dos hechos contables."
fi
grep -q 'MIGRACION 127 ABORTADA' <<<"$salida" || { printf '%s\n' "$salida" | tail -5 >&2; fail "la 127 abortó por otro motivo."; }
[[ "$("${PSQL[@]}" -Atqc 'SELECT max(version) FROM schema_migrations')" == "126" ]] \
  || fail "una migración abortada no puede avanzar el esquema."
[[ "$("${PSQL[@]}" -Atqc "SELECT count(*) FROM pg_indexes WHERE indexname LIKE '%\_127'")" == "0" ]] \
  || fail "una migración abortada no puede dejar índices."
info "Con duplicados la 127 aborta y deja la base intacta."

# ---------------------------------------------------------------------------
# 2. Resuelto el duplicado a mano (decisión contable), la 127 aplica.
# ---------------------------------------------------------------------------
"${PSQL[@]}" -q -c "SELECT set_config('app.tenant_id','$TENANT',false); DELETE FROM accounting_events WHERE id='$EV_DUPLICATE'" >/dev/null 2>&1 \
  || "${PSQL[@]}" -q -c "SELECT set_config('app.tenant_id','$TENANT',false); ALTER TABLE accounting_events DISABLE TRIGGER accounting_event_guard_121; DELETE FROM accounting_events WHERE id='$EV_DUPLICATE'; ALTER TABLE accounting_events ENABLE TRIGGER accounting_event_guard_121;" >/dev/null \
  || fail "no se pudo retirar el hecho contable sobrante."
apply_from_127 >/dev/null || fail "la 127 no aplicó tras resolver el duplicado."
[[ "$("${PSQL[@]}" -Atqc 'SELECT max(version) FROM schema_migrations')" -ge 127 ]] || fail "la 127 no quedó registrada."
info "Resuelto el duplicado, la 127 aplica."

# ---------------------------------------------------------------------------
# 3. H5-A: el rol runtime con sombra en pg_temp no fabrica un origen.
# ---------------------------------------------------------------------------
"${PSQL[@]}" -q 2>/dev/null <<SQL || fail "no se pudieron renovar los privilegios runtime."
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO app_runtime;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO app_runtime;
REVOKE UPDATE, DELETE ON accounting_periods FROM app_runtime;
REVOKE INSERT, UPDATE, DELETE ON accounting_period_transitions FROM app_runtime;
REVOKE EXECUTE ON FUNCTION accounting_period_transition_124(uuid, uuid, varchar, uuid, varchar, jsonb) FROM app_runtime;
SQL
[[ "$("${RUNTIME[@]}" -Atqc "SELECT has_database_privilege('app_runtime', current_database(), 'TEMP')" | tail -1)" == "t" ]] \
  || info "aviso: el runtime no puede crear objetos temporales en esta prueba."

FANTASMA=eeeeeeee-eeee-4eee-8eee-eeeeeeeee127
runtime_sql() { "${RUNTIME[@]}" -Atq <<SQL 2>&1
SELECT set_config('app.tenant_id','$TENANT',false);
$1
SQL
}
salida="$(runtime_sql "
BEGIN;
CREATE TEMP TABLE payments (id uuid, tenant_id uuid);
INSERT INTO pg_temp.payments VALUES ('$FANTASMA','$TENANT');
SELECT 'source_exists=' || accounting_source_exists_124('$TENANT','payment','$FANTASMA')::text;
INSERT INTO accounting_events (tenant_id, branch_id, operation_type, source_type, source_id, business_date, currency, amount, description, status, idempotency_key, created_by)
VALUES ('$TENANT', (SELECT id FROM public.branches WHERE tenant_id='$TENANT' AND is_main LIMIT 1), 'LOAN_PAYMENT', 'payment', '$FANTASMA', CURRENT_DATE, 'DOP', 555, 'fabricado', 'PENDING', 'SOMBRA-1', '$OWNER');
ROLLBACK;")"
grep -q 'source_exists=false' <<<"$salida" \
  || { printf '%s\n' "$salida" >&2; fail "la sombra en pg_temp engañó a la comprobación del origen."; }
grep -q 'ACCOUNTING_SOURCE_NOT_FOUND' <<<"$salida" \
  || { printf '%s\n' "$salida" >&2; fail "con sombra en pg_temp el runtime pudo insertar un hecho sin origen."; }

# La misma sombra, ahora también sobre el período y el plan de cuentas.
salida="$(runtime_sql "
BEGIN;
CREATE TEMP TABLE payments (id uuid, tenant_id uuid);
INSERT INTO pg_temp.payments VALUES ('$FANTASMA','$TENANT');
CREATE TEMP TABLE accounting_periods (LIKE public.accounting_periods INCLUDING ALL);
INSERT INTO pg_temp.accounting_periods (id, tenant_id, period_start, period_end, status, fiscal_year)
  SELECT id, tenant_id, period_start, period_end, 'OPEN', fiscal_year FROM public.accounting_periods WHERE tenant_id='$TENANT';
INSERT INTO accounting_journal_entries (tenant_id, branch_id, entry_kind, operation_type, source_type, source_id, currency, operational_date, period_id, amount, description, idempotency_key, created_by, event_id)
VALUES ('$TENANT', (SELECT id FROM public.branches WHERE tenant_id='$TENANT' AND is_main LIMIT 1), 'POSTING', 'LOAN_PAYMENT', 'payment', '$FANTASMA', 'DOP', CURRENT_DATE, (SELECT id FROM public.accounting_periods WHERE tenant_id='$TENANT'), 555, 'fabricado', 'SOMBRA-2', '$OWNER', '$EV_PAYMENT');
ROLLBACK;")"
grep -q 'ACCOUNTING_SOURCE_NOT_FOUND' <<<"$salida" \
  || { printf '%s\n' "$salida" >&2; fail "con sombra en pg_temp el runtime pudo asentar sobre un origen inexistente."; }
info "H5-A: la sombra en pg_temp no hace existir un hecho de negocio."

# ---------------------------------------------------------------------------
# 4. H5-B: ni un segundo hecho contable sobre un cobro ya contabilizado.
# ---------------------------------------------------------------------------
runtime_rejects() {
  local esperado="$1" sql="$2" salida
  salida="$(runtime_sql "$sql")"
  grep -qE "$esperado" <<<"$salida" || { printf '%s\n' "$salida" >&2; fail "el runtime debía recibir $esperado."; }
}
runtime_rejects 'accounting_event_one_live_per_source_12' \
  "INSERT INTO accounting_events (tenant_id, branch_id, operation_type, source_type, source_id, business_date, currency, amount, description, status, idempotency_key, created_by) VALUES ('$TENANT', (SELECT id FROM public.branches WHERE tenant_id='$TENANT' AND is_main LIMIT 1), 'LOAN_PAYMENT', 'payment', '$PAYMENT', CURRENT_DATE, 'DOP', 999999, 'segundo hecho', 'PENDING', 'OTRA-CLAVE-1', '$OWNER')"
runtime_rejects 'accounting_event_one_live_per_source_12' \
  "INSERT INTO accounting_events (tenant_id, branch_id, operation_type, source_type, source_id, business_date, currency, amount, description, status, idempotency_key, created_by) VALUES ('$TENANT', (SELECT id FROM public.branches WHERE tenant_id='$TENANT' AND is_main LIMIT 1), 'LOAN_PAYMENT_BANK', 'payment', '$PAYMENT', CURRENT_DATE, 'DOP', 999999, 'segundo hecho', 'PENDING', 'OTRA-CLAVE-2', '$OWNER')"
runtime_rejects 'accounting_event_one_live_per_source_12' \
  "INSERT INTO accounting_events (tenant_id, branch_id, operation_type, source_type, source_id, business_date, currency, amount, description, status, idempotency_key, created_by) VALUES ('$TENANT', (SELECT id FROM public.branches WHERE tenant_id='$TENANT' AND is_main LIMIT 1), 'LOAN_DISBURSEMENT', 'loan_disbursement', '$DISBURSEMENT', CURRENT_DATE, 'DOP', 999999, 'segundo hecho', 'PENDING', 'OTRA-CLAVE-3', '$OWNER')"
runtime_rejects 'ACCOUNTING_EVENT_OPERATION_NOT_ALLOWED' \
  "INSERT INTO accounting_events (tenant_id, branch_id, operation_type, source_type, source_id, business_date, currency, amount, description, status, idempotency_key, created_by) VALUES ('$TENANT', (SELECT id FROM public.branches WHERE tenant_id='$TENANT' AND is_main LIMIT 1), 'LOAN_PAYMENT_RECLASSIFICATION', 'payment', '$PAYMENT', CURRENT_DATE, 'DOP', 50, 'reclasificación inventada', 'PENDING', 'OTRA-CLAVE-4', '$OWNER')"
info "H5-B: un hecho de negocio, un hecho contable vivo."

# ---------------------------------------------------------------------------
# 5. El camino honesto intacto: un hecho, un asiento, balanza y mayor limpios.
# ---------------------------------------------------------------------------
[[ "$(query "SELECT count(*) FROM accounting_events WHERE source_type='payment' AND source_id='$PAYMENT'")" == "1" ]] \
  || fail "el cobro debe tener exactamente un hecho contable."
[[ "$(query "SELECT count(*) FROM accounting_journal_entries WHERE source_type='payment' AND source_id='$PAYMENT'")" == "1" ]] \
  || fail "el cobro debe tener exactamente un asiento."
[[ "$(query "SELECT coalesce(sum(CASE WHEN direction='DEBIT' THEN amount ELSE -amount END),0)::numeric(18,2)::text FROM accounting_journal_lines")" == "0.00" ]] \
  || fail "la balanza no cuadra."
[[ "$(query "SELECT coalesce(sum(CASE WHEN l.direction='DEBIT' THEN l.amount ELSE -l.amount END),0)::numeric(18,2)::text FROM accounting_journal_lines l WHERE l.account_id='$ACC_RECEIVABLE'")" == "900.00" ]] \
  || fail "el mayor de la cartera no es 900."
[[ "$(query "SELECT coalesce(sum(CASE WHEN l.direction='DEBIT' THEN l.amount ELSE -l.amount END),0)::numeric(18,2)::text FROM accounting_journal_lines l WHERE l.account_id IN ('$ACC_INTEREST','$ACC_LATE','$ACC_CHARGES','$ACC_EXPENSE')")" == "0.00" ]] \
  || fail "el mayor tiene resultados que ningún hecho de negocio explica."
PERIOD="$(query "SELECT id FROM accounting_periods WHERE tenant_id='$TENANT'")"
[[ "$(query "SELECT accounting_period_blockers_124('$TENANT','$PERIOD')::text")" == "[]" ]] \
  || fail "quedaron bloqueadores: $(query "SELECT accounting_period_blockers_124('$TENANT','$PERIOD')::text")"
[[ "$("${RUNTIME[@]}" -Atqc "SELECT set_config('app.tenant_id','$TENANT',false); SELECT accounting_period_close_124('$TENANT','$PERIOD','$OWNER','Cierre de prueba')->>'closed'" | tail -1)" == "true" ]] \
  || fail "el cierre formal no cerró."
[[ "$(query "SELECT string_agg(previous_status || '→' || next_status, ',' ORDER BY created_at) FROM accounting_period_transitions WHERE period_id='$PERIOD'")" == "OPEN→CLOSING,CLOSING→CLOSED" ]] \
  || fail "el cierre no dejó su rastro."
info "Un hecho, un asiento, balanza cuadrada, mayor sin resultados inventados y cierre con rastro."

# ---------------------------------------------------------------------------
# 6. Verificaciones de solo lectura y reaplicación idempotente.
# ---------------------------------------------------------------------------
# La 123 es de usuarios y su verificación no acepta baseline; migrate.sh solo
# ejecuta las de las versiones aplicadas, y aquí la única aplicada antes de la
# 127 es el propio baseline.
for version in 120 121 122 124 125 126 127; do
  for verification in "$DATABASE_DIR"/algocredito_verify_"$version"_*.sql; do
    [[ -f "$verification" ]] || continue
    "${PSQL[@]}" -c "SET default_transaction_read_only = on" -f "$verification" >/dev/null 2>"$WORK_DIR/verify.err" \
      || { tail -3 "$WORK_DIR/verify.err" >&2; fail "verify $version falló."; }
  done
done
antes="$(query "SELECT count(*) FROM accounting_events")"
"${PSQL[@]}" -q -f "$DATABASE_DIR/algocredito_upgrade_127_accounting_source_integrity.sql" >/dev/null \
  || fail "reaplicar la 127 falló."
[[ "$(query "SELECT count(*) FROM accounting_events")" == "$antes" ]] || fail "reaplicar la 127 cambió datos."
[[ "$("${PSQL[@]}" -Atqc "SELECT count(*) FROM pg_class WHERE relname IN ('accounting_events','accounting_journal_entries','accounting_journal_lines') AND relforcerowsecurity")" == "3" ]] \
  || fail "la RLS forzada dejó de estar activa."
info "Verificaciones 120–127 en solo lectura, reaplicación idempotente y RLS forzada intacta."

printf 'OK integridad 127: origen a prueba de pg_temp y un hecho contable vivo por hecho de negocio.\n'
