#!/usr/bin/env bash
# Scope equivalence from the original 216 backup using a disposable role and database.
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
DB="$ROOT/database"
source "$ROOT/deployment/scripts/lib/migration-policy.sh"
app_baseline_artifact_verified "$DB" algocredito_baseline_v216.backup
export PGGSSENCMODE=disable PGCONNECT_TIMEOUT=5
WORK="$(mktemp -d /tmp/ac-rls217.XXXXXX)"
PORT="$((57600+RANDOM%700))"
cleanup() { pg_ctl -D "$WORK/pg" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"; }
trap cleanup EXIT
initdb -D "$WORK/pg" --auth=trust --no-locale -E UTF8 >/dev/null
pg_ctl -D "$WORK/pg" -o "-F -p $PORT -h 127.0.0.1 -k $WORK" -l "$WORK/postgres.log" -w start >/dev/null
createdb -h 127.0.0.1 -p "$PORT" rls217_test
URL="postgresql://$(id -un)@127.0.0.1:$PORT/rls217_test"
sql() { psql "$URL" -XqAt -v ON_ERROR_STOP=1 "$@"; }
pg_restore --exit-on-error --no-owner --no-privileges --dbname="$URL" "$DB/algocredito_baseline_v216.backup"
sql <<'SQL'
CREATE ROLE rls217_runtime LOGIN NOSUPERUSER NOBYPASSRLS;
INSERT INTO organizations(id,name,slug,currency) VALUES
 ('10000000-0000-4000-8000-000000000001','Tenant A','rls217-a','DOP'),
 ('10000000-0000-4000-8000-000000000002','Tenant B','rls217-b','DOP'),
 ('10000000-0000-4000-8000-000000000003','Tenant C','rls217-c','DOP');
BEGIN;
INSERT INTO report_portfolio_captures(tenant_id,methodology_version)
 SELECT id,1 FROM organizations WHERE slug IN ('rls217-a','rls217-b');
INSERT INTO report_portfolio_capture_loans(tenant_id,observed_on,loan_id,branch_id,currency,principal,delinquency_days)
 SELECT c.tenant_id,c.observed_on,gen_random_uuid(),('20000000-0000-4000-8000-00000000000'||b)::uuid,'DOP',b*100+CASE WHEN c.tenant_id='10000000-0000-4000-8000-000000000002' THEN 1000 ELSE 0 END,0
 FROM report_portfolio_captures c CROSS JOIN generate_series(1,2) b;
INSERT INTO report_portfolio_capture_ledger(tenant_id,observed_on,loan_id,branch_id,currency,
 provision_movements,allowance_consumed,principal_charged_off,recoveries)
 SELECT tenant_id,observed_on,loan_id,branch_id,'DOP',1,0,0,0 FROM report_portfolio_capture_loans;
COMMIT;
SQL
sql -v app_role=rls217_runtime -f "$ROOT/deployment/scripts/lib/runtime-privileges.sql" >/dev/null
A=10000000-0000-4000-8000-000000000001
B=10000000-0000-4000-8000-000000000002
C=10000000-0000-4000-8000-000000000003
BRANCH_A=20000000-0000-4000-8000-000000000001
BRANCH_B=20000000-0000-4000-8000-000000000002
runtime() {
  local tenant="$1" enabled="$2" all="$3" branches="$4" query="$5"
  psql "postgresql://rls217_runtime@127.0.0.1:$PORT/rls217_test" -XqAt -v ON_ERROR_STOP=1 \
    -v tenant="$tenant" -v enabled="$enabled" -v all="$all" -v branches="$branches" -v query="$query" <<'SQL'
BEGIN;
SET LOCAL app.tenant_id TO :'tenant';
SET LOCAL app.branch_scope_enabled TO :'enabled';
SET LOCAL app.branch_all TO :'all';
SET LOCAL app.branch_ids TO :'branches';
:query
ROLLBACK;
SQL
}
scope() {
  runtime "$1" "$2" "$3" "$4" "SELECT
   (SELECT count(*) FROM report_portfolio_captures),
   (SELECT array_agg(principal ORDER BY principal) FROM report_portfolio_capture_loans),
   (SELECT array_agg(branch_id ORDER BY branch_id) FROM report_portfolio_capture_ledger);"
}
check_scope() {
  [[ $(scope "$A" true false "$BRANCH_A") == "1|{100}|{$BRANCH_A}" ]]
  [[ $(scope "$A" true false "$BRANCH_B") == "1|{200}|{$BRANCH_B}" ]]
  [[ $(scope "$A" true false "") == '1||' ]]
  [[ $(scope "$A" true true "") == "1|{100,200}|{$BRANCH_A,$BRANCH_B}" ]]
  [[ $(scope "$A" false false "") == "1|{100,200}|{$BRANCH_A,$BRANCH_B}" ]]
  [[ $(scope "$A" "" false "") == "1|{100,200}|{$BRANCH_A,$BRANCH_B}" ]]
  [[ $(scope "$B" true false "$BRANCH_A") == "1|{1100}|{$BRANCH_A}" ]]
  [[ $(scope "" true true "$BRANCH_A") == '0||' ]]
}
check_write_scope() {
  local fixture
  fixture=$(cat <<'SQL'
DO $fixture$
DECLARE
  own_tenant uuid := current_setting('app.tenant_id')::uuid;
  allowed_branch uuid := current_setting('app.branch_ids')::uuid;
  other_branch uuid := '20000000-0000-4000-8000-000000000002';
  other_tenant uuid := '10000000-0000-4000-8000-000000000002';
  observed date;
BEGIN
  INSERT INTO report_portfolio_captures(tenant_id,methodology_version) VALUES (own_tenant,1)
    RETURNING observed_on INTO observed;
  INSERT INTO report_portfolio_capture_loans(tenant_id,observed_on,loan_id,branch_id,currency,principal,delinquency_days)
    VALUES (own_tenant,observed,gen_random_uuid(),allowed_branch,'DOP',100,0);
  INSERT INTO report_portfolio_capture_ledger(tenant_id,observed_on,loan_id,branch_id,currency,
      provision_movements,allowance_consumed,principal_charged_off,recoveries)
    VALUES (own_tenant,observed,gen_random_uuid(),allowed_branch,'DOP',1,0,0,0);
  BEGIN
    INSERT INTO report_portfolio_captures(tenant_id,methodology_version) VALUES (other_tenant,1);
    RAISE EXCEPTION 'cross-tenant insert accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO report_portfolio_capture_loans(tenant_id,observed_on,loan_id,branch_id,currency,principal,delinquency_days)
      VALUES (own_tenant,observed,gen_random_uuid(),other_branch,'DOP',100,0);
    RAISE EXCEPTION 'cross-branch loan insert accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO report_portfolio_capture_ledger(tenant_id,observed_on,loan_id,branch_id,currency,
        provision_movements,allowance_consumed,principal_charged_off,recoveries)
      VALUES (own_tenant,observed,gen_random_uuid(),other_branch,'DOP',1,0,0,0);
    RAISE EXCEPTION 'cross-branch ledger insert accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END $fixture$;
SQL
)
  runtime "$C" true false "$BRANCH_A" "$fixture"
}
check_scope
check_write_scope
ledger() { sql -c 'SELECT md5(jsonb_agg(to_jsonb(m) ORDER BY version)::text) FROM schema_migrations m WHERE version<=216'; }
rows() {
  sql -c "SELECT md5(jsonb_build_array(
    (SELECT jsonb_agg(to_jsonb(c) ORDER BY tenant_id,observed_on) FROM report_portfolio_captures c),
    (SELECT jsonb_agg(to_jsonb(l) ORDER BY tenant_id,observed_on,loan_id) FROM report_portfolio_capture_loans l),
    (SELECT jsonb_agg(to_jsonb(l) ORDER BY tenant_id,observed_on,loan_id,branch_id,currency) FROM report_portfolio_capture_ledger l))::text)"
}
before_ledger=$(ledger)
before_rows=$(rows)
for attempt in 1 2; do
  for step in preflight upgrade verify; do
    sql -f "$DB/algocredito_${step}_217_reporting_rls_initplan.sql"
  done
  check_scope
  check_write_scope
  [[ $(ledger) == "$before_ledger" && $(rows) == "$before_rows" ]]
done
for table in report_portfolio_capture_loans report_portfolio_capture_ledger; do
  runtime "$A" true false "$BRANCH_A" "EXPLAIN (VERBOSE, FORMAT JSON) SELECT * FROM public.$table;" > "$WORK/$table.json"
  python3 - "$WORK/$table.json" <<'PY'
import json
import sys

def nodes(plan):
    yield plan
    for child in plan.get("Plans", []):
        yield from nodes(child)

root = json.load(open(sys.argv[1]))[0]["Plan"]
references = [p for p in nodes(root) if "app.branch_ids" in repr(p.get("Output", []))]
assert len(references) == 1 and references[0]["Parent Relationship"] == "InitPlan"
assert all("app.branch_ids" not in str(v) for p in nodes(root)
           for k, v in p.items() if k in ("Filter", "Index Cond", "Recheck Cond"))
PY
done
echo 'PASS: 216/217 identical tenant/branch scope, both InitPlans, rows and ledger preserved, repeat safe.'
