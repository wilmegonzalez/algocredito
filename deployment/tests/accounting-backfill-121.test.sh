#!/usr/bin/env bash
#
# La migración 121 sobre datos anteriores a ella, aplicada como en producción.
#
# Un clúster temporal restaura el baseline v120, se siembra una empresa con un
# workout aplicado que cambió la cartera, otro que no, un desembolso interno
# marcado como real y una nómina aprobada —el estado que dejaba el código
# anterior a la 121— y se aplican en orden todas las migraciones desde la 121.
# Después se comprueba, con contexto de empresa (RLS forzada, sin BYPASSRLS):
#
#   - el workout con cambio tiene su evento UNMAPPED con sus componentes y su
#     pendiente en la cola; el que no cambió queda NO_GL_EFFECT;
#   - el desembolso interno pasa a WORKOUT_RESTRUCTURE_INTERNAL / INTERNAL;
#   - la nómina aprobada tiene su devengo UNMAPPED;
#   - la RLS forzada sigue activa en todo lo que la migración tocó;
#   - repetir la última migración no duplica nada.
#
# Antes vivía como prueba PostgreSQL del backend re-ejecutando la 121 sobre el
# clúster de pruebas ya migrado; eso no es un escenario real (una migración
# anterior sobre un esquema más nuevo) y dejaba de funcionar en cuanto la 122
# añadió vocabulario. Aquí se ejecuta como migrate.sh: en orden, una vez.
set -Eeuo pipefail

TEST_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd -- "$TEST_DIR/../.." && pwd)"
DATABASE_DIR="$REPO_ROOT/outputs/algocredito-database"

fail() { printf 'FALLO backfill 121: %s\n' "$*" >&2; exit 1; }
info() { printf '[backfill-121] %s\n' "$*"; }

for tool in initdb pg_ctl createdb psql pg_restore sha256sum; do
  command -v "$tool" >/dev/null || { info "OMITIDA: falta $tool en esta máquina."; exit 0; }
done
BASELINE="$DATABASE_DIR/algocredito_baseline_v120.backup"
[[ -f "$BASELINE" ]] || fail "falta $BASELINE."
[[ "$(sha256sum "$BASELINE" | cut -d' ' -f1)" == "$(cut -d' ' -f1 "$BASELINE.sha256")" ]] \
  || fail "checksum del baseline v120 inválido."

WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/algocredito-backfill.XXXXXX")"
CLUSTER="$WORK_DIR/pg"; SOCKET="$WORK_DIR/socket"; PORT="$((55000 + RANDOM % 900))"
mkdir -p "$SOCKET"
cleanup() { pg_ctl -D "$CLUSTER" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK_DIR"; }
trap cleanup EXIT INT TERM
initdb -D "$CLUSTER" --auth=trust --no-locale >/dev/null 2>&1 || fail "no se pudo inicializar el clúster."
pg_ctl -D "$CLUSTER" -o "-F -p $PORT -k $SOCKET" -l "$WORK_DIR/postgres.log" -w start >/dev/null \
  || fail "no se pudo arrancar el clúster."
createdb -h "$SOCKET" -p "$PORT" app_backfill || fail "no se pudo crear la base."
URL="postgresql://$(id -un)@localhost:$PORT/app_backfill?host=$SOCKET"
export PGOPTIONS='-c client_min_messages=warning'
PSQL=(psql "$URL" -X -v ON_ERROR_STOP=1 -P pager=off)
pg_restore --exit-on-error --single-transaction --no-owner --no-privileges --dbname="$URL" "$BASELINE" \
  || fail "el baseline v120 no se pudo restaurar."
[[ "$("${PSQL[@]}" -Atqc 'SELECT max(version) FROM schema_migrations')" == "120" ]] || fail "el baseline no está en 120."

# ---------------------------------------------------------------------------
# Datos "anteriores a la 121". El dueño del esquema está sujeto a RLS forzada:
# cada sentencia lleva el contexto de la empresa.
# ---------------------------------------------------------------------------
TENANT=11111111-1111-4111-8111-111111111111
OWNER=22222222-2222-4222-8222-222222222222
ROLE=44444444-4444-4444-8444-444444444444
POLICY=55555555-5555-4555-8555-555555555555
CLIENT=66666666-6666-4666-8666-666666666666
LOAN_OLD_A=77777777-7777-4777-8777-777777777771
LOAN_NEW_A=77777777-7777-4777-8777-777777777772
LOAN_OLD_B=77777777-7777-4777-8777-777777777773
LOAN_NEW_B=77777777-7777-4777-8777-777777777774
WORKOUT_A=88888888-8888-4888-8888-888888888881
WORKOUT_B=88888888-8888-4888-8888-888888888882
EMPLOYEE=99999999-9999-4999-8999-999999999991
PERIOD=99999999-9999-4999-8999-999999999992
ACCOUNT_VAULT=aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1
ACCOUNT_BANK=aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2
ACC_PERIOD=aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3
EVENT=aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa4
ENTRY=aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa5
MOVEMENT=aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa6

"${PSQL[@]}" -q <<SQL || fail "no se pudo sembrar la empresa."
BEGIN;
SELECT set_config('app.tenant_id', '$TENANT', false);
INSERT INTO organizations (id, name, slug, currency, timezone) VALUES ('$TENANT', 'Backfill 121', 'backfill-121', 'DOP', 'America/Santo_Domingo');
INSERT INTO users (id, name, email, username, password_hash) VALUES ('$OWNER', 'Propietario', 'owner-backfill@example.test', 'owner-backfill', 'x');
INSERT INTO roles (id, tenant_id, code, name, permissions, is_system, is_owner) VALUES ('$ROLE', '$TENANT', 'OWNER', 'Propietario', ARRAY['*']::text[], true, true);
INSERT INTO memberships (tenant_id, user_id, role, role_id) VALUES ('$TENANT', '$OWNER', 'OWNER', '$ROLE');
INSERT INTO tenant_policy_versions (id, tenant_id, version, config, config_hash, change_reason) VALUES ('$POLICY', '$TENANT', 1, '{}'::jsonb, repeat('0', 64), 'Política de prueba');
UPDATE organizations SET current_policy_version_id = '$POLICY' WHERE id = '$TENANT';
-- La sucursal principal la crea la propia alta de la empresa (disparador).
UPDATE branches SET currency = 'DOP' WHERE tenant_id = '$TENANT' AND is_main;
INSERT INTO clients (id, tenant_id, first_name, last_name, phone, created_by, reviewed_by, reviewed_at, approval_status, status, policy_version_id, policy_snapshot, origin_branch_id, servicing_branch_id)
VALUES ('$CLIENT', '$TENANT', 'Luis', 'Mejía', '8095550104', '$OWNER', '$OWNER', CURRENT_TIMESTAMP, 'APPROVED', 'ACTIVE', '$POLICY', '{}', (SELECT id FROM branches WHERE tenant_id = '$TENANT' AND is_main LIMIT 1), (SELECT id FROM branches WHERE tenant_id = '$TENANT' AND is_main LIMIT 1));
INSERT INTO loans (id, tenant_id, client_id, loan_number, principal, annual_interest_rate, installment_count, frequency, disbursement_date, first_payment_date, planned_first_payment_date, total_interest, total_payable, status, created_by, currency, policy_version_id, policy_snapshot, product_snapshot, origin_branch_id, servicing_branch_id)
VALUES
  ('$LOAN_OLD_A', '$TENANT', '$CLIENT', 'BF-A-OLD', 200, 12, 2, 'MONTHLY', CURRENT_DATE, CURRENT_DATE + 30, CURRENT_DATE + 30, 0, 200, 'CANCELED', '$OWNER', 'DOP', '$POLICY', '{}', '{}', (SELECT id FROM branches WHERE tenant_id = '$TENANT' AND is_main LIMIT 1), (SELECT id FROM branches WHERE tenant_id = '$TENANT' AND is_main LIMIT 1)),
  ('$LOAN_NEW_A', '$TENANT', '$CLIENT', 'BF-A-NEW', 230, 12, 2, 'MONTHLY', CURRENT_DATE, CURRENT_DATE + 30, CURRENT_DATE + 30, 0, 230, 'ACTIVE', '$OWNER', 'DOP', '$POLICY', '{}', '{}', (SELECT id FROM branches WHERE tenant_id = '$TENANT' AND is_main LIMIT 1), (SELECT id FROM branches WHERE tenant_id = '$TENANT' AND is_main LIMIT 1)),
  ('$LOAN_OLD_B', '$TENANT', '$CLIENT', 'BF-B-OLD', 300, 12, 2, 'MONTHLY', CURRENT_DATE, CURRENT_DATE + 30, CURRENT_DATE + 30, 0, 300, 'CANCELED', '$OWNER', 'DOP', '$POLICY', '{}', '{}', (SELECT id FROM branches WHERE tenant_id = '$TENANT' AND is_main LIMIT 1), (SELECT id FROM branches WHERE tenant_id = '$TENANT' AND is_main LIMIT 1)),
  ('$LOAN_NEW_B', '$TENANT', '$CLIENT', 'BF-B-NEW', 300, 12, 2, 'MONTHLY', CURRENT_DATE, CURRENT_DATE + 30, CURRENT_DATE + 30, 0, 300, 'ACTIVE', '$OWNER', 'DOP', '$POLICY', '{}', '{}', (SELECT id FROM branches WHERE tenant_id = '$TENANT' AND is_main LIMIT 1), (SELECT id FROM branches WHERE tenant_id = '$TENANT' AND is_main LIMIT 1));
INSERT INTO loan_workouts (id, tenant_id, source_loan_id, resulting_loan_id, workout_type, status, reason, previous_snapshot, proposed_snapshot, proposed_schedule, requested_by, idempotency_key, applied_by, applied_at)
VALUES
  ('$WORKOUT_A', '$TENANT', '$LOAN_OLD_A', '$LOAN_NEW_A', 'RESTRUCTURING', 'APPLIED', 'Anterior a la 121', '{}', '{}', '[]', '$OWNER', gen_random_uuid(), '$OWNER', CURRENT_TIMESTAMP),
  ('$WORKOUT_B', '$TENANT', '$LOAN_OLD_B', '$LOAN_NEW_B', 'RESTRUCTURING', 'APPLIED', 'Anterior a la 121', '{}', '{}', '[]', '$OWNER', gen_random_uuid(), '$OWNER', CURRENT_TIMESTAMP);
UPDATE loans SET workout_id = '$WORKOUT_A', predecessor_loan_id = '$LOAN_OLD_A' WHERE id = '$LOAN_NEW_A';
UPDATE loans SET workout_id = '$WORKOUT_B', predecessor_loan_id = '$LOAN_OLD_B' WHERE id = '$LOAN_NEW_B';
INSERT INTO loan_disbursements (tenant_id, loan_id, idempotency_key, request_hash, operational_date, disbursed_by, metadata)
VALUES ('$TENANT', '$LOAN_NEW_A', gen_random_uuid(), repeat('a', 64), CURRENT_DATE, '$OWNER', jsonb_build_object('workoutId', '$WORKOUT_A'));
INSERT INTO employees (id, tenant_id, employee_code, first_name, last_name, position, hired_on, base_salary, currency, created_by)
VALUES ('$EMPLOYEE', '$TENANT', 'EMP-BF', 'Ana', 'Pérez', 'Cajera', '2026-01-01', 1000, 'DOP', '$OWNER');
INSERT INTO payroll_periods (id, tenant_id, code, name, starts_on, ends_on, pay_date, pay_frequency, currency, status, employee_count, total_gross, total_deductions, total_net, calculated_at, calculated_by, approved_at, approved_by, created_by)
VALUES ('$PERIOD', '$TENANT', 'NOM-BF', 'Backfill', '2026-08-01', '2026-08-31', '2026-08-31', 'MONTHLY', 'DOP', 'APPROVED', 1, 1000, 100, 900, CURRENT_TIMESTAMP, '$OWNER', CURRENT_TIMESTAMP, '$OWNER', '$OWNER');
INSERT INTO payroll_items (tenant_id, period_id, employee_id, employee_snapshot, base_salary_snapshot, currency, gross_amount, deductions_amount, net_amount)
VALUES ('$TENANT', '$PERIOD', '$EMPLOYEE', '{}', 1000, 'DOP', 1000, 100, 900);
-- Un asiento POSTED con dos líneas tal como los dejaba la 120 (sin sucursal
-- por línea), para que la 122 tenga algo que rellenar; y la cuenta de bóveda
-- controlada por Caja, para que la 122 siembre su rol técnico.
INSERT INTO accounting_chart_of_accounts (id, tenant_id, code, name, account_type, normal_balance, created_by, controlled_by)
VALUES ('$ACCOUNT_VAULT', '$TENANT', '1100', 'Efectivo en bóveda', 'ASSET', 'DEBIT', '$OWNER', 'CASH'),
       ('$ACCOUNT_BANK', '$TENANT', '1120', 'Bancos', 'ASSET', 'DEBIT', '$OWNER', NULL);
INSERT INTO accounting_periods (id, tenant_id, period_start, period_end, status)
VALUES ('$ACC_PERIOD', '$TENANT', date_trunc('month', CURRENT_DATE)::date, (date_trunc('month', CURRENT_DATE) + interval '1 month' - interval '1 day')::date, 'OPEN');
INSERT INTO accounting_events (id, tenant_id, branch_id, operation_type, source_type, source_id, business_date, currency, amount, description, status, idempotency_key, created_by)
VALUES ('$EVENT', '$TENANT', (SELECT id FROM branches WHERE tenant_id = '$TENANT' AND is_main LIMIT 1), 'VAULT_FUNDING', 'cash_vault_movement', '$MOVEMENT', CURRENT_DATE, 'DOP', 500, 'Fondeo anterior a la 122', 'PENDING', 'VAULT_FUNDING:cash_vault_movement:$MOVEMENT', '$OWNER');
INSERT INTO accounting_journal_entries (id, tenant_id, branch_id, entry_kind, operation_type, source_type, source_id, currency, operational_date, period_id, amount, description, idempotency_key, created_by, event_id)
VALUES ('$ENTRY', '$TENANT', (SELECT id FROM branches WHERE tenant_id = '$TENANT' AND is_main LIMIT 1), 'POSTING', 'VAULT_FUNDING', 'cash_vault_movement', '$MOVEMENT', 'DOP', CURRENT_DATE, '$ACC_PERIOD', 500, 'Fondeo anterior a la 122', 'VAULT_FUNDING:cash_vault_movement:$MOVEMENT', '$OWNER', '$EVENT');
INSERT INTO accounting_journal_lines (tenant_id, entry_id, account_id, direction, amount)
VALUES ('$TENANT', '$ENTRY', '$ACCOUNT_VAULT', 'DEBIT', 500), ('$TENANT', '$ENTRY', '$ACCOUNT_BANK', 'CREDIT', 500);
UPDATE accounting_events SET status = 'POSTED', journal_entry_id = '$ENTRY', posted_at = CURRENT_TIMESTAMP WHERE id = '$EVENT';
COMMIT;
SQL
[[ "$("${PSQL[@]}" -Atqc "SELECT set_config('app.tenant_id','$TENANT',false); SELECT count(*) FROM accounting_events" | tail -1)" == "1" ]] \
  || fail "la siembra debía tener exactamente el hecho del fondeo."

# ---------------------------------------------------------------------------
# Migraciones desde la 121, en orden, como migrate.sh. Dos veces: la segunda no
# duplica nada.
# ---------------------------------------------------------------------------
apply_from_121() {
  for file in $(ls "$DATABASE_DIR" | sed -nE 's/^(algocredito_upgrade_([0-9]{3})_.*\.sql)$/\2 \1/p' | sort -n | awk '$1 >= 121 { print $2 }'); do
    "${PSQL[@]}" -q -f "$DATABASE_DIR/$file" >/dev/null 2>"$WORK_DIR/migration.err" \
      || { cat "$WORK_DIR/migration.err" >&2; fail "$file no se aplicó."; }
  done
}
apply_from_121
info "Migraciones desde la 121 aplicadas."

query() { "${PSQL[@]}" -Atqc "SELECT set_config('app.tenant_id','$TENANT',false); $1" | tail -1; }

[[ "$(query "SELECT status || '|' || amount::text FROM accounting_events WHERE source_type='loan_workout' AND source_id='$WORKOUT_A'")" == "UNMAPPED|30.00" ]] \
  || fail "el workout con cambio no quedó UNMAPPED por 30."
[[ "$(query "SELECT status || '|' || amount::text FROM accounting_events WHERE source_type='loan_workout' AND source_id='$WORKOUT_B'")" == "NO_GL_EFFECT|0.00" ]] \
  || fail "el workout sin cambio no quedó NO_GL_EFFECT."
[[ "$(query "SELECT string_agg(component || '=' || amount::text, ',' ORDER BY component) FROM accounting_event_components WHERE event_id = (SELECT id FROM accounting_events WHERE source_id='$WORKOUT_A')")" == "CAPITALIZATION=30.00,PRINCIPAL_INCREASE=30.00" ]] \
  || fail "los componentes del workout no son capitalización + aumento de cartera."
[[ "$(query "SELECT status || '|' || amount::text FROM accounting_events WHERE source_type='payroll_period' AND source_id='$PERIOD'")" == "UNMAPPED|1000.00" ]] \
  || fail "la nómina aprobada no tiene su devengo UNMAPPED."
[[ "$(query "SELECT string_agg(component || '=' || amount::text, ',' ORDER BY component) FROM accounting_event_components WHERE event_id = (SELECT id FROM accounting_events WHERE source_id='$PERIOD')")" == "DEDUCTIONS_WITHHELD=100.00,GROSS_EARNINGS=1000.00,NET_PAYABLE=900.00" ]] \
  || fail "los componentes del devengo no son bruto/neto/retenciones."
[[ "$(query "SELECT count(*) FROM accounting_unmapped_operations p JOIN accounting_events e ON e.id = p.event_id WHERE p.status='PENDING' AND e.status='UNMAPPED'")" == "2" ]] \
  || fail "cada UNMAPPED debía tener su pendiente en la cola."
[[ "$(query "SELECT origin || '|' || method || '|' || amount::text FROM loan_disbursements WHERE loan_id='$LOAN_NEW_A'")" == "WORKOUT_RESTRUCTURE_INTERNAL|INTERNAL|230.00" ]] \
  || fail "el desembolso interno del workout no se marcó como interno."
# 122: las líneas anteriores reciben la sucursal de su asiento; el rol técnico
# de bóveda nace desde la cuenta 1100 controlada por Caja.
[[ "$(query "SELECT count(*) FROM accounting_journal_lines l JOIN accounting_journal_entries e ON e.id = l.entry_id WHERE l.entry_id = '$ENTRY' AND l.branch_id = e.branch_id")" == "2" ]] \
  || fail "las líneas anteriores a la 122 no recibieron la sucursal de su asiento."
[[ "$(query "SELECT account_id FROM accounting_account_roles WHERE role_code = 'VAULT_CASH_CONTROL' AND status = 'ACTIVE'")" == "$ACCOUNT_VAULT" ]] \
  || fail "el rol técnico de bóveda no se sembró desde la cuenta 1100."
relaxed="$("${PSQL[@]}" -Atqc "SELECT coalesce(string_agg(relname, ','), '') FROM pg_class WHERE relname IN ('accounting_events','accounting_event_components','accounting_unmapped_operations','accounting_chart_of_accounts','loan_disbursements','loan_workouts','loans','payments','payment_allocations','payroll_periods','payroll_items','payroll_item_lines','branches','accounting_periods','accounting_journal_lines') AND NOT (relrowsecurity AND relforcerowsecurity)")"
[[ -z "$relaxed" ]] || fail "RLS no forzada tras migrar en: $relaxed"
info "Hechos completados: workouts (UNMAPPED 30 / NO_GL_EFFECT), nómina (UNMAPPED 1000), desembolso interno marcado; RLS forzada."

# Re-ejecutar la última migración sobre un esquema ya en su versión (lo que
# migrate.sh garantiza ante una interrupción) no duplica nada. Una migración
# anterior NO se re-ejecuta sobre un esquema más nuevo: no es un escenario.
latest="$(ls "$DATABASE_DIR" | sed -nE 's/^(algocredito_upgrade_[0-9]{3}_.*\.sql)$/\1/p' | sort | tail -1)"
"${PSQL[@]}" -q -f "$DATABASE_DIR/$latest" >/dev/null 2>"$WORK_DIR/migration.err" \
  || { cat "$WORK_DIR/migration.err" >&2; fail "$latest no se re-aplicó."; }
[[ "$(query "SELECT count(*) FROM accounting_events")" == "4" ]] || fail "repetir la migración duplicó hechos."
[[ "$(query "SELECT count(*) FROM accounting_unmapped_operations")" == "2" ]] || fail "repetir las migraciones duplicó pendientes."

# Y el verify de cada versión aplicada pasa, en transacción de solo lectura.
for version in 121 122; do
  for verification in "$DATABASE_DIR"/algocredito_verify_"$version"_*.sql; do
    [[ -f "$verification" ]] || continue
    output="$("${PSQL[@]}" -c "SET default_transaction_read_only = on" -f "$verification" 2>&1)" \
      || { printf '%s\n' "$output" | tail -5 >&2; fail "$(basename "$verification") terminó con error."; }
    grep -qE '(FALTA|FALLO|PENDIENTE):' <<<"$output" && { grep -E '(FALTA|FALLO|PENDIENTE):' <<<"$output" >&2; fail "$(basename "$verification") no pasó."; }
  done
done
info "OK: la 121 completa los hechos históricos sobre un baseline v120 real y las verificaciones pasan."
