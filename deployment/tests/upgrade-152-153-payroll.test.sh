#!/usr/bin/env bash
# Upgrade 152 -> 153 with closed payroll history and tenant-isolation checks.
set -Eeuo pipefail

TEST_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd -- "$TEST_DIR/../.." && pwd)"
DATABASE_DIR="${APP_TEST_DATABASE_DIR:-$ROOT/database}"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/algocredito-payroll-152-153.XXXXXX")"
PORT="$((57000 + RANDOM % 800))"
cleanup() {
  pg_ctl -D "$WORK/pg" stop -m immediate >/dev/null 2>&1 || true
  rm -rf "$WORK"
}
trap cleanup EXIT INT TERM
fail() { echo "FAIL upgrade 152 -> 153 payroll: $*" >&2; exit 1; }

for tool in initdb pg_ctl psql pg_restore sha256sum python3; do
  command -v "$tool" >/dev/null || { echo "BLOCKED: missing $tool" >&2; exit 69; }
done

BASELINE_VERSION="$(python3 - "$DATABASE_DIR/algocredito_baseline.json" <<'PY'
import json,sys
print(json.load(open(sys.argv[1],encoding='utf-8'))['baselineVersion'])
PY
)"
[[ "$BASELINE_VERSION" == 153 ]] || fail "expected target 153, found $BASELINE_VERSION"
ARTIFACT="$DATABASE_DIR/algocredito_baseline_v152.backup"
[[ -s "$ARTIFACT" ]] || fail "missing schema 152 source artifact"
EXPECTED_SHA="$(awk '{print $1}' "$DATABASE_DIR/algocredito_baseline_v152.backup.sha256")"
ACTUAL_SHA="$(sha256sum "$ARTIFACT" | awk '{print $1}')"
[[ "$EXPECTED_SHA" == "$ACTUAL_SHA" ]] || fail 'schema 152 artifact checksum differs'

mkdir -p "$WORK/etc" "$WORK/log" "$WORK/bin"
initdb -D "$WORK/pg" -U postgres --auth=trust --no-locale -E UTF8 >/dev/null
pg_ctl -D "$WORK/pg" -w -l "$WORK/pg.log" \
  -o "-F -p $PORT -c listen_addresses=127.0.0.1 -c unix_socket_directories=''" start >/dev/null
cat > "$WORK/bin/systemctl" <<'SH'
#!/usr/bin/env bash
[[ "${1:-}" != show ]] || { echo loaded; exit 0; }
[[ "${1:-}" != is-active ]] || exit 3
exit 1
SH
chmod +x "$WORK/bin/systemctl"

ADMIN="postgresql://postgres@127.0.0.1:$PORT/postgres"
psql "$ADMIN" -Xq -v ON_ERROR_STOP=1 \
  -c 'CREATE ROLE payroll_migrator LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS' \
  -c 'CREATE ROLE payroll_runtime LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS' \
  -c "CREATE DATABASE payroll_compat OWNER payroll_migrator ENCODING 'UTF8'"
URL="postgresql://payroll_migrator@127.0.0.1:$PORT/payroll_compat"
DBADMIN="postgresql://postgres@127.0.0.1:$PORT/payroll_compat"
RUNTIME_URL="postgresql://payroll_runtime@127.0.0.1:$PORT/payroll_compat"
pg_restore --exit-on-error --single-transaction --no-owner --no-privileges \
  --dbname="$URL" "$ARTIFACT" >/dev/null

# Two tenants with closed payrolls and manual earning/deduction snapshots.
psql "$DBADMIN" -Xq -v ON_ERROR_STOP=1 <<'SQL'
INSERT INTO organizations(id,name,slug,currency,timezone) VALUES
 ('11111111-1111-4111-8111-111111111153','Payroll compatibility A','payroll-compat-a','DOP','America/Santo_Domingo'),
 ('22222222-2222-4222-8222-222222222153','Payroll compatibility B','payroll-compat-b','DOP','America/Santo_Domingo');
INSERT INTO users(id,name,email,username,password_hash) VALUES
 ('33333333-3333-4333-8333-333333333153','Payroll fixture','payroll-fixture@example.test','payroll-fixture','test-only');
INSERT INTO employees(tenant_id,employee_code,first_name,last_name,position,hired_on,base_salary,currency,created_by) VALUES
 ('11111111-1111-4111-8111-111111111153','EMP-COMPAT-A','Ada','A','Analista','2025-01-01',40000,'DOP','33333333-3333-4333-8333-333333333153'),
 ('22222222-2222-4222-8222-222222222153','EMP-COMPAT-B','Bea','B','Analista','2025-01-01',50000,'DOP','33333333-3333-4333-8333-333333333153');
INSERT INTO payroll_concepts(tenant_id,code,name,kind,calculation,value,created_by) VALUES
 ('11111111-1111-4111-8111-111111111153','BONO_HIST','Bono histórico','EARNING','MANUAL',0,'33333333-3333-4333-8333-333333333153'),
 ('22222222-2222-4222-8222-222222222153','BONO_HIST','Bono histórico','EARNING','MANUAL',0,'33333333-3333-4333-8333-333333333153');
INSERT INTO payroll_periods(tenant_id,code,name,starts_on,ends_on,pay_date,pay_frequency,currency,created_by) VALUES
 ('11111111-1111-4111-8111-111111111153','NOM-COMPAT-A','Nómina histórica A','2026-09-01','2026-09-30','2026-09-30','MONTHLY','DOP','33333333-3333-4333-8333-333333333153'),
 ('22222222-2222-4222-8222-222222222153','NOM-COMPAT-B','Nómina histórica B','2026-09-01','2026-09-30','2026-09-30','MONTHLY','DOP','33333333-3333-4333-8333-333333333153');
INSERT INTO payroll_items(tenant_id,period_id,employee_id,employee_snapshot,base_salary_snapshot,currency,gross_amount,deductions_amount,net_amount)
SELECT e.tenant_id,p.id,e.id,jsonb_build_object('name',e.first_name||' '||e.last_name,'position',e.position),e.base_salary,'DOP',45000,5000,40000
  FROM employees e JOIN payroll_periods p ON p.tenant_id=e.tenant_id;
INSERT INTO payroll_item_lines(tenant_id,item_id,concept_id,kind,code,label,calculation,rate,amount,source,sort_order)
SELECT e.tenant_id,i.id,c.id,'EARNING','BONO_HIST','Bono histórico','MANUAL',NULL,5000,'MANUAL',500
  FROM employees e JOIN payroll_items i ON i.employee_id=e.id JOIN payroll_concepts c ON c.tenant_id=e.tenant_id;
UPDATE payroll_periods p SET status='CALCULATED',calculated_at='2026-09-30T12:00:00Z',calculated_by='33333333-3333-4333-8333-333333333153'
 WHERE p.code LIKE 'NOM-COMPAT-%';
UPDATE payroll_periods p SET status='APPROVED',approved_at='2026-09-30T13:00:00Z',approved_by='33333333-3333-4333-8333-333333333153'
 WHERE p.code LIKE 'NOM-COMPAT-%';
UPDATE payroll_periods p SET status='CLOSED',closed_at='2026-09-30T14:00:00Z',closed_by='33333333-3333-4333-8333-333333333153'
 WHERE p.code LIKE 'NOM-COMPAT-%';
SQL

snapshot() {
  psql "$DBADMIN" -XAtq -v ON_ERROR_STOP=1 <<'SQL'
SELECT jsonb_build_object(
 'concepts',(SELECT jsonb_agg(to_jsonb(x) ORDER BY tenant_id,code) FROM (
   SELECT tenant_id,code,name,kind,calculation,value,cap_amount,applies_by_default,is_active,sort_order,notes,created_by,created_at,updated_at,base_cap_amount,base_exclude_codes,brackets,bracket_period FROM payroll_concepts
 ) x),
 'periods',(SELECT jsonb_agg(to_jsonb(x) ORDER BY tenant_id,code) FROM (
   SELECT tenant_id,code,name,starts_on,ends_on,pay_date,pay_frequency,currency,status,employee_count,total_gross,total_deductions,total_net,calculated_at,calculated_by,approved_at,approved_by,closed_at,closed_by,created_by FROM payroll_periods
 ) x),
 'items',(SELECT jsonb_agg(to_jsonb(x) ORDER BY tenant_id,employee_id) FROM (
   SELECT tenant_id,period_id,employee_id,employee_snapshot,base_salary_snapshot,currency,gross_amount,deductions_amount,net_amount FROM payroll_items
 ) x),
 'lines',(SELECT jsonb_agg(to_jsonb(x) ORDER BY tenant_id,code) FROM (
   SELECT tenant_id,item_id,concept_id,kind,code,label,calculation,rate,amount,source,sort_order FROM payroll_item_lines
 ) x)
)::text;
SQL
}
BEFORE="$(snapshot)"

run_migrate() {
  printf 'MIGRATION_DATABASE_URL=%s\n' "$URL" > "$WORK/etc/migration.env"
  printf 'DATABASE_URL=%s\nAPP_DB_ROLE=payroll_runtime\n' "$RUNTIME_URL" > "$WORK/etc/app.env"
  env -u DATABASE_URL -u MIGRATION_DATABASE_URL PATH="$WORK/bin:$PATH" \
    APP_MIGRATE_SELFTEST=1 APP_SLUG=algocredito APP_INSTANCE_ANCHOR="$WORK/no-anchor" \
    MIGRATION_ENV="$WORK/etc/migration.env" APP_ENV="$WORK/etc/app.env" \
    MIGRATION_LOG_DIR="$WORK/log" bash "$ROOT/deployment/scripts/migrate.sh" \
    --maintenance-window "$DATABASE_DIR" > "$WORK/migrate.log" 2>&1
}
run_migrate || { tail -30 "$WORK/migrate.log" >&2; fail 'official migrator did not complete 152 -> 153'; }
grep -Fq 'algocredito_upgrade_153_payroll_bonus_tax_bases.sql' "$WORK/migrate.log" \
  || fail 'migration 153 was not applied in sequence'
grep -Fq 'OK algocredito_verify_153_payroll_bonus_tax_bases.sql' "$WORK/migrate.log" \
  || fail 'migration 153 verify did not pass'
[[ "$(psql "$DBADMIN" -XAtq -c 'SELECT max(version) FROM schema_migrations')" == 153 ]] \
  || fail 'migration ledger did not reach 153'
AFTER="$(snapshot)"
[[ "$BEFORE" == "$AFTER" ]] || fail 'historical payroll concepts, periods, items or lines changed'
[[ "$(psql "$DBADMIN" -XAtq -c "SELECT count(*) FROM payroll_concepts WHERE code='BONO_HIST' AND base_include_earning_codes IS NULL")" == 2 ]] \
  || fail 'existing earning concepts must preserve legacy NULL base semantics'
[[ "$(psql "$DBADMIN" -XAtq -c 'SELECT count(*) FROM payroll_item_lines WHERE basis_snapshot IS NULL')" == 2 ]] \
  || fail 'existing payroll line snapshots must remain NULL, not be reconstructed'

# Runtime is nonowner/non-bypass and sees each tenant's rows only under its context.
psql "$RUNTIME_URL" -Xq -v ON_ERROR_STOP=1 <<'SQL'
BEGIN;
SELECT set_config('app.tenant_id','11111111-1111-4111-8111-111111111153',true);
DO $$ BEGIN
 IF (SELECT count(*) FROM payroll_periods)<>1 OR (SELECT count(*) FROM payroll_items)<>1 OR (SELECT count(*) FROM payroll_item_lines)<>1 THEN RAISE EXCEPTION 'tenant A payroll RLS isolation failed'; END IF;
 IF EXISTS(SELECT 1 FROM payroll_periods WHERE tenant_id<>'11111111-1111-4111-8111-111111111153') THEN RAISE EXCEPTION 'tenant A can see another tenant payroll'; END IF;
END $$;
SELECT set_config('app.tenant_id','22222222-2222-4222-8222-222222222153',true);
DO $$ BEGIN
 IF (SELECT count(*) FROM payroll_periods)<>1 OR (SELECT count(*) FROM payroll_items)<>1 OR (SELECT count(*) FROM payroll_item_lines)<>1 THEN RAISE EXCEPTION 'tenant B payroll RLS isolation failed'; END IF;
END $$;
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM pg_class WHERE relname IN ('payroll_concepts','payroll_item_lines') AND (NOT relrowsecurity OR NOT relforcerowsecurity)) THEN RAISE EXCEPTION 'payroll RLS/FORCE RLS was lost'; END IF;
 IF (SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname=current_user) THEN RAISE EXCEPTION 'runtime role has excessive privileges'; END IF;
END $$;
ROLLBACK;
SQL

# Official migration is safe to retry after its ledger entry is present.
run_migrate || { tail -20 "$WORK/migrate.log" >&2; fail 'repeat migrate failed'; }
[[ "$(psql "$DBADMIN" -XAtq -c 'SELECT max(version) FROM schema_migrations')" == 153 ]] \
  || fail 'repeat migrate changed the schema ledger'
[[ "$(snapshot)" == "$BEFORE" ]] || fail 'repeat migrate changed historical payroll data'

echo 'PASS: schema 152 -> 153; closed payroll history unchanged; legacy NULL bases retained; bonus lines preserved; RLS/FORCE RLS and nonowner tenant isolation PASS; repeated migrate PASS.'
