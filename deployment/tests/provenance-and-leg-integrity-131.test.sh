#!/usr/bin/env bash
#
# La migración 131 frente al rol runtime de producción, con el dueño del
# esquema separado de la aplicación.
#
# No comprueba dos exploits: comprueba las clases que los hicieron posibles.
#
#   1. La procedencia de un movimiento físico no se reescribe, así que una
#      salida ya registrada no puede ser adoptada por un traspaso inventado.
#   2. La evidencia no se invalida por debajo de un despacho ya contabilizado.
#   3. Los tramos de un traspaso se exigen uno a uno, derivados de su estado.
#   4. El tránsito se mide traspaso por traspaso: dos errores no se anulan.
#   5. Un hecho contable y su asiento se reconocen al COMMIT, por los dos lados.
#   6. Estados imposibles de cobros y de traspasos no se pueden escribir.
#
# Todo con SQL crudo del rol runtime: no basta con los servicios.
set -Eeuo pipefail

TEST_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd -- "$TEST_DIR/../.." && pwd)"
DATABASE_DIR="$REPO_ROOT/database"

fail() { printf 'FALLO procedencia/tramos 131: %s\n' "$*" >&2; exit 1; }
info() { printf '[procedencia-131] %s\n' "$*"; }

for tool in initdb pg_ctl psql pg_restore sha256sum; do
  command -v "$tool" >/dev/null || { info "OMITIDA: falta $tool en esta máquina."; exit 0; }
done
BASELINE="$DATABASE_DIR/algocredito_baseline_v130.backup"
[[ -f "$BASELINE" ]] || fail "falta $BASELINE."
[[ "$(sha256sum "$BASELINE" | cut -d' ' -f1)" == "$(cut -d' ' -f1 "$BASELINE.sha256")" ]] \
  || fail "checksum del baseline v130 inválido."

WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/algocredito-pl131.XXXXXX")"
SOCKET="$(mktemp -d /tmp/acpl131.XXXXXX)"
CLUSTER="$WORK_DIR/pg"; PORT="$((55000 + RANDOM % 900))"
cleanup() { if [[ -n "${KEEP_PL131:-}" ]]; then echo "KEEP: $MIGRATOR_URL"; return; fi; pg_ctl -D "$CLUSTER" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK_DIR" "$SOCKET"; }
trap cleanup EXIT INT TERM
initdb -D "$CLUSTER" -U postgres --auth=trust --no-locale >/dev/null 2>&1 || fail "no se pudo inicializar el clúster."
pg_ctl -D "$CLUSTER" -o "-F -p $PORT -k $SOCKET" -l "$WORK_DIR/postgres.log" -w start >/dev/null \
  || fail "no se pudo arrancar el clúster."
ADMIN="postgresql://postgres@localhost:$PORT/postgres?host=$SOCKET"
psql "$ADMIN" -X -v ON_ERROR_STOP=1 -Atqc "CREATE ROLE app_migrator LOGIN NOSUPERUSER NOBYPASSRLS" >/dev/null
psql "$ADMIN" -X -v ON_ERROR_STOP=1 -Atqc "CREATE ROLE app_runtime LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE" >/dev/null
psql "$ADMIN" -X -v ON_ERROR_STOP=1 -Atqc "CREATE DATABASE app_pl131 OWNER app_migrator" >/dev/null
MIGRATOR_URL="postgresql://app_migrator@localhost:$PORT/app_pl131?host=$SOCKET"
RUNTIME_URL="postgresql://app_runtime@localhost:$PORT/app_pl131?host=$SOCKET"
export PGOPTIONS='-c client_min_messages=warning'
PSQL=(psql "$MIGRATOR_URL" -X -v ON_ERROR_STOP=1 -P pager=off)
RUNTIME=(psql "$RUNTIME_URL" -X -P pager=off)
pg_restore --exit-on-error --single-transaction --no-owner --no-privileges --dbname="$MIGRATOR_URL" "$BASELINE" \
  || fail "el baseline v130 no se pudo restaurar."
[[ "$("${PSQL[@]}" -Atqc 'SELECT max(version) FROM schema_migrations')" == "130" ]] || fail "el baseline no está en 130."

"${PSQL[@]}" -q 2>/dev/null <<SQL || fail "no se pudieron conceder los privilegios runtime."
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT CONNECT ON DATABASE app_pl131 TO app_runtime;
GRANT USAGE ON SCHEMA public TO app_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO app_runtime;
GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA public TO app_runtime;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO app_runtime;
REVOKE UPDATE, DELETE ON accounting_periods FROM app_runtime;
REVOKE INSERT, UPDATE, DELETE ON accounting_period_transitions FROM app_runtime;
REVOKE EXECUTE ON FUNCTION accounting_period_transition_124(uuid, uuid, varchar, uuid, varchar, jsonb) FROM app_runtime;
SQL

TENANT=11111111-1111-4111-8111-111111111131
OTHER=11111111-1111-4111-8111-111111111132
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
seed_tenant "$TENANT" "$OWNER" "$ROLE" "$POLICY" 'procedencia-131' 'Procedencia 131'
seed_tenant "$OTHER" "$OWNER2" "$ROLE2" "$POLICY2" 'procedencia-131b' 'Procedencia 131 B'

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
-- 'CASH_TRANSFER' obliga a nombrar el traspaso, así que esta salida no puede
-- disfrazarse de despacho ni siquiera al escribirla.
INSERT INTO cash_vault_movements (tenant_id, branch_id, vault_id, currency, movement_type, direction, amount, operational_date, reason, created_by, idempotency_key, denominated)
VALUES ('$TENANT', (SELECT id FROM branches WHERE tenant_id = '$TENANT' AND is_main LIMIT 1), '$VAULT_MAIN', 'DOP', 'WITHDRAWAL', 'OUTFLOW', 4000, CURRENT_DATE, 'Faltante', '$OWNER', gen_random_uuid(), false);
COMMIT;
SQL

for file in $(ls "$DATABASE_DIR" | sed -nE 's/^(algocredito_upgrade_([0-9]{3})_.*\.sql)$/\2 \1/p' | sort -n | awk '$1 >= 131 { print $2 }'); do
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
info "Migraciones desde la 131 aplicadas."

MAIN_BRANCH="$("${PSQL[@]}" -Atqc "SELECT set_config('app.tenant_id','$TENANT',false); SELECT id FROM branches WHERE tenant_id='$TENANT' AND is_main LIMIT 1" | tail -1)"
query() { "${PSQL[@]}" -Atqc "SELECT set_config('app.tenant_id','$TENANT',false); $1" | tail -1; }
saldo() { query "SELECT coalesce(sum(CASE WHEN l.direction='DEBIT' THEN l.amount ELSE -l.amount END),0)::numeric(18,2)::text FROM accounting_journal_lines l JOIN accounting_chart_of_accounts a ON a.id=l.account_id JOIN accounting_journal_entries e ON e.id=l.entry_id WHERE a.code='$1' AND e.entry_kind='POSTING'"; }
bloqueadores() { query "SELECT coalesce(string_agg(b->>'code', ',' ORDER BY b->>'code'), '') FROM jsonb_array_elements(accounting_period_blockers_124('$TENANT', (SELECT id FROM accounting_periods WHERE tenant_id='$TENANT'))) AS b"; }
faltan() { query "SELECT coalesce((SELECT b->>'sample' FROM jsonb_array_elements(accounting_period_blockers_124('$TENANT', (SELECT id FROM accounting_periods WHERE tenant_id='$TENANT'))) AS b WHERE b->>'code'='MISSING_ACCOUNTING_EVENTS'), '')"; }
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


movimiento() {
  echo "INSERT INTO cash_vault_movements (tenant_id, branch_id, vault_id, currency, movement_type, direction, amount, operational_date, reason, created_by, idempotency_key, denominated, source_type, source_id) VALUES ('${7:-$TENANT}', '$1', '$2', '$3', '${8:-WITHDRAWAL}', '$4', $5, CURRENT_DATE, 'evidencia', '$OWNER', gen_random_uuid(), false, 'CASH_TRANSFER', $6)"
}
traspaso() {
  echo "INSERT INTO cash_transfers (id, tenant_id, transfer_code, transfer_type, source_branch_id, destination_branch_id, source_vault_id, destination_vault_id, currency, amount, status, requested_by, requested_at, operational_date, reason, evidence_urls, is_extraordinary, requires_approval, idempotency_key) VALUES ('$1', '$TENANT', '$2', 'VAULT_TO_VAULT', '${5:-$MAIN_BRANCH}', '${6:-$NORTH}', '${7:-$VAULT_MAIN}', '${8:-$VAULT_NORTH}', 'DOP', $3, '$4', '$OWNER', CURRENT_TIMESTAMP, CURRENT_DATE, 'Traspaso de prueba', '{}', false, false, gen_random_uuid())"
}
evento_despacho() {
  echo "INSERT INTO accounting_events (tenant_id, branch_id, operation_type, source_type, source_id, business_date, currency, amount, description, status, idempotency_key, created_by) VALUES ('$TENANT', '$MAIN_BRANCH', 'CASH_TRANSFER_DISPATCH', 'cash_transfer', '$2', CURRENT_DATE, 'DOP', $3, 'despacho', 'PENDING', '$1', '$OWNER')"
}
asiento_tramo() {
  # $1 evento $2 asiento $3 traspaso $4 importe $5 operacion $6 sucursal $7 debe $8 haber $9 clave
  #
  # El asiento y la marca del hecho van juntos en una transacción, como los
  # escribe el motor: desde la 131 la base comprueba al COMMIT que los dos
  # lados se reconozcan, así que escribirlos sueltos no vale —ni aquí ni en
  # producción—.
  echo "
BEGIN;
INSERT INTO accounting_events (id, tenant_id, branch_id, operation_type, source_type, source_id, business_date, currency, amount, description, status, idempotency_key, created_by)
VALUES ('$1', '$TENANT', '$6', '$5', 'cash_transfer', '$3', CURRENT_DATE, 'DOP', $4, 'tramo', 'PENDING', '$9', '$OWNER');
INSERT INTO accounting_journal_entries (id, tenant_id, branch_id, entry_kind, operation_type, source_type, source_id, currency, operational_date, period_id, amount, description, idempotency_key, created_by, event_id)
VALUES ('$2', '$TENANT', '$6', 'POSTING', '$5', 'cash_transfer', '$3', 'DOP', CURRENT_DATE, (SELECT id FROM accounting_periods WHERE tenant_id='$TENANT'), $4, 'tramo', '$9', '$OWNER', '$1');
INSERT INTO accounting_journal_lines (tenant_id, entry_id, account_id, direction, amount, branch_id) VALUES
 ('$TENANT', '$2', '$7', 'DEBIT', $4, '$6'),
 ('$TENANT', '$2', '$8', 'CREDIT', $4, '$6');
UPDATE accounting_events SET status='POSTED', journal_entry_id='$2', posted_at=now() WHERE id='$1';
COMMIT;"
}

# ---------------------------------------------------------------------------
# Clase 1: la procedencia de un movimiento físico es parte de su identidad.
# ---------------------------------------------------------------------------
[[ "$(query "SELECT coalesce(sum(CASE WHEN direction='INFLOW' THEN amount ELSE -amount END),0)::numeric(18,2)::text FROM cash_vault_movements WHERE vault_id='$VAULT_MAIN'")" == "36000.00" ]] \
  || fail "la bóveda física debía quedar en 36,000."
[[ "$(saldo 1100)" == "40000.00" ]] || fail "el mayor de la bóveda debía seguir en 40,000."

FALSO=99999999-9999-4999-8999-999999999310
runtime_ok "$(traspaso "$FALSO" 'PL-131-FALSO' 4000 'REQUESTED'); UPDATE cash_transfers SET status='DISPATCHED', dispatched_at=CURRENT_TIMESTAMP, dispatched_by='$OWNER' WHERE id='$FALSO';" \
  "el traspaso inventado debía poder crearse: lo que no puede es adoptarse una salida ajena."
FALTANTE="$(query "SELECT id FROM cash_vault_movements WHERE vault_id='$VAULT_MAIN' AND direction='OUTFLOW' LIMIT 1")"
runtime_rejects 'CASH_VAULT_MOVEMENT_IMMUTABLE' "UPDATE cash_vault_movements SET source_id='$FALSO' WHERE tenant_id='$TENANT' AND id='$FALTANTE'"
runtime_rejects 'CASH_VAULT_MOVEMENT_IMMUTABLE' "UPDATE cash_vault_movements SET source_type='CASH_TRANSFER' WHERE tenant_id='$TENANT' AND id='$FALTANTE'"
runtime_rejects 'CASH_VAULT_MOVEMENT_IMMUTABLE' "UPDATE cash_vault_movements SET source_type='CASH_TRANSFER', source_id='$FALSO' WHERE tenant_id='$TENANT' AND id='$FALTANTE'"
runtime_rejects 'cash_vault_movement_transfer_source_131' "$(movimiento "$MAIN_BRANCH" "$VAULT_MAIN" DOP OUTFLOW 4000 NULL)"
runtime_rejects 'CASH_VAULT_MOVEMENT_TRANSFER_NOT_FOUND' "$(movimiento "$MAIN_BRANCH" "$VAULT_MAIN" DOP OUTFLOW 4000 "'99999999-9999-4999-8999-999999999999'")"
runtime_rejects 'CASH_VAULT_MOVEMENT_TRANSFER_MISMATCH' "$(movimiento "$NORTH" "$VAULT_NORTH" DOP OUTFLOW 4000 "'$FALSO'")"
runtime_rejects 'ACCOUNTING_TRANSFER_EVIDENCE_MISSING' "$(evento_despacho 'PL-SIN-EVIDENCIA' "$FALSO" 4000)"
[[ "$(saldo 1100)" == "40000.00" ]] || fail "el faltante no puede desaparecer del mayor."
[[ "$(saldo 1110)" == "0.00" ]] || fail "no puede aparecer efectivo en tránsito inventado."
grep -q 'CASH_RECONCILIATION_MISMATCH' <<<"$(bloqueadores)" || fail "el faltante físico debía seguir bloqueando el cierre."
[[ "$(query "SELECT (accounting_period_close_124('$TENANT', (SELECT id FROM accounting_periods WHERE tenant_id='$TENANT'), '$OWNER', 'Intento')->>'closed')")" == "false" ]] \
  || fail "el período no puede cerrar por esa vía."
info "Clase 1: una salida física no cambia de dueño y el faltante sigue a la vista."

# Una salida solo respalda un traspaso: no se reasigna ni se duplica.
LIMPIO=99999999-9999-4999-8999-999999999311
runtime_ok "$(traspaso "$LIMPIO" 'PL-131-OK' 5000 'APPROVED'); $(movimiento "$MAIN_BRANCH" "$VAULT_MAIN" DOP OUTFLOW 5000 "'$LIMPIO'"); UPDATE cash_transfers SET status='DISPATCHED', dispatched_at=CURRENT_TIMESTAMP, dispatched_by='$OWNER' WHERE id='$LIMPIO';" \
  "el traspaso legítimo con su salida física debía crearse."
SALIDA="$(query "SELECT id FROM cash_vault_movements WHERE source_id='$LIMPIO' AND direction='OUTFLOW'")"
runtime_rejects 'CASH_VAULT_MOVEMENT_IMMUTABLE' "UPDATE cash_vault_movements SET source_id='$FALSO' WHERE tenant_id='$TENANT' AND id='$SALIDA'"
runtime_rejects 'cash_vault_movement_one_per_transfer_leg_130' "$(movimiento "$MAIN_BRANCH" "$VAULT_MAIN" DOP OUTFLOW 5000 "'$LIMPIO'")"
info "Clase 1: la salida de un traspaso ni se reasigna ni se repite."

# ---------------------------------------------------------------------------
# Clases 2 y 3: la evidencia no se cae bajo un despacho vivo, y cada tramo
# responde por sí mismo.
# ---------------------------------------------------------------------------
# Despachado sin su tramo contable: se reclama por tramo y por tránsito.
grep -q 'MISSING_TRANSFER_LEGS' <<<"$(bloqueadores)" || fail "un traspaso despachado sin su tramo debía reclamarse."
grep -q 'TRANSFER_TRANSIT_MISMATCH' <<<"$(bloqueadores)" || fail "ese mismo traspaso debía descuadrar su propio tránsito."

runtime_ok "$(asiento_tramo 'dddddddd-dddd-4ddd-8ddd-ddddddddd310' 'dddddddd-dddd-4ddd-8ddd-ddddddddd311' "$LIMPIO" 5000 'CASH_TRANSFER_DISPATCH' "$MAIN_BRANCH" "$ACC_TRANSIT" "$ACC_VAULT" 'CASH_TRANSFER_DISPATCH:cash_transfer:'"$LIMPIO")" \
  "el despacho legítimo debía contabilizarse."
[[ "$(saldo 1100)" == "35000.00" ]] || fail "la custodia de origen debía bajar exactamente una vez: $(saldo 1100)."
[[ "$(saldo 1110)" == "5000.00" ]] || fail "el tránsito debía subir exactamente una vez: $(saldo 1110)."
runtime_rejects 'CASH_VAULT_MOVEMENT_BACKS_POSTED_DISPATCH' \
  "UPDATE cash_vault_movements SET status='REVERSED', reversed_at=now(), reversed_by='$OWNER', reversal_reason='intento' WHERE tenant_id='$TENANT' AND id='$SALIDA'"
info "Clase 2: la salida que sostiene un despacho contabilizado no se anula por la espalda."

# Recibido con despacho y sin recepción: se reclama aunque el despacho esté.
runtime_ok "UPDATE cash_transfers SET status='RECEIVED', received_by='$OWNER', received_at=now(), confirmed_amount=5000 WHERE id='$LIMPIO'; $(movimiento "$NORTH" "$VAULT_NORTH" DOP INFLOW 5000 "'$LIMPIO'" "$TENANT" 'FUND_IN');" \
  "el traspaso legítimo debía poder recibirse."
grep -q "PL-131-OK MAIN" <<<"$(query "SELECT coalesce((SELECT b->>'sample' FROM jsonb_array_elements(accounting_period_blockers_124('$TENANT', (SELECT id FROM accounting_periods WHERE tenant_id='$TENANT'))) AS b WHERE b->>'code'='MISSING_TRANSFER_LEGS'), '')")" \
  || fail "un traspaso recibido sin su recepción debe reclamarse aunque tenga el despacho."
info "Clase 3: tener el despacho no da por cubierta la recepción."

runtime_ok "$(asiento_tramo 'dddddddd-dddd-4ddd-8ddd-ddddddddd312' 'dddddddd-dddd-4ddd-8ddd-ddddddddd313' "$LIMPIO" 5000 'CASH_TRANSFER_RECEIPT' "$NORTH" "$ACC_VAULT" "$ACC_TRANSIT" 'CASH_TRANSFER_RECEIPT:cash_transfer:'"$LIMPIO")" \
  "la recepción legítima debía contabilizarse."
[[ "$(saldo 1110)" == "0.00" ]] || fail "la recepción debía dejar el tránsito en cero: $(saldo 1110)."
grep -q "PL-131-OK" <<<"$(query "SELECT coalesce((SELECT b->>'sample' FROM jsonb_array_elements(accounting_period_blockers_124('$TENANT', (SELECT id FROM accounting_periods WHERE tenant_id='$TENANT'))) AS b WHERE b->>'code'='MISSING_TRANSFER_LEGS'), '')")" \
  && fail "con sus dos tramos, el traspaso legítimo no puede seguir reclamado."
[[ "$(query "SELECT count(*) FROM accounting_journal_lines l JOIN accounting_chart_of_accounts a ON a.id=l.account_id WHERE a.account_type IN ('INCOME','EXPENSE')")" == "0" ]] \
  || fail "ningún tramo de un traspaso puede reconocer ingreso ni gasto."
info "Clase 3: el circuito legítimo cierra su tránsito y no reconoce resultado."

# Un tramo que el estado no pide.
SOBRANTE=99999999-9999-4999-8999-999999999312
runtime_ok "$(traspaso "$SOBRANTE" 'PL-131-SOB' 1000 'APPROVED'); $(movimiento "$MAIN_BRANCH" "$VAULT_MAIN" DOP OUTFLOW 1000 "'$SOBRANTE'"); UPDATE cash_transfers SET status='DISPATCHED', dispatched_at=CURRENT_TIMESTAMP, dispatched_by='$OWNER' WHERE id='$SOBRANTE';" \
  "el traspaso del tramo sobrante debía crearse."
runtime_rejects 'ACCOUNTING_TRANSFER_LEG_NOT_ALLOWED' \
  "INSERT INTO accounting_events (tenant_id, branch_id, operation_type, source_type, source_id, business_date, currency, amount, description, status, idempotency_key, created_by) VALUES ('$TENANT', '$NORTH', 'CASH_TRANSFER_RECEIPT', 'cash_transfer', '$SOBRANTE', CURRENT_DATE, 'DOP', 1000, 'recepcion sin recibir', 'PENDING', 'PL-SOBRANTE', '$OWNER')"
info "Clase 3: un tramo que el traspaso no pide no llega a escribirse."

# ---------------------------------------------------------------------------
# Clase 4: dos errores de traspasos distintos no se anulan.
# ---------------------------------------------------------------------------
P=99999999-9999-4999-8999-999999999320
Q=99999999-9999-4999-8999-999999999321
runtime_ok "
$(traspaso "$P" 'PL-131-P' 2000 'APPROVED');
$(movimiento "$MAIN_BRANCH" "$VAULT_MAIN" DOP OUTFLOW 2000 "'$P'");
UPDATE cash_transfers SET status='DISPATCHED', dispatched_at=CURRENT_TIMESTAMP, dispatched_by='$OWNER' WHERE id='$P';
$(asiento_tramo 'dddddddd-dddd-4ddd-8ddd-ddddddddd320' 'dddddddd-dddd-4ddd-8ddd-ddddddddd321' "$P" 2000 'CASH_TRANSFER_DISPATCH' "$MAIN_BRANCH" "$ACC_TRANSIT" "$ACC_VAULT" 'CASH_TRANSFER_DISPATCH:cash_transfer:'"$P")
UPDATE cash_transfers SET status='RECEIVED', received_by='$OWNER', received_at=now(), confirmed_amount=2000 WHERE id='$P';
$(movimiento "$NORTH" "$VAULT_NORTH" DOP INFLOW 2000 "'$P'" "$TENANT" 'FUND_IN');
$(traspaso "$Q" 'PL-131-Q' 2000 'APPROVED' "$NORTH" "$MAIN_BRANCH" "$VAULT_NORTH" "$VAULT_MAIN");
$(movimiento "$NORTH" "$VAULT_NORTH" DOP OUTFLOW 2000 "'$Q'");
UPDATE cash_transfers SET status='DISPATCHED', dispatched_at=CURRENT_TIMESTAMP, dispatched_by='$OWNER' WHERE id='$Q';" \
  "el escenario de los dos traspasos con errores opuestos debía sembrarse."
TRAMOS="$(query "SELECT coalesce((SELECT b->>'sample' FROM jsonb_array_elements(accounting_period_blockers_124('$TENANT', (SELECT id FROM accounting_periods WHERE tenant_id='$TENANT'))) AS b WHERE b->>'code'='MISSING_TRANSFER_LEGS'), '')")"
grep -q 'PL-131-P MAIN' <<<"$TRAMOS" || fail "a P le falta su recepción y tiene que decirse: $TRAMOS"
grep -q 'PL-131-Q DISPATCH' <<<"$TRAMOS" || fail "a Q le falta su despacho y tiene que decirse: $TRAMOS"
TRANSITO="$(query "SELECT coalesce((SELECT b->>'sample' FROM jsonb_array_elements(accounting_period_blockers_124('$TENANT', (SELECT id FROM accounting_periods WHERE tenant_id='$TENANT'))) AS b WHERE b->>'code'='TRANSFER_TRANSIT_MISMATCH'), '')")"
grep -q 'PL-131-P' <<<"$TRANSITO" || fail "el tránsito sobrante de P tiene que verse solo: $TRANSITO"
grep -q 'PL-131-Q' <<<"$TRANSITO" || fail "el tránsito faltante de Q tiene que verse solo: $TRANSITO"
[[ "$(query "SELECT (accounting_period_close_124('$TENANT', (SELECT id FROM accounting_periods WHERE tenant_id='$TENANT'), '$OWNER', 'Intento')->>'closed')")" == "false" ]] \
  || fail "el período no puede cerrar con esos dos traspasos a medias."
info "Clase 4: el exceso de uno no tapa el defecto del otro."

# ---------------------------------------------------------------------------
# Clase 5: un hecho contable y su asiento se reconocen al COMMIT.
# ---------------------------------------------------------------------------
PAREJA=99999999-9999-4999-8999-999999999330
runtime_ok "$(traspaso "$PAREJA" 'PL-131-PAR' 1500 'APPROVED'); $(movimiento "$MAIN_BRANCH" "$VAULT_MAIN" DOP OUTFLOW 1500 "'$PAREJA'"); UPDATE cash_transfers SET status='DISPATCHED', dispatched_at=CURRENT_TIMESTAMP, dispatched_by='$OWNER' WHERE id='$PAREJA';" \
  "el traspaso de la prueba del vínculo debía crearse."
asiento_suelto() {
  echo "
BEGIN;
INSERT INTO accounting_events (id, tenant_id, branch_id, operation_type, source_type, source_id, business_date, currency, amount, description, status, idempotency_key, created_by)
VALUES ('$1', '$TENANT', '$MAIN_BRANCH', 'CASH_TRANSFER_DISPATCH', 'cash_transfer', '$PAREJA', CURRENT_DATE, 'DOP', 1500, 'tramo', 'PENDING', '$3', '$OWNER');
INSERT INTO accounting_journal_entries (id, tenant_id, branch_id, entry_kind, operation_type, source_type, source_id, currency, operational_date, period_id, amount, description, idempotency_key, created_by, event_id)
VALUES ('$2', '$TENANT', '$MAIN_BRANCH', 'POSTING', 'CASH_TRANSFER_DISPATCH', 'cash_transfer', '$PAREJA', 'DOP', CURRENT_DATE, (SELECT id FROM accounting_periods WHERE tenant_id='$TENANT'), 1500, 'tramo', '$3', '$OWNER', '$1');
INSERT INTO accounting_journal_lines (tenant_id, entry_id, account_id, direction, amount, branch_id) VALUES
 ('$TENANT', '$2', '$ACC_TRANSIT', 'DEBIT', 1500, '$MAIN_BRANCH'),
 ('$TENANT', '$2', '$ACC_VAULT', 'CREDIT', 1500, '$MAIN_BRANCH');
$4
COMMIT;"
}
# Asiento vivo sin que el hecho lo reconozca.
runtime_rejects 'ACCOUNTING_EVENT_ENTRY_MISMATCH' \
  "$(asiento_suelto 'dddddddd-dddd-4ddd-8ddd-ddddddddd330' 'dddddddd-dddd-4ddd-8ddd-ddddddddd331' 'PL-PAR-1' '')"
# Asiento vivo colgado de un hecho anulado.
runtime_rejects 'ACCOUNTING_EVENT_ENTRY_MISMATCH' \
  "$(asiento_suelto 'dddddddd-dddd-4ddd-8ddd-ddddddddd332' 'dddddddd-dddd-4ddd-8ddd-ddddddddd333' 'PL-PAR-2' "UPDATE accounting_events SET status='CANCELED' WHERE id='dddddddd-dddd-4ddd-8ddd-ddddddddd332';")"
[[ "$(saldo 1110)" == "$(saldo 1110)" ]] && TRANSITO_ANTES="$(saldo 1110)"
# El posting legítimo sí pasa.
runtime_ok "$(asiento_tramo 'dddddddd-dddd-4ddd-8ddd-ddddddddd334' 'dddddddd-dddd-4ddd-8ddd-ddddddddd335' "$PAREJA" 1500 'CASH_TRANSFER_DISPATCH' "$MAIN_BRANCH" "$ACC_TRANSIT" "$ACC_VAULT" 'CASH_TRANSFER_DISPATCH:cash_transfer:'"$PAREJA")" \
  "el posting legítimo tiene que seguir pasando con la comprobación diferida."
runtime_rejects 'ACCOUNTING_ENTRY_IMMUTABLE' \
  "UPDATE accounting_journal_entries SET event_id='dddddddd-dddd-4ddd-8ddd-ddddddddd310' WHERE tenant_id='$TENANT' AND id='dddddddd-dddd-4ddd-8ddd-ddddddddd335'"
runtime_rejects 'ACCOUNTING_EVENT_ENTRY_LOCKED|ACCOUNTING_EVENT_IMMUTABLE|ACCOUNTING_EVENT_INVALID' \
  "UPDATE accounting_events SET journal_entry_id='dddddddd-dddd-4ddd-8ddd-ddddddddd311' WHERE tenant_id='$TENANT' AND id='dddddddd-dddd-4ddd-8ddd-ddddddddd334'"
info "Clase 5: hecho y asiento se reconocen o la transacción no cierra."

# Un hecho anulado que nunca tuvo asiento no reclama el cierre.
CANCEL=99999999-9999-4999-8999-999999999340
runtime_ok "
$(traspaso "$CANCEL" 'PL-131-CAN' 800 'APPROVED');
$(movimiento "$MAIN_BRANCH" "$VAULT_MAIN" DOP OUTFLOW 800 "'$CANCEL'");
UPDATE cash_transfers SET status='DISPATCHED', dispatched_at=CURRENT_TIMESTAMP, dispatched_by='$OWNER' WHERE id='$CANCEL';
INSERT INTO accounting_events (id, tenant_id, branch_id, operation_type, source_type, source_id, business_date, currency, amount, description, status, idempotency_key, created_by)
VALUES ('dddddddd-dddd-4ddd-8ddd-ddddddddd340', '$TENANT', '$MAIN_BRANCH', 'CASH_TRANSFER_DISPATCH', 'cash_transfer', '$CANCEL', CURRENT_DATE, 'DOP', 800, 'primer intento', 'PENDING', 'PL-CAN-1', '$OWNER');
UPDATE accounting_events SET status='CANCELED' WHERE id='dddddddd-dddd-4ddd-8ddd-ddddddddd340';
$(asiento_tramo 'dddddddd-dddd-4ddd-8ddd-ddddddddd341' 'dddddddd-dddd-4ddd-8ddd-ddddddddd342' "$CANCEL" 800 'CASH_TRANSFER_DISPATCH' "$MAIN_BRANCH" "$ACC_TRANSIT" "$ACC_VAULT" 'CASH_TRANSFER_DISPATCH:cash_transfer:'"$CANCEL")" \
  "tras anular el primer intento, el tramo legítimo debía entrar."
grep -q 'PL-131-CAN' <<<"$(query "SELECT coalesce((SELECT b->>'sample' FROM jsonb_array_elements(accounting_period_blockers_124('$TENANT', (SELECT id FROM accounting_periods WHERE tenant_id='$TENANT'))) AS b WHERE b->>'code'='MISSING_TRANSFER_LEGS'), '')")" \
  && fail "un hecho anulado sin efecto no puede reclamar el cierre para siempre."
info "Clase 5: anular antes de asentar libera el tramo y no deja deuda."

# ---------------------------------------------------------------------------
# Clase 6: estados imposibles y search_path.
# ---------------------------------------------------------------------------
cobro() {
  echo "INSERT INTO payments (tenant_id, loan_id, receipt_number, currency, amount, payment_date, method, payment_type, received_by, status, operational_date, balance_before, balance_after, recorded_by, collection_branch_id, collection_branch_source, payment_channel, cash_link_status, cash_session_id, cash_register_id, synchronized_at) VALUES ('$TENANT', '$LOAN', '$1', 'DOP', 100, now(), 'CASH', 'INSTALLMENT', '$OWNER', 'CONFIRMED', CURRENT_DATE, 0, 0, '$OWNER', '$MAIN_BRANCH', 'LOAN_SERVICING_BRANCH', 'IN_PERSON', '$2', $3, $4, now())"
}
"${PSQL[@]}" -q <<SQL || fail "no se pudo sembrar cliente y préstamo."
BEGIN;
SELECT set_config('app.tenant_id', '$TENANT', false);
SELECT set_config('app.branch_scope_enabled', 'false', false);
INSERT INTO clients (id, tenant_id, first_name, last_name, phone, created_by, reviewed_by, reviewed_at, approval_status, status, policy_version_id, policy_snapshot, origin_branch_id, servicing_branch_id)
VALUES ('$CLIENT', '$TENANT', 'Ana', 'Reyes', '8095550131', '$OWNER', '$OWNER', CURRENT_TIMESTAMP, 'APPROVED', 'ACTIVE', '$POLICY', '{}', '$MAIN_BRANCH', '$MAIN_BRANCH');
INSERT INTO loans (id, tenant_id, client_id, loan_number, principal, annual_interest_rate, installment_count, frequency, disbursement_date, first_payment_date, planned_first_payment_date, total_interest, total_payable, status, created_by, currency, policy_version_id, policy_snapshot, product_snapshot, origin_branch_id, servicing_branch_id)
VALUES ('$LOAN', '$TENANT', '$CLIENT', 'PL-131', 5000, 12, 2, 'MONTHLY', CURRENT_DATE, CURRENT_DATE + 30, CURRENT_DATE + 30, 0, 5000, 'ACTIVE', '$OWNER', 'DOP', '$POLICY', '{}', '{}', '$MAIN_BRANCH', '$MAIN_BRANCH');
COMMIT;
SQL
runtime_rejects 'payments_cash_link_session_131' "$(cobro 'PL-C1' 'SESSION_LINKED' NULL NULL)"
runtime_rejects 'payments_cash_link_session_131' "$(cobro 'PL-C2' 'LATE_ADJUSTMENT' NULL NULL)"
runtime_ok "$(cobro 'PL-C3' 'DIRECT_OWNER' NULL NULL);" "un cobro sin jornada del propietario sigue siendo legítimo."
runtime_ok "$(cobro 'PL-C4' 'LEGACY_UNLINKED' NULL NULL);" "un cobro histórico sin jornada sigue siendo legítimo."
info "Clase 6: un cobro no puede decir que tiene jornada y no tenerla."

SIN_PIN="$("${PSQL[@]}" -Atqc "SELECT coalesce(string_agg(p.proname, ','), '') FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace JOIN pg_language l ON l.oid = p.prolang WHERE n.nspname='public' AND l.lanname IN ('plpgsql','sql') AND (p.proname LIKE 'cash\\_transfer%' OR p.proname LIKE 'accounting\\_%' OR p.proname LIKE 'cash\\_legacy%' OR p.proname LIKE 'cash\\_vault\\_movement%' OR p.proname LIKE 'cash\\_denomination%' OR p.proname LIKE 'cash\\_officer\\_denomination%') AND NOT EXISTS (SELECT 1 FROM unnest(coalesce(p.proconfig, ARRAY[]::text[])) AS ajuste WHERE ajuste ~ '^search_path=' AND ajuste ~ 'pg_temp\\s*\$')")"
[[ -z "$SIN_PIN" ]] || fail "funciones sin pg_temp al final: $SIN_PIN."
"${RUNTIME[@]}" -Atq >/dev/null 2>&1 <<SQL
SELECT set_config('app.tenant_id','$TENANT',false);
CREATE TEMP TABLE memberships (tenant_id uuid, user_id uuid, operational_type varchar(20));
CREATE TEMP TABLE cash_transfers (tenant_id uuid, id uuid, status text, dispatched_at timestamptz, received_at timestamptz);
SQL
[[ "$("${RUNTIME[@]}" -Atq <<SQL 2>&1 | tail -1
SELECT set_config('app.tenant_id','$TENANT',false);
CREATE TEMP TABLE cash_vault_movements (tenant_id uuid, source_type text, source_id uuid, direction text, amount numeric, status text, vault_id uuid, branch_id uuid, currency text);
SELECT cash_transfer_dispatch_evidence_130('$TENANT','$FALSO')::text;
SQL
)" == "false" ]] || fail "una tabla temporal no puede fabricar evidencia."
info "Clase 6: ninguna función del dominio queda expuesta a pg_temp."

# ---------------------------------------------------------------------------
# Los escenarios a medias se cierran por donde el workflow lo permite, para que
# las verificaciones estructurales examinen un estado coherente. De paso queda
# demostrado el camino de salida de cada uno.
# ---------------------------------------------------------------------------
# P y Q: se les da el tramo que les faltaba.
runtime_ok "$(asiento_tramo 'dddddddd-dddd-4ddd-8ddd-ddddddddd322' 'dddddddd-dddd-4ddd-8ddd-ddddddddd323' "$P" 2000 'CASH_TRANSFER_RECEIPT' "$NORTH" "$ACC_VAULT" "$ACC_TRANSIT" 'CASH_TRANSFER_RECEIPT:cash_transfer:'"$P")" \
  "a P se le puede dar su recepción."
runtime_ok "$(asiento_tramo 'dddddddd-dddd-4ddd-8ddd-ddddddddd324' 'dddddddd-dddd-4ddd-8ddd-ddddddddd325' "$Q" 2000 'CASH_TRANSFER_DISPATCH' "$NORTH" "$ACC_TRANSIT" "$ACC_VAULT" 'CASH_TRANSFER_DISPATCH:cash_transfer:'"$Q")" \
  "a Q se le puede dar su despacho."
# El sobrante: tenía su salida física, le faltaba el asiento.
runtime_ok "$(asiento_tramo 'dddddddd-dddd-4ddd-8ddd-ddddddddd326' 'dddddddd-dddd-4ddd-8ddd-ddddddddd327' "$SOBRANTE" 1000 'CASH_TRANSFER_DISPATCH' "$MAIN_BRANCH" "$ACC_TRANSIT" "$ACC_VAULT" 'CASH_TRANSFER_DISPATCH:cash_transfer:'"$SOBRANTE")" \
  "al traspaso del tramo sobrante se le puede dar su despacho."
# El inventado nunca movió un peso: se rechaza y deja de decir que salió, que es
# la salida de un traspaso marcado como despachado por error.
runtime_ok "UPDATE cash_transfers SET status='REJECTED', rejected_by='$OWNER', rejected_at=now(), rejection_reason='Nunca salió efectivo', dispatched_by=NULL, dispatched_at=NULL WHERE tenant_id='$TENANT' AND id='$FALSO';" \
  "un traspaso marcado como despachado sin efectivo detrás debe poder cerrarse."
[[ "$(query "SELECT count(*) FROM cash_transfer_required_legs_131('$TENANT', '$FALSO')")" == "0" ]] \
  || fail "un traspaso que nunca despachó no debe exigir tramos."

# ---------------------------------------------------------------------------
# Lo de siempre: verifies, reaplicación y RLS forzada.
# ---------------------------------------------------------------------------
for version in 120 121 122 124 125 126 127 128 129 130 131; do
  for verification in "$DATABASE_DIR"/algocredito_verify_"$version"_*.sql; do
    [[ -f "$verification" ]] || continue
    "${PSQL[@]}" -c "SET default_transaction_read_only = on" -f "$verification" >/dev/null 2>"$WORK_DIR/verify.err" \
      || { tail -3 "$WORK_DIR/verify.err" >&2; fail "verify $version falló."; }
  done
done
info "Verifies 120–131 en verde."

"${PSQL[@]}" -q -f "$DATABASE_DIR/algocredito_upgrade_131_physical_provenance_and_leg_integrity.sql" >/dev/null 2>&1 \
  || fail "la 131 no es idempotente."
info "La 131 se reaplica sin romper nada."

SIN_FORCE="$("${PSQL[@]}" -Atqc "SELECT coalesce(string_agg(relname, ','), '') FROM pg_class WHERE relname IN ('cash_legacy_regularizations','accounting_events','accounting_journal_entries','cash_transfers','cash_vault_movements','payments') AND NOT relforcerowsecurity")"
[[ -z "$SIN_FORCE" ]] || fail "sin RLS forzada: $SIN_FORCE."
[[ "$("${PSQL[@]}" -Atqc "SELECT rolsuper::text || ',' || rolbypassrls::text FROM pg_roles WHERE rolname='app_runtime'")" == "false,false" ]] \
  || fail "el rol de la aplicación no puede ser superusuario ni saltarse la RLS."
info "RLS forzada y rol de aplicación sin privilegios extra."

printf 'OK: la 131 fija la procedencia física, exige cada tramo y empareja hecho con asiento.\n'
