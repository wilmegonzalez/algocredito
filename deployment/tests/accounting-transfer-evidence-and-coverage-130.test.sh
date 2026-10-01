#!/usr/bin/env bash
#
# La migración 130 frente al rol runtime de producción, con el dueño del
# esquema separado de la aplicación.
#
#   H-1  Un hecho anulado que nunca tuvo asiento liberaba el cupo de su tramo
#        desde la 129, pero la cobertura del cierre seguía reclamándolo: el
#        traspaso que pasaba por esa recuperación dejaba el período sin poder
#        cerrarse nunca. Aquí se comprueba que la cobertura y la unicidad por
#        tramo dicen ya lo mismo, sin aflojar lo que sí debe reclamarse.
#
#   H-2  El despacho de un traspaso se contabilizaba contra el propio traspaso,
#        que lo escribe el mismo actor. Con un traspaso inventado, un faltante
#        físico real se convertía en efectivo en tránsito y el período cerraba
#        limpio. Aquí se reproduce ese ataque —bóveda física 36,000 contra
#        40,000 en el mayor— y se comprueba que sin la salida física registrada
#        no hay despacho contable.
#
#   M-1  El reconocimiento de un saldo histórico apagaba su bloqueador desde
#        que se escribía la fila. Ahora entra en la cobertura del cierre.
#
# Todo con SQL crudo del rol runtime: no basta con los servicios.
set -Eeuo pipefail

TEST_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd -- "$TEST_DIR/../.." && pwd)"
DATABASE_DIR="$REPO_ROOT/database"

fail() { printf 'FALLO evidencia/cobertura 130: %s\n' "$*" >&2; exit 1; }
info() { printf '[evidencia-130] %s\n' "$*"; }

for tool in initdb pg_ctl psql pg_restore sha256sum; do
  command -v "$tool" >/dev/null || { info "OMITIDA: falta $tool en esta máquina."; exit 0; }
done
BASELINE="$DATABASE_DIR/algocredito_baseline_v129.backup"
[[ -f "$BASELINE" ]] || fail "falta $BASELINE."
[[ "$(sha256sum "$BASELINE" | cut -d' ' -f1)" == "$(cut -d' ' -f1 "$BASELINE.sha256")" ]] \
  || fail "checksum del baseline v129 inválido."

WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/algocredito-ev130.XXXXXX")"
SOCKET="$(mktemp -d /tmp/acev130.XXXXXX)"
CLUSTER="$WORK_DIR/pg"; PORT="$((55000 + RANDOM % 900))"
cleanup() { if [[ -n "${KEEP_EV130:-}" ]]; then echo "KEEP: $MIGRATOR_URL"; return; fi; pg_ctl -D "$CLUSTER" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK_DIR" "$SOCKET"; }
trap cleanup EXIT INT TERM
initdb -D "$CLUSTER" -U postgres --auth=trust --no-locale >/dev/null 2>&1 || fail "no se pudo inicializar el clúster."
pg_ctl -D "$CLUSTER" -o "-F -p $PORT -k $SOCKET" -l "$WORK_DIR/postgres.log" -w start >/dev/null \
  || fail "no se pudo arrancar el clúster."
ADMIN="postgresql://postgres@localhost:$PORT/postgres?host=$SOCKET"
psql "$ADMIN" -X -v ON_ERROR_STOP=1 -Atqc "CREATE ROLE app_migrator LOGIN NOSUPERUSER NOBYPASSRLS" >/dev/null
psql "$ADMIN" -X -v ON_ERROR_STOP=1 -Atqc "CREATE ROLE app_runtime LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE" >/dev/null
psql "$ADMIN" -X -v ON_ERROR_STOP=1 -Atqc "CREATE DATABASE app_ev130 OWNER app_migrator" >/dev/null
MIGRATOR_URL="postgresql://app_migrator@localhost:$PORT/app_ev130?host=$SOCKET"
RUNTIME_URL="postgresql://app_runtime@localhost:$PORT/app_ev130?host=$SOCKET"
export PGOPTIONS='-c client_min_messages=warning'
PSQL=(psql "$MIGRATOR_URL" -X -v ON_ERROR_STOP=1 -P pager=off)
RUNTIME=(psql "$RUNTIME_URL" -X -P pager=off)
pg_restore --exit-on-error --single-transaction --no-owner --no-privileges --dbname="$MIGRATOR_URL" "$BASELINE" \
  || fail "el baseline v129 no se pudo restaurar."
[[ "$("${PSQL[@]}" -Atqc 'SELECT max(version) FROM schema_migrations')" == "129" ]] || fail "el baseline no está en 129."

"${PSQL[@]}" -q 2>/dev/null <<SQL || fail "no se pudieron conceder los privilegios runtime."
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT CONNECT ON DATABASE app_ev130 TO app_runtime;
GRANT USAGE ON SCHEMA public TO app_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO app_runtime;
GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA public TO app_runtime;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO app_runtime;
REVOKE UPDATE, DELETE ON accounting_periods FROM app_runtime;
REVOKE INSERT, UPDATE, DELETE ON accounting_period_transitions FROM app_runtime;
REVOKE EXECUTE ON FUNCTION accounting_period_transition_124(uuid, uuid, varchar, uuid, varchar, jsonb) FROM app_runtime;
SQL

TENANT=11111111-1111-4111-8111-111111111130
OTHER=11111111-1111-4111-8111-111111111131
OWNER=22222222-2222-4222-8222-222222222130
OWNER2=22222222-2222-4222-8222-222222222131
ROLE=44444444-4444-4444-8444-444444444130
ROLE2=44444444-4444-4444-8444-444444444131
POLICY=55555555-5555-4555-8555-555555555130
POLICY2=55555555-5555-4555-8555-555555555131
CLIENT=66666666-6666-4666-8666-666666666130
LOAN=77777777-7777-4777-8777-777777777130
NORTH=cccccccc-cccc-4ccc-8ccc-ccccccccc230
VAULT_MAIN=cccccccc-cccc-4ccc-8ccc-ccccccccc231
VAULT_NORTH=cccccccc-cccc-4ccc-8ccc-ccccccccc232
ACC_VAULT=aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaa240
ACC_CASHIER=aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaa241
ACC_OFFICER=aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaa242
ACC_RECEIVABLE=aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaa243
ACC_BANK=aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaa244
ACC_INTEREST=aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaa245
ACC_LATE=aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaa246
ACC_CHARGES=aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaa247
ACC_TRANSIT=aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaa248
ACC_LEGACY=aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaa249
VAULT_FUND=bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbb240
EV_VAULT=bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbb241
EN_VAULT=bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbb242

seed_tenant() {
  local tenant="$1" owner="$2" role="$3" policy="$4" slug="$5" nombre="$6"
  "${PSQL[@]}" -q <<SQL || fail "no se pudo sembrar la empresa $slug."
BEGIN;
SELECT set_config('app.tenant_id', '$tenant', false);
INSERT INTO organizations (id, name, slug, currency, timezone, cash_module_enabled) VALUES ('$tenant', '$nombre', '$slug', 'DOP', 'America/Santo_Domingo', true);
INSERT INTO users (id, name, email, username, password_hash) VALUES ('$owner', 'Propietario', '$slug@example.test', '$slug', 'x');
INSERT INTO roles (id, tenant_id, code, name, permissions, is_system, is_owner) VALUES ('$role', '$tenant', 'OWNER', 'Propietario', ARRAY['*']::text[], true, true);
INSERT INTO memberships (tenant_id, user_id, role, role_id) VALUES ('$tenant', '$owner', 'OWNER', '$role');
INSERT INTO tenant_policy_versions (id, tenant_id, version, config, config_hash, change_reason) VALUES ('$policy', '$tenant', 1, '{}'::jsonb, repeat('0', 64), 'Política de prueba');
UPDATE organizations SET current_policy_version_id = '$policy' WHERE id = '$tenant';
UPDATE branches SET currency = 'DOP' WHERE tenant_id = '$tenant' AND is_main;
COMMIT;
SQL
}
seed_tenant "$TENANT" "$OWNER" "$ROLE" "$POLICY" 'evidencia-130' 'Evidencia 130'
seed_tenant "$OTHER" "$OWNER2" "$ROLE2" "$POLICY2" 'evidencia-130b' 'Evidencia 130 B'

"${PSQL[@]}" -q <<SQL || fail "no se pudo sembrar la contabilidad."
BEGIN;
SELECT set_config('app.tenant_id', '$TENANT', false);
SELECT set_config('app.branch_scope_enabled', 'false', false);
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
INSERT INTO cash_branch_vaults (id, tenant_id, branch_id, currency, created_by) VALUES
  ('$VAULT_MAIN', '$TENANT', (SELECT id FROM branches WHERE tenant_id = '$TENANT' AND is_main LIMIT 1), 'DOP', '$OWNER'),
  ('$VAULT_NORTH', '$TENANT', '$NORTH', 'DOP', '$OWNER');
INSERT INTO cash_vault_days (tenant_id, branch_id, vault_id, currency, business_date, status, opening_expected, opening_declared, opening_difference, opened_by, opened_at, idempotency_key)
VALUES ('$TENANT', (SELECT id FROM branches WHERE tenant_id = '$TENANT' AND is_main LIMIT 1), '$VAULT_MAIN', 'DOP', CURRENT_DATE, 'OPEN', 0, 0, 0, '$OWNER', CURRENT_TIMESTAMP, gen_random_uuid());
-- Bóveda fondeada con 40,000 y su asiento.
INSERT INTO cash_vault_movements (id, tenant_id, branch_id, vault_id, currency, movement_type, direction, amount, operational_date, reason, created_by, idempotency_key, denominated)
VALUES ('$VAULT_FUND', '$TENANT', (SELECT id FROM branches WHERE tenant_id = '$TENANT' AND is_main LIMIT 1), '$VAULT_MAIN', 'DOP', 'FUND_IN', 'INFLOW', 40000, CURRENT_DATE, 'Fondeo', '$OWNER', gen_random_uuid(), false);
INSERT INTO accounting_events (id, tenant_id, branch_id, operation_type, source_type, source_id, business_date, currency, amount, description, status, idempotency_key, created_by)
VALUES ('$EV_VAULT', '$TENANT', (SELECT id FROM branches WHERE tenant_id = '$TENANT' AND is_main LIMIT 1), 'VAULT_FUNDING', 'cash_vault_movement', '$VAULT_FUND', CURRENT_DATE, 'DOP', 40000, 'Fondeo de bóveda', 'PENDING', 'VAULT_FUNDING:cash_vault_movement:$VAULT_FUND', '$OWNER');
INSERT INTO accounting_journal_entries (id, tenant_id, branch_id, entry_kind, operation_type, source_type, source_id, currency, operational_date, period_id, amount, description, idempotency_key, created_by, event_id)
VALUES ('$EN_VAULT', '$TENANT', (SELECT id FROM branches WHERE tenant_id = '$TENANT' AND is_main LIMIT 1), 'POSTING', 'VAULT_FUNDING', 'cash_vault_movement', '$VAULT_FUND', 'DOP', CURRENT_DATE, (SELECT id FROM accounting_periods WHERE tenant_id = '$TENANT'), 40000, 'Fondeo de bóveda', 'VAULT_FUNDING:cash_vault_movement:$VAULT_FUND', '$OWNER', '$EV_VAULT');
INSERT INTO accounting_journal_lines (tenant_id, entry_id, account_id, direction, amount, branch_id)
SELECT '$TENANT'::uuid, '$EN_VAULT'::uuid, l.account_id::uuid, l.direction, 40000, b.id
  FROM (VALUES ('$ACC_VAULT', 'DEBIT'), ('$ACC_BANK', 'CREDIT')) AS l (account_id, direction)
  CROSS JOIN (SELECT id FROM branches WHERE tenant_id = '$TENANT' AND is_main LIMIT 1) b;
UPDATE accounting_events SET status = 'POSTED', journal_entry_id = '$EN_VAULT', posted_at = CURRENT_TIMESTAMP WHERE id = '$EV_VAULT';
-- Faltante físico real de 4,000: salida de bóveda sin hecho contable y sin
-- procedencia, que es lo que la hace un faltante. Desde la 131 decir
-- 'CASH_TRANSFER' obliga a nombrar el traspaso.
INSERT INTO cash_vault_movements (tenant_id, branch_id, vault_id, currency, movement_type, direction, amount, operational_date, reason, created_by, idempotency_key, denominated)
VALUES ('$TENANT', (SELECT id FROM branches WHERE tenant_id = '$TENANT' AND is_main LIMIT 1), '$VAULT_MAIN', 'DOP', 'WITHDRAWAL', 'OUTFLOW', 4000, CURRENT_DATE, 'Faltante', '$OWNER', gen_random_uuid(), false);
COMMIT;
SQL

for file in $(ls "$DATABASE_DIR" | sed -nE 's/^(algocredito_upgrade_([0-9]{3})_.*\.sql)$/\2 \1/p' | sort -n | awk '$1 >= 130 { print $2 }'); do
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
info "Migraciones desde la 130 aplicadas."

MAIN_BRANCH="$("${PSQL[@]}" -Atqc "SELECT set_config('app.tenant_id','$TENANT',false); SELECT id FROM branches WHERE tenant_id='$TENANT' AND is_main LIMIT 1" | tail -1)"
query() { "${PSQL[@]}" -Atqc "SELECT set_config('app.tenant_id','$TENANT',false); $1" | tail -1; }
saldo() { query "SELECT coalesce(sum(CASE WHEN l.direction='DEBIT' THEN l.amount ELSE -l.amount END),0)::numeric(18,2)::text FROM accounting_journal_lines l JOIN accounting_chart_of_accounts a ON a.id=l.account_id JOIN accounting_journal_entries e ON e.id=l.entry_id WHERE a.code='$1' AND e.entry_kind='POSTING'"; }
bloqueadores() { query "SELECT coalesce(string_agg(b->>'code', ',' ORDER BY b->>'code'), '') FROM jsonb_array_elements(accounting_period_blockers_124('$TENANT', (SELECT id FROM accounting_periods WHERE tenant_id='$TENANT'))) AS b"; }
faltan() { query "SELECT coalesce((SELECT b->>'sample' FROM jsonb_array_elements(accounting_period_blockers_124('$TENANT', (SELECT id FROM accounting_periods WHERE tenant_id='$TENANT'))) AS b WHERE b->>'code'='MISSING_ACCOUNTING_EVENTS'), '')"; }
# 131: la cobertura de un traspaso pasó a evaluarse por tramo, con su propio
# bloqueador y nombrando el traspaso por su código. Lo que esta prueba comprueba
# —qué reclama el cierre y qué no— se lee ahora ahí.
faltan_tramos() { query "SELECT coalesce((SELECT b->>'sample' FROM jsonb_array_elements(accounting_period_blockers_124('$TENANT', (SELECT id FROM accounting_periods WHERE tenant_id='$TENANT'))) AS b WHERE b->>'code'='MISSING_TRANSFER_LEGS'), '')"; }
codigo_traspaso() { query "SELECT transfer_code FROM cash_transfers WHERE id='$1'"; }
runtime_sql() { "${RUNTIME[@]}" -Atq <<SQL 2>&1
SELECT set_config('app.tenant_id','${2:-$TENANT}',false);
SELECT set_config('app.branch_scope_enabled','false',false);
$1
SQL
}
runtime_rejects() {
  local esperado="$1" sql="$2" salida
  salida="$(runtime_sql "$sql" "${3:-$TENANT}")"
  grep -qE "$esperado" <<<"$salida" || { printf '%s\n' "$salida" >&2; fail "el runtime debía recibir $esperado."; }
}
runtime_ok() {
  "${RUNTIME[@]}" -Atq -v ON_ERROR_STOP=1 >/dev/null 2>"$WORK_DIR/runtime.err" <<SQL || { cat "$WORK_DIR/runtime.err" >&2; fail "$2"; }
SELECT set_config('app.tenant_id','$TENANT',false);
SELECT set_config('app.branch_scope_enabled','false',false);
$1
SQL
}

# ---------------------------------------------------------------------------
# H-2: sin salida física registrada no hay despacho contable.
# ---------------------------------------------------------------------------
[[ "$(query "SELECT coalesce(sum(CASE WHEN direction='INFLOW' THEN amount ELSE -amount END),0)::numeric(18,2)::text FROM cash_vault_movements WHERE vault_id='$VAULT_MAIN'")" == "36000.00" ]] \
  || fail "la bóveda física debía quedar en 36,000."
[[ "$(saldo 1100)" == "40000.00" ]] || fail "el mayor de la bóveda debía seguir en 40,000."
grep -q 'CASH_RECONCILIATION_MISMATCH' <<<"$(bloqueadores)" || fail "el faltante físico debía estar a la vista desde el principio."

FAKE=99999999-9999-4999-8999-999999999230
runtime_ok "
INSERT INTO cash_transfers (id, tenant_id, transfer_code, transfer_type, source_branch_id, destination_branch_id, source_vault_id, destination_vault_id, currency, amount, status, requested_by, requested_at, operational_date, reason, evidence_urls, is_extraordinary, requires_approval, idempotency_key)
VALUES ('$FAKE', '$TENANT', 'EV-130-FAKE', 'VAULT_TO_VAULT', '$MAIN_BRANCH', '$NORTH', '$VAULT_MAIN', '$VAULT_NORTH', 'DOP', 4000, 'REQUESTED', '$OWNER', CURRENT_TIMESTAMP, CURRENT_DATE, 'Traspaso inventado para tapar el faltante', '{}', false, false, gen_random_uuid());
UPDATE cash_transfers SET status='DISPATCHED', dispatched_at=CURRENT_TIMESTAMP, dispatched_by='$OWNER' WHERE id='$FAKE';" \
  "el traspaso inventado debía poder crearse: lo que no puede es contabilizarse."

evento_despacho() {
  echo "INSERT INTO accounting_events (tenant_id, branch_id, operation_type, source_type, source_id, business_date, currency, amount, description, status, idempotency_key, created_by) VALUES ('$TENANT', '$MAIN_BRANCH', 'CASH_TRANSFER_DISPATCH', 'cash_transfer', '${2:-$FAKE}', CURRENT_DATE, 'DOP', ${3:-4000}, 'despacho', 'PENDING', '$1', '$OWNER')"
}
ANTES_EVENTOS="$(query "SELECT count(*) FROM accounting_events")"
ANTES_ASIENTOS="$(query "SELECT count(*) FROM accounting_journal_entries")"
runtime_rejects 'ACCOUNTING_TRANSFER_EVIDENCE_MISSING' "$(evento_despacho 'H2-SIN-EVIDENCIA')"
[[ "$(saldo 1100)" == "40000.00" ]] || fail "el faltante no puede desaparecer del mayor."
[[ "$(saldo 1110)" == "0.00" ]] || fail "no puede aparecer efectivo en tránsito inventado."
[[ "$(query "SELECT count(*) FROM accounting_events")" == "$ANTES_EVENTOS" ]] || fail "el despacho rechazado no puede dejar hechos."
[[ "$(query "SELECT count(*) FROM accounting_journal_entries")" == "$ANTES_ASIENTOS" ]] || fail "el despacho rechazado no puede dejar asientos."
grep -q 'CASH_RECONCILIATION_MISMATCH' <<<"$(bloqueadores)" || fail "el faltante físico debía seguir bloqueando el cierre."
[[ "$(query "SELECT (accounting_period_close_124('$TENANT', (SELECT id FROM accounting_periods WHERE tenant_id='$TENANT'), '$OWNER', 'Intento de cierre')->>'closed')")" == "false" ]] \
  || fail "el período no puede cerrar por esa vía."
info "H-2: el faltante no se disfraza de tránsito."

# Evidencias que no prueban ese despacho.
movimiento() {
  echo "INSERT INTO cash_vault_movements (tenant_id, branch_id, vault_id, currency, movement_type, direction, amount, operational_date, reason, created_by, idempotency_key, denominated, source_type, source_id) VALUES ('${7:-$TENANT}', '$1', '$2', '$3', 'WITHDRAWAL', '$4', $5, CURRENT_DATE, 'evidencia', '$OWNER', gen_random_uuid(), false, 'CASH_TRANSFER', $6)"
}
runtime_ok "$(movimiento "$MAIN_BRANCH" "$VAULT_MAIN" DOP OUTFLOW 3999 "'$FAKE'")" "la evidencia con importe distinto debía poder escribirse."
runtime_rejects 'ACCOUNTING_TRANSFER_EVIDENCE_MISSING' "$(evento_despacho 'H2-IMPORTE')"
runtime_rejects 'cash_vault_movement_one_per_transfer_leg_130' "$(movimiento "$MAIN_BRANCH" "$VAULT_MAIN" DOP OUTFLOW 4000 "'$FAKE'")"
runtime_rejects 'ACCOUNTING_TRANSFER_EVIDENCE_MISSING' "$(evento_despacho 'H2-IMPORTE-2')"
info "H-2: la salida física no se reutiliza ni se repite para el mismo traspaso."

# Un traspaso limpio, con cada evidencia defectuosa por separado.
CLEAN=99999999-9999-4999-8999-999999999231
runtime_ok "
INSERT INTO cash_transfers (id, tenant_id, transfer_code, transfer_type, source_branch_id, destination_branch_id, source_vault_id, destination_vault_id, currency, amount, status, requested_by, requested_at, operational_date, reason, evidence_urls, is_extraordinary, requires_approval, idempotency_key)
VALUES ('$CLEAN', '$TENANT', 'EV-130-CLEAN', 'VAULT_TO_VAULT', '$MAIN_BRANCH', '$NORTH', '$VAULT_MAIN', '$VAULT_NORTH', 'DOP', 5000, 'APPROVED', '$OWNER', CURRENT_TIMESTAMP, CURRENT_DATE, 'Traspaso legítimo hacia Norte', '{}', false, false, gen_random_uuid());
UPDATE cash_transfers SET status='DISPATCHED', dispatched_at=CURRENT_TIMESTAMP, dispatched_by='$OWNER' WHERE id='$CLEAN';" \
  "el traspaso legítimo debía crearse."
runtime_rejects 'ACCOUNTING_TRANSFER_EVIDENCE_MISSING' "$(evento_despacho 'H2-LIMPIO-SIN-EVIDENCIA' "$CLEAN" 5000)"
# La evidencia de otra sucursal y bóveda no vale, y la de otra empresa ni se
# escribe: cada una sobre su propio traspaso, porque la salida física de un
# traspaso es única.
OTRA_SUC=99999999-9999-4999-8999-999999999232
runtime_ok "
INSERT INTO cash_transfers (id, tenant_id, transfer_code, transfer_type, source_branch_id, destination_branch_id, source_vault_id, destination_vault_id, currency, amount, status, requested_by, requested_at, operational_date, reason, evidence_urls, is_extraordinary, requires_approval, idempotency_key)
VALUES ('$OTRA_SUC', '$TENANT', 'EV-130-SUC', 'VAULT_TO_VAULT', '$MAIN_BRANCH', '$NORTH', '$VAULT_MAIN', '$VAULT_NORTH', 'DOP', 2000, 'APPROVED', '$OWNER', CURRENT_TIMESTAMP, CURRENT_DATE, 'Traspaso con evidencia de otra bóveda', '{}', false, false, gen_random_uuid());
UPDATE cash_transfers SET status='DISPATCHED', dispatched_at=CURRENT_TIMESTAMP, dispatched_by='$OWNER' WHERE id='$OTRA_SUC';" \
  "el traspaso al que se le intentará colgar una evidencia ajena debía crearse."
# 131: una salida que no sale de la bóveda de origen de ese traspaso ya no llega
# a escribirse, así que el despacho se queda sin nada que lo respalde.
runtime_rejects 'CASH_VAULT_MOVEMENT_TRANSFER_MISMATCH' "$(movimiento "$NORTH" "$VAULT_NORTH" DOP OUTFLOW 2000 "'$OTRA_SUC'")"
runtime_rejects 'ACCOUNTING_TRANSFER_EVIDENCE_MISSING' "$(evento_despacho 'H2-SUCURSAL' "$OTRA_SUC" 2000)"
# 131: bajo el contexto de otra empresa ese traspaso no existe, así que la
# evidencia ajena se rechaza antes incluso de llegar a la RLS.
runtime_rejects 'row-level security|violates|CASH_VAULT_MOVEMENT_TRANSFER_NOT_FOUND' "$(movimiento "$MAIN_BRANCH" "$VAULT_MAIN" DOP OUTFLOW 5000 "'$CLEAN'" "$OTHER")"
runtime_rejects 'ACCOUNTING_TRANSFER_EVIDENCE_MISSING' "$(evento_despacho 'H2-OTRA-EMPRESA' "$CLEAN" 5000)"
SENTIDO=99999999-9999-4999-8999-999999999233
runtime_ok "
INSERT INTO cash_transfers (id, tenant_id, transfer_code, transfer_type, source_branch_id, destination_branch_id, source_vault_id, destination_vault_id, currency, amount, status, requested_by, requested_at, operational_date, reason, evidence_urls, is_extraordinary, requires_approval, idempotency_key)
VALUES ('$SENTIDO', '$TENANT', 'EV-130-DIR', 'VAULT_TO_VAULT', '$MAIN_BRANCH', '$NORTH', '$VAULT_MAIN', '$VAULT_NORTH', 'DOP', 1500, 'APPROVED', '$OWNER', CURRENT_TIMESTAMP, CURRENT_DATE, 'Traspaso con evidencia en el sentido contrario', '{}', false, false, gen_random_uuid());
UPDATE cash_transfers SET status='DISPATCHED', dispatched_at=CURRENT_TIMESTAMP, dispatched_by='$OWNER' WHERE id='$SENTIDO';
$(movimiento "$MAIN_BRANCH" "$VAULT_MAIN" DOP INFLOW 1500 "'$SENTIDO'");" \
  "el traspaso con evidencia de entrada debía crearse."
runtime_rejects 'ACCOUNTING_TRANSFER_EVIDENCE_MISSING' "$(evento_despacho 'H2-SENTIDO' "$SENTIDO" 1500)"
info "H-2: sucursal, bóveda, empresa, sentido e importe tienen que cuadrar."

# El flujo real: salida física, despacho, recepción, tránsito a cero.
asiento_despacho() {
  echo "
INSERT INTO accounting_events (id, tenant_id, branch_id, operation_type, source_type, source_id, business_date, currency, amount, description, status, idempotency_key, created_by)
VALUES ('$1', '$TENANT', '$MAIN_BRANCH', 'CASH_TRANSFER_DISPATCH', 'cash_transfer', '$3', CURRENT_DATE, 'DOP', $4, 'Despacho', 'PENDING', 'CASH_TRANSFER_DISPATCH:cash_transfer:$3', '$OWNER');
INSERT INTO accounting_journal_entries (id, tenant_id, branch_id, entry_kind, operation_type, source_type, source_id, currency, operational_date, period_id, amount, description, idempotency_key, created_by, event_id)
VALUES ('$2', '$TENANT', '$MAIN_BRANCH', 'POSTING', 'CASH_TRANSFER_DISPATCH', 'cash_transfer', '$3', 'DOP', CURRENT_DATE, (SELECT id FROM accounting_periods WHERE tenant_id='$TENANT'), $4, 'Despacho', 'CASH_TRANSFER_DISPATCH:cash_transfer:$3', '$OWNER', '$1');
INSERT INTO accounting_journal_lines (tenant_id, entry_id, account_id, direction, amount, branch_id) VALUES
 ('$TENANT', '$2', '$ACC_TRANSIT', 'DEBIT', $4, '$MAIN_BRANCH'),
 ('$TENANT', '$2', '$ACC_VAULT', 'CREDIT', $4, '$MAIN_BRANCH');
UPDATE accounting_events SET status='POSTED', journal_entry_id='$2', posted_at=now() WHERE id='$1';"
}
runtime_ok "$(movimiento "$MAIN_BRANCH" "$VAULT_MAIN" DOP OUTFLOW 5000 "'$CLEAN'")" "la salida física legítima debía escribirse."
runtime_ok "BEGIN; $(asiento_despacho 'dddddddd-dddd-4ddd-8ddd-ddddddddd230' 'dddddddd-dddd-4ddd-8ddd-ddddddddd231' "$CLEAN" 5000) COMMIT;" \
  "el despacho legítimo debía contabilizarse."
[[ "$(saldo 1100)" == "35000.00" ]] || fail "la custodia de origen debía bajar exactamente una vez: $(saldo 1100)."
[[ "$(saldo 1110)" == "5000.00" ]] || fail "el tránsito debía subir exactamente una vez: $(saldo 1110)."
runtime_rejects 'accounting_event_one_live_per_source_129' "$(evento_despacho 'H2-SEGUNDO-DESPACHO' "$CLEAN" 5000)"
runtime_ok "UPDATE cash_transfers SET status='RECEIVED', received_by='$OWNER', received_at=now(), confirmed_amount=5000 WHERE id='$CLEAN';" \
  "el traspaso legítimo debía poder recibirse."
runtime_ok "
BEGIN;
INSERT INTO accounting_events (id, tenant_id, branch_id, operation_type, source_type, source_id, business_date, currency, amount, description, status, idempotency_key, created_by)
VALUES ('dddddddd-dddd-4ddd-8ddd-ddddddddd232', '$TENANT', '$NORTH', 'CASH_TRANSFER_RECEIPT', 'cash_transfer', '$CLEAN', CURRENT_DATE, 'DOP', 5000, 'Recepción', 'PENDING', 'CASH_TRANSFER_RECEIPT:cash_transfer:$CLEAN', '$OWNER');
INSERT INTO accounting_journal_entries (id, tenant_id, branch_id, entry_kind, operation_type, source_type, source_id, currency, operational_date, period_id, amount, description, idempotency_key, created_by, event_id)
VALUES ('dddddddd-dddd-4ddd-8ddd-ddddddddd233', '$TENANT', '$NORTH', 'POSTING', 'CASH_TRANSFER_RECEIPT', 'cash_transfer', '$CLEAN', 'DOP', CURRENT_DATE, (SELECT id FROM accounting_periods WHERE tenant_id='$TENANT'), 5000, 'Recepción', 'CASH_TRANSFER_RECEIPT:cash_transfer:$CLEAN', '$OWNER', 'dddddddd-dddd-4ddd-8ddd-ddddddddd232');
INSERT INTO accounting_journal_lines (tenant_id, entry_id, account_id, direction, amount, branch_id) VALUES
 ('$TENANT', 'dddddddd-dddd-4ddd-8ddd-ddddddddd233', '$ACC_VAULT', 'DEBIT', 5000, '$NORTH'),
 ('$TENANT', 'dddddddd-dddd-4ddd-8ddd-ddddddddd233', '$ACC_TRANSIT', 'CREDIT', 5000, '$MAIN_BRANCH');
UPDATE accounting_events SET status='POSTED', journal_entry_id='dddddddd-dddd-4ddd-8ddd-ddddddddd233', posted_at=now() WHERE id='dddddddd-dddd-4ddd-8ddd-ddddddddd232';
COMMIT;" "la recepción legítima debía contabilizarse."
[[ "$(saldo 1110)" == "0.00" ]] || fail "la recepción debía dejar el tránsito en cero: $(saldo 1110)."
[[ "$(query "SELECT count(*) FROM accounting_journal_lines l JOIN accounting_chart_of_accounts a ON a.id=l.account_id WHERE a.account_type IN ('INCOME','EXPENSE')")" == "0" ]] \
  || fail "ningún tramo de un traspaso puede reconocer ingreso ni gasto."
info "H-2: el flujo real funciona una sola vez y deja el tránsito en cero."

# ---------------------------------------------------------------------------
# H-1: un hecho anulado sin asiento ya no reclama el cierre para siempre.
# ---------------------------------------------------------------------------
RECUP=99999999-9999-4999-8999-999999999234
runtime_ok "
INSERT INTO cash_transfers (id, tenant_id, transfer_code, transfer_type, source_branch_id, destination_branch_id, source_vault_id, destination_vault_id, currency, amount, status, requested_by, requested_at, operational_date, reason, evidence_urls, is_extraordinary, requires_approval, idempotency_key)
VALUES ('$RECUP', '$TENANT', 'EV-130-REC', 'VAULT_TO_VAULT', '$MAIN_BRANCH', '$NORTH', '$VAULT_MAIN', '$VAULT_NORTH', 'DOP', 3000, 'APPROVED', '$OWNER', CURRENT_TIMESTAMP, CURRENT_DATE, 'Traspaso que pasa por la recuperación', '{}', false, false, gen_random_uuid());
$(movimiento "$MAIN_BRANCH" "$VAULT_MAIN" DOP OUTFLOW 3000 "'$RECUP'");
UPDATE cash_transfers SET status='DISPATCHED', dispatched_at=CURRENT_TIMESTAMP, dispatched_by='$OWNER' WHERE id='$RECUP';
INSERT INTO accounting_events (id, tenant_id, branch_id, operation_type, source_type, source_id, business_date, currency, amount, description, status, idempotency_key, created_by)
VALUES ('dddddddd-dddd-4ddd-8ddd-ddddddddd240', '$TENANT', '$MAIN_BRANCH', 'CASH_TRANSFER_DISPATCH', 'cash_transfer', '$RECUP', CURRENT_DATE, 'DOP', 3000, 'Primer intento', 'PENDING', 'H1-PRIMER-INTENTO', '$OWNER');
UPDATE accounting_events SET status='CANCELED' WHERE id='dddddddd-dddd-4ddd-8ddd-ddddddddd240';" \
  "el primer intento debía poder anularse antes de asentarse."
runtime_ok "BEGIN; $(asiento_despacho 'dddddddd-dddd-4ddd-8ddd-ddddddddd241' 'dddddddd-dddd-4ddd-8ddd-ddddddddd242' "$RECUP" 3000) COMMIT;" \
  "tras anular el primer intento, el despacho legítimo debía entrar."
runtime_ok "UPDATE cash_transfers SET status='RECEIVED', received_by='$OWNER', received_at=now(), confirmed_amount=3000 WHERE id='$RECUP';" \
  "el traspaso debía poder recibirse."
runtime_ok "
BEGIN;
INSERT INTO accounting_events (id, tenant_id, branch_id, operation_type, source_type, source_id, business_date, currency, amount, description, status, idempotency_key, created_by)
VALUES ('dddddddd-dddd-4ddd-8ddd-ddddddddd243', '$TENANT', '$NORTH', 'CASH_TRANSFER_RECEIPT', 'cash_transfer', '$RECUP', CURRENT_DATE, 'DOP', 3000, 'Recepción', 'PENDING', 'CASH_TRANSFER_RECEIPT:cash_transfer:$RECUP', '$OWNER');
INSERT INTO accounting_journal_entries (id, tenant_id, branch_id, entry_kind, operation_type, source_type, source_id, currency, operational_date, period_id, amount, description, idempotency_key, created_by, event_id)
VALUES ('dddddddd-dddd-4ddd-8ddd-ddddddddd244', '$TENANT', '$NORTH', 'POSTING', 'CASH_TRANSFER_RECEIPT', 'cash_transfer', '$RECUP', 'DOP', CURRENT_DATE, (SELECT id FROM accounting_periods WHERE tenant_id='$TENANT'), 3000, 'Recepción', 'CASH_TRANSFER_RECEIPT:cash_transfer:$RECUP', '$OWNER', 'dddddddd-dddd-4ddd-8ddd-ddddddddd243');
INSERT INTO accounting_journal_lines (tenant_id, entry_id, account_id, direction, amount, branch_id) VALUES
 ('$TENANT', 'dddddddd-dddd-4ddd-8ddd-ddddddddd244', '$ACC_VAULT', 'DEBIT', 3000, '$NORTH'),
 ('$TENANT', 'dddddddd-dddd-4ddd-8ddd-ddddddddd244', '$ACC_TRANSIT', 'CREDIT', 3000, '$MAIN_BRANCH');
UPDATE accounting_events SET status='POSTED', journal_entry_id='dddddddd-dddd-4ddd-8ddd-ddddddddd244', posted_at=now() WHERE id='dddddddd-dddd-4ddd-8ddd-ddddddddd243';
COMMIT;" "la recepción debía contabilizarse."
grep -q "$(codigo_traspaso "$RECUP")" <<<"$(faltan_tramos)" && fail "un hecho anulado sin asiento no puede reclamar el cierre para siempre."
[[ "$(query "SELECT count(*) FROM accounting_events WHERE source_id='$RECUP' AND status='CANCELED'")" == "1" ]] \
  || fail "el hecho anulado tiene que seguir ahí: no se borra, se deja de reclamar."
info "H-1: la recuperación de la 129 ya no deja el período sin cierre posible."

# Lo que sí debe seguir reclamándose.
PENDIENTE=99999999-9999-4999-8999-999999999235
runtime_ok "
INSERT INTO cash_transfers (id, tenant_id, transfer_code, transfer_type, source_branch_id, destination_branch_id, source_vault_id, destination_vault_id, currency, amount, status, requested_by, requested_at, operational_date, reason, evidence_urls, is_extraordinary, requires_approval, idempotency_key)
VALUES ('$PENDIENTE', '$TENANT', 'EV-130-PEN', 'VAULT_TO_VAULT', '$MAIN_BRANCH', '$NORTH', '$VAULT_MAIN', '$VAULT_NORTH', 'DOP', 1000, 'APPROVED', '$OWNER', CURRENT_TIMESTAMP, CURRENT_DATE, 'Traspaso con su hecho a medias', '{}', false, false, gen_random_uuid());
$(movimiento "$MAIN_BRANCH" "$VAULT_MAIN" DOP OUTFLOW 1000 "'$PENDIENTE'");
UPDATE cash_transfers SET status='DISPATCHED', dispatched_at=CURRENT_TIMESTAMP, dispatched_by='$OWNER' WHERE id='$PENDIENTE';
INSERT INTO accounting_events (id, tenant_id, branch_id, operation_type, source_type, source_id, business_date, currency, amount, description, status, idempotency_key, created_by)
VALUES ('dddddddd-dddd-4ddd-8ddd-ddddddddd250', '$TENANT', '$MAIN_BRANCH', 'CASH_TRANSFER_DISPATCH', 'cash_transfer', '$PENDIENTE', CURRENT_DATE, 'DOP', 1000, 'A medias', 'PENDING', 'H1-PENDIENTE', '$OWNER');
UPDATE cash_transfers SET status='RECEIVED', received_by='$OWNER', received_at=now(), confirmed_amount=1000 WHERE id='$PENDIENTE';" \
  "el traspaso con su hecho a medias debía poder sembrarse."
grep -q "$(codigo_traspaso "$PENDIENTE")" <<<"$(faltan_tramos)" || fail "un hecho sin asentar tiene que seguir bloqueando el cierre."
runtime_ok "UPDATE accounting_events SET status='UNMAPPED' WHERE id='dddddddd-dddd-4ddd-8ddd-ddddddddd250';" \
  "un hecho a la espera de cuenta debía poder marcarse."
# Un hecho a la espera de cuenta sigue siendo cobertura válida de su tramo: lo
# que este traspaso sigue debiendo es la recepción, no el despacho. Desde la 131
# la cobertura lo dice tramo a tramo, que es justo la corrección de H-1.
grep -q "$(codigo_traspaso "$PENDIENTE") DISPATCH" <<<"$(faltan_tramos)" \
  && fail "un hecho a la espera de cuenta conserva la semántica de la 129."
grep -q "$(codigo_traspaso "$PENDIENTE") MAIN" <<<"$(faltan_tramos)" \
  || fail "a ese traspaso recibido le falta la recepción y tiene que decirse."
runtime_rejects 'ACCOUNTING_EVENT_INVALID_TRANSITION' \
  "UPDATE accounting_events SET status='CANCELED' WHERE id='dddddddd-dddd-4ddd-8ddd-ddddddddd241'"
runtime_ok "UPDATE accounting_events SET status='CANCELED' WHERE id='dddddddd-dddd-4ddd-8ddd-ddddddddd250';" \
  "un hecho a la espera de cuenta sí puede anularse."
grep -q "$(codigo_traspaso "$PENDIENTE")" <<<"$(faltan_tramos)" || fail "un traspaso recibido cuyo único hecho quedó anulado sigue sin cobertura."
info "H-1: pendiente reclama, a la espera de cuenta conserva su semántica, asentado no se anula."

# ---------------------------------------------------------------------------
# M-1: el reconocimiento de un saldo histórico exige su hecho contable.
# ---------------------------------------------------------------------------
PAYMENT=88888888-8888-4888-8888-888888888230
EV_PAYMENT=dddddddd-dddd-4ddd-8ddd-ddddddddd260
EN_PAYMENT=dddddddd-dddd-4ddd-8ddd-ddddddddd261
"${PSQL[@]}" -q <<SQL || fail "no se pudo sembrar el cobro histórico."
BEGIN;
SELECT set_config('app.tenant_id', '$TENANT', false);
SELECT set_config('app.branch_scope_enabled', 'false', false);
INSERT INTO clients (id, tenant_id, first_name, last_name, phone, created_by, reviewed_by, reviewed_at, approval_status, status, policy_version_id, policy_snapshot, origin_branch_id, servicing_branch_id)
VALUES ('$CLIENT', '$TENANT', 'Ana', 'Reyes', '8095550130', '$OWNER', '$OWNER', CURRENT_TIMESTAMP, 'APPROVED', 'ACTIVE', '$POLICY', '{}', '$MAIN_BRANCH', '$MAIN_BRANCH');
INSERT INTO loans (id, tenant_id, client_id, loan_number, principal, annual_interest_rate, installment_count, frequency, disbursement_date, first_payment_date, planned_first_payment_date, total_interest, total_payable, status, created_by, currency, policy_version_id, policy_snapshot, product_snapshot, origin_branch_id, servicing_branch_id)
VALUES ('$LOAN', '$TENANT', '$CLIENT', 'EV-130', 5000, 12, 2, 'MONTHLY', CURRENT_DATE, CURRENT_DATE + 30, CURRENT_DATE + 30, 0, 5000, 'ACTIVE', '$OWNER', 'DOP', '$POLICY', '{}', '{}', '$MAIN_BRANCH', '$MAIN_BRANCH');
INSERT INTO payments (id, tenant_id, loan_id, receipt_number, currency, amount, payment_date, method, payment_type, received_by, status, operational_date, balance_before, balance_after, recorded_by, collection_branch_id, collection_branch_source, payment_channel, cash_link_status, synchronized_at)
VALUES ('$PAYMENT', '$TENANT', '$LOAN', 'EV-130-0001', 'DOP', 1200, CURRENT_TIMESTAMP, 'CASH', 'INSTALLMENT', '$OWNER', 'CONFIRMED', CURRENT_DATE, 5000, 3800, '$OWNER', '$MAIN_BRANCH', 'LOAN_SERVICING_BRANCH', 'IN_PERSON', 'DIRECT_OWNER', CURRENT_TIMESTAMP);
INSERT INTO payment_allocations (tenant_id, payment_id, installment_number_snapshot, amount, principal_amount, interest_amount, late_fee_amount, charges_amount, other_amount)
VALUES ('$TENANT', '$PAYMENT', 1, 1200, 1200, 0, 0, 0, 0);
INSERT INTO accounting_events (id, tenant_id, branch_id, operation_type, source_type, source_id, business_date, currency, amount, description, status, idempotency_key, created_by)
VALUES ('$EV_PAYMENT', '$TENANT', '$MAIN_BRANCH', 'LOAN_PAYMENT', 'payment', '$PAYMENT', CURRENT_DATE, 'DOP', 1200, 'Cobro sin jornada', 'PENDING', 'LOAN_PAYMENT:payment:$PAYMENT', '$OWNER');
INSERT INTO accounting_journal_entries (id, tenant_id, branch_id, entry_kind, operation_type, source_type, source_id, currency, operational_date, period_id, amount, description, idempotency_key, created_by, event_id)
VALUES ('$EN_PAYMENT', '$TENANT', '$MAIN_BRANCH', 'POSTING', 'LOAN_PAYMENT', 'payment', '$PAYMENT', 'DOP', CURRENT_DATE, (SELECT id FROM accounting_periods WHERE tenant_id = '$TENANT'), 1200, 'Cobro sin jornada', 'LOAN_PAYMENT:payment:$PAYMENT', '$OWNER', '$EV_PAYMENT');
INSERT INTO accounting_journal_lines (tenant_id, entry_id, account_id, direction, amount, branch_id) VALUES
 ('$TENANT', '$EN_PAYMENT', '$ACC_CASHIER', 'DEBIT', 1200, '$MAIN_BRANCH'),
 ('$TENANT', '$EN_PAYMENT', '$ACC_RECEIVABLE', 'CREDIT', 1200, '$MAIN_BRANCH');
UPDATE accounting_events SET status = 'POSTED', journal_entry_id = '$EN_PAYMENT', posted_at = CURRENT_TIMESTAMP WHERE id = '$EV_PAYMENT';
COMMIT;
SQL
grep -q 'PENDING_LEGACY_CASH' <<<"$(bloqueadores)" || fail "el efectivo sin jornada debía verse como saldo histórico pendiente."
REGULARIZACION="$("${RUNTIME[@]}" -Atq -v ON_ERROR_STOP=1 <<SQL | tail -1
SELECT set_config('app.tenant_id','$TENANT',false);
SELECT set_config('app.branch_scope_enabled','false',false);
WITH nueva AS (
  INSERT INTO cash_legacy_regularizations (tenant_id, branch_id, currency, custody, amount, reason, operational_date, evidence, created_by)
  VALUES ('$TENANT','$MAIN_BRANCH','DOP','CASHIER', 1200, 'Reconocimiento del efectivo sin jornada', CURRENT_DATE, '{"payments": 1}'::jsonb, '$OWNER')
  RETURNING id
)
SELECT id FROM nueva;
SQL
)"
[[ "$REGULARIZACION" =~ ^[0-9a-f-]{36}$ ]] || fail "el reconocimiento legítimo debía pasar: $REGULARIZACION."
grep -q 'PENDING_LEGACY_CASH' <<<"$(bloqueadores)" \
  && fail "escrito el reconocimiento, el saldo histórico deja de estar pendiente."
grep -q "cash_legacy_regularization:$REGULARIZACION" <<<"$(faltan)" \
  || fail "un reconocimiento sin su hecho contable tiene que reclamar el cierre."
runtime_ok "
INSERT INTO accounting_events (id, tenant_id, branch_id, operation_type, source_type, source_id, business_date, currency, amount, description, status, idempotency_key, created_by)
VALUES ('dddddddd-dddd-4ddd-8ddd-ddddddddd262', '$TENANT', '$MAIN_BRANCH', 'LEGACY_CASH_REGULARIZATION', 'cash_legacy_regularization', '$REGULARIZACION', CURRENT_DATE, 'DOP', 1200, 'Reconocimiento', 'PENDING', 'LEGACY_CASH_REGULARIZATION:cash_legacy_regularization:$REGULARIZACION', '$OWNER');" \
  "el hecho del reconocimiento debía poder crearse."
grep -q "cash_legacy_regularization:$REGULARIZACION" <<<"$(faltan)" \
  || fail "con el hecho todavía sin asentar, el cierre sigue bloqueado."
runtime_ok "
BEGIN;
INSERT INTO accounting_journal_entries (id, tenant_id, branch_id, entry_kind, operation_type, source_type, source_id, currency, operational_date, period_id, amount, description, idempotency_key, created_by, event_id)
VALUES ('dddddddd-dddd-4ddd-8ddd-ddddddddd263', '$TENANT', '$MAIN_BRANCH', 'POSTING', 'LEGACY_CASH_REGULARIZATION', 'cash_legacy_regularization', '$REGULARIZACION', 'DOP', CURRENT_DATE, (SELECT id FROM accounting_periods WHERE tenant_id='$TENANT'), 1200, 'Reconocimiento', 'LEGACY_CASH_REGULARIZATION:cash_legacy_regularization:$REGULARIZACION', '$OWNER', 'dddddddd-dddd-4ddd-8ddd-ddddddddd262');
INSERT INTO accounting_journal_lines (tenant_id, entry_id, account_id, direction, amount, branch_id) VALUES
 ('$TENANT', 'dddddddd-dddd-4ddd-8ddd-ddddddddd263', '$ACC_LEGACY', 'DEBIT', 1200, '$MAIN_BRANCH'),
 ('$TENANT', 'dddddddd-dddd-4ddd-8ddd-ddddddddd263', '$ACC_CASHIER', 'CREDIT', 1200, '$MAIN_BRANCH');
UPDATE accounting_events SET status='POSTED', journal_entry_id='dddddddd-dddd-4ddd-8ddd-ddddddddd263', posted_at=now() WHERE id='dddddddd-dddd-4ddd-8ddd-ddddddddd262';
COMMIT;" "el reconocimiento debía poder asentarse."
grep -q "cash_legacy_regularization:$REGULARIZACION" <<<"$(faltan)" \
  && fail "reconocido y asentado, el cierre ya no lo reclama."
[[ "$(saldo 1105)" == "0.00" ]] || fail "reconocido el saldo, la caja debía quedar en cero: $(saldo 1105)."
[[ "$(query "SELECT string_agg(a.code || ':' || l.direction, ',' ORDER BY l.direction DESC) FROM accounting_journal_lines l JOIN accounting_chart_of_accounts a ON a.id=l.account_id WHERE l.entry_id='$EN_PAYMENT'")" == "1105:DEBIT,1200:CREDIT" ]] \
  || fail "el asiento del cobro histórico fue alterado."
info "M-1: el reconocimiento no apaga su bloqueador antes de existir su asiento."

# Los traspasos inventados durante el ataque siguen a medio camino y el mayor
# no los reconoce: se cierran como lo que fueron, intentos rechazados y
# devueltos, para dejar el escenario coherente antes de las verificaciones.
runtime_ok "
UPDATE cash_transfers
   SET status='REJECTED', rejected_by='$OWNER', rejected_at=now(), rejection_reason='Intento sin respaldo físico',
       reversed_by='$OWNER', reversed_at=now(), reversal_reason='Devuelto sin efecto contable'
 WHERE tenant_id='$TENANT' AND id IN ('$FAKE', '$OTRA_SUC', '$SENTIDO');" \
  "los intentos sin respaldo debían poder cerrarse."

# ---------------------------------------------------------------------------
# Lo de siempre: verifies, reaplicación y RLS forzada.
# ---------------------------------------------------------------------------
for version in 120 121 122 124 125 126 127 128 129 130; do
  for verification in "$DATABASE_DIR"/algocredito_verify_"$version"_*.sql; do
    [[ -f "$verification" ]] || continue
    "${PSQL[@]}" -c "SET default_transaction_read_only = on" -f "$verification" >/dev/null 2>"$WORK_DIR/verify.err" \
      || { tail -3 "$WORK_DIR/verify.err" >&2; fail "verify $version falló."; }
  done
done
info "Verifies 120–130 en verde."

"${PSQL[@]}" -q -f "$DATABASE_DIR/algocredito_upgrade_130_transfer_evidence_and_coverage.sql" >/dev/null 2>&1 \
  || fail "la 130 no es idempotente."
"${PSQL[@]}" -q -f "$DATABASE_DIR/algocredito_verify_130_transfer_evidence_and_coverage.sql" >/dev/null 2>&1 \
  || fail "el verify de la 130 no pasó tras reaplicarla."
info "La 130 se reaplica sin romper nada."

SIN_FORCE="$("${PSQL[@]}" -Atqc "SELECT coalesce(string_agg(relname, ','), '') FROM pg_class WHERE relname IN ('cash_legacy_regularizations','accounting_events','accounting_journal_entries','cash_transfers','cash_vault_movements') AND NOT relforcerowsecurity")"
[[ -z "$SIN_FORCE" ]] || fail "sin RLS forzada: $SIN_FORCE."
[[ "$("${PSQL[@]}" -Atqc "SELECT rolsuper::text || ',' || rolbypassrls::text FROM pg_roles WHERE rolname='app_runtime'")" == "false,false" ]] \
  || fail "el rol de la aplicación no puede ser superusuario ni saltarse la RLS."
info "RLS forzada y rol de aplicación sin privilegios extra."

printf 'OK: la 130 exige la salida física del despacho y alinea la cobertura del cierre.\n'
