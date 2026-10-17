#!/usr/bin/env bash
# 157 -> 158: cashier identity codes and global CJ/EG series, disposable cluster.
# Historical cash codes are frozen as a floor, never rewritten; runtime cannot
# write the frozen registry nor the retired per-cashier counters.
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
source "$ROOT/deployment/scripts/lib/migration-policy.sh"
for tool in initdb pg_ctl createdb psql pg_restore sha256sum python3; do
 command -v "$tool" >/dev/null || { echo "BLOCKED: missing $tool"; exit 69; }
done
WORK="$(mktemp -d /tmp/ac-cash158.XXXXXX)"; PORT="$((56000 + RANDOM % 900))"
# This is a historical 157→158 test even when newer upgrades exist. Keep
# its original target/negative evidence reproducible, without editing SQL158.
TARGET_DATABASE="$WORK/database"
python3 - "$ROOT" "$TARGET_DATABASE" <<'PY'
import hashlib,json,re,sys
from pathlib import Path
root,target=map(Path,sys.argv[1:]); target.mkdir()
for source in (root/'database').iterdir():
 if not source.is_file() or source.name in ['algocredito_baseline.json','algocredito_baseline_compatibility.json']: continue
 match=re.match(r'algocredito_(?:upgrade|preflight|verify)_(\d+)',source.name)
 if match and int(match[1])>158: continue
 (target/source.name).symlink_to(source)
artifact='algocredito_baseline_v158.backup'
fingerprint=json.loads((root/'database/algocredito_baseline_fingerprints.json').read_text())['baselines']['158']
manifest={'formatVersion':1,'baselineVersion':158,'artifact':artifact,
 'sha256':hashlib.sha256((root/'database'/artifact).read_bytes()).hexdigest(),**fingerprint}
(target/'algocredito_baseline.json').write_text(json.dumps(manifest))
(target/'algocredito_baseline_compatibility.json').write_text(
 (root/'deployment/reports/baseline-compatibility-policy-v158.json').read_text())
PY
cleanup() { pg_ctl -D "$WORK/pg" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"; }
trap cleanup EXIT INT TERM
export PGGSSENCMODE=disable PGCONNECT_TIMEOUT=5 PGOPTIONS='-c client_min_messages=warning'
initdb -D "$WORK/pg" --auth=trust --no-locale -E UTF8 >/dev/null
pg_ctl -D "$WORK/pg" -o "-F -p $PORT -h 127.0.0.1 -k $WORK" -l "$WORK/pg.log" -w start >/dev/null
ADMIN="postgresql://$(id -un)@127.0.0.1:$PORT/postgres"
psql "$ADMIN" -Xq -v ON_ERROR_STOP=1 -c 'CREATE ROLE cash_migrator LOGIN NOSUPERUSER NOBYPASSRLS; CREATE ROLE cash_runtime LOGIN NOSUPERUSER NOBYPASSRLS'
createdb -h 127.0.0.1 -p "$PORT" -O cash_migrator cash158
URL="postgresql://cash_migrator@127.0.0.1:$PORT/cash158"
RUNTIME="postgresql://cash_runtime@127.0.0.1:$PORT/cash158"
run() { psql "$URL" -Xq -v ON_ERROR_STOP=1 "$@"; }
rt() { psql "$RUNTIME" -Xq -v ON_ERROR_STOP=1 "$@"; }
app_baseline_artifact_verified "$ROOT/database" algocredito_baseline_v157.backup
pg_restore --exit-on-error --no-owner --no-privileges --dbname="$URL" "$ROOT/database/algocredito_baseline_v157.backup"
[[ "$(run -Atc 'SELECT max(version) FROM schema_migrations')" == 157 ]]

A=11111111-1111-4111-8111-111111111158
B=22222222-2222-4222-8222-222222222158
JUAN=a1111111-1111-4111-8111-111111111158
MARIA=a2222222-2222-4222-8222-222222222158
PEDRO=a3333333-3333-4333-8333-333333333158
LUIS=a4444444-4444-4444-8444-444444444158
run >/dev/null <<SQL
BEGIN;
INSERT INTO organizations(id,name,slug,currency,timezone) VALUES
 ('$A','Synthetic cash A','cash158-a','DOP','America/Santo_Domingo'),
 ('$B','Synthetic cash B','cash158-b','DOP','America/Santo_Domingo');
INSERT INTO users(id,name,email,username,password_hash) VALUES
 ('$JUAN','Juan','juan158@example.test','juan158','test-only'),
 ('$MARIA','Maria','maria158@example.test','maria158','test-only'),
 ('$PEDRO','Pedro','pedro158@example.test','pedro158','test-only'),
 ('$LUIS','Luis','luis158@example.test','luis158','test-only');
SELECT set_config('app.tenant_id','$A',true);
INSERT INTO roles(id,tenant_id,code,name) VALUES ('b1111111-1111-4111-8111-111111111158','$A','CAJA','Caja');
INSERT INTO memberships(tenant_id,user_id,role_id,role)
 SELECT '$A',u.id,'b1111111-1111-4111-8111-111111111158','ADMIN'::member_role FROM users u WHERE u.id IN ('$JUAN','$MARIA','$LUIS');
SELECT ensure_cashier_identity_132('$A','$JUAN');
SELECT ensure_cashier_identity_132('$A','$MARIA');
INSERT INTO cash_registers(id,tenant_id,branch_id,code,name,currency)
 SELECT 'c1111111-1111-4111-8111-111111111158',tenant_id,id,'CAJA-01','Caja 01','DOP' FROM branches WHERE tenant_id='$A';
INSERT INTO cash_sessions(id,tenant_id,branch_id,cash_register_id,opened_by,responsible_user_id,currency,operational_date,idempotency_key,session_code)
 SELECT 'd1111111-1111-4111-8111-111111111158',r.tenant_id,r.branch_id,r.id,'$JUAN','$JUAN','DOP','2026-09-01',gen_random_uuid(),'CJ-0001'
 FROM cash_registers r WHERE r.id='c1111111-1111-4111-8111-111111111158';
-- Per-cashier history: duplicates across cashiers are real and must survive.
INSERT INTO cash_movements(tenant_id,branch_id,cash_session_id,movement_type,direction,category,amount,currency,operational_date,reason,created_by,idempotency_key,sequence_code)
 SELECT s.tenant_id,s.branch_id,s.id,'OTHER',v.dir,'Fixture',10,'DOP','2026-09-01','Fixture histórico','$JUAN',gen_random_uuid(),v.code
 FROM cash_sessions s CROSS JOIN (VALUES ('INFLOW','CJ-0002'),('INFLOW','CJ-0003'),('INFLOW','ING-0007'),('INFLOW','CJ-0002'),
  ('OUTFLOW','EG-0001'),('OUTFLOW','EG-0004'),('OUTFLOW','EG-0001')) v(dir,code)
 WHERE s.id='d1111111-1111-4111-8111-111111111158';
INSERT INTO cash_cashier_sequences(tenant_id,cashier_user_id,prefix_income,next_income_value,prefix_egress,next_egress_value,updated_by) VALUES
 ('$A','$JUAN','CJ',4,'EG',5,'$JUAN'),
 ('$A','$MARIA','ING',41,'EG',2,'$JUAN');
SELECT set_config('app.tenant_id','$B',true);
INSERT INTO roles(id,tenant_id,code,name) VALUES ('b2222222-2222-4222-8222-222222222158','$B','CAJA','Caja');
INSERT INTO memberships(tenant_id,user_id,role_id,role) VALUES ('$B','$PEDRO','b2222222-2222-4222-8222-222222222158','ADMIN');
SELECT ensure_cashier_identity_132('$B','$PEDRO');
COMMIT;
SQL
history() {
 run -Atc "BEGIN; SELECT set_config('app.tenant_id','$1',true);
  SELECT md5(concat_ws('|',
   (SELECT string_agg(coalesce(sequence_code,'-'),',' ORDER BY id) FROM cash_movements),
   (SELECT string_agg(coalesce(session_code,'-'),',' ORDER BY id) FROM cash_sessions),
   (SELECT string_agg(user_id::text||'='||cashier_code,',' ORDER BY user_id) FROM cashier_identities_132),
   (SELECT string_agg(to_jsonb(q)::text,',' ORDER BY cashier_user_id) FROM cash_cashier_sequences q))); COMMIT;" | tail -1
}
BEFORE_A="$(history "$A")"; BEFORE_B="$(history "$B")"

mkdir "$WORK/bin" "$WORK/log"
cat > "$WORK/bin/systemctl" <<'SH'
#!/usr/bin/env bash
[[ "$1" != show ]] || { echo loaded; exit 0; }
[[ "$1" != is-active ]] || exit 3
exit 1
SH
chmod +x "$WORK/bin/systemctl"
printf 'MIGRATION_DATABASE_URL=%s\n' "$URL" > "$WORK/migration.env"
printf 'DATABASE_URL=%s\nAPP_DB_ROLE=cash_runtime\n' "$RUNTIME" > "$WORK/app.env"
migrate() {
 env -u DATABASE_URL -u MIGRATION_DATABASE_URL PATH="$WORK/bin:$PATH" APP_MIGRATE_SELFTEST=1 APP_INSTANCE_ANCHOR="$WORK/none" \
  MIGRATION_ENV="$WORK/migration.env" APP_ENV="$WORK/app.env" MIGRATION_LOG_DIR="$WORK/log" \
  bash "$ROOT/deployment/scripts/migrate.sh" --maintenance-window "$TARGET_DATABASE" > "$WORK/migrate.log" 2>&1 || { tail -20 "$WORK/migrate.log"; return 1; }
}
migrate
[[ "$(run -Atc 'SELECT max(version) FROM schema_migrations')" == 158 ]]
[[ "$(history "$A")" == "$BEFORE_A" && "$(history "$B")" == "$BEFORE_B" ]] || { echo 'FAIL: historical cash codes or identities changed'; exit 1; }
echo 'PASS: official migrate.sh 157 -> 158; historical codes, duplicates and identities intact'

legacy() {
 run -Atc "BEGIN; SELECT set_config('app.tenant_id','$1',true);
  SELECT concat_ws(':',count(*) FILTER (WHERE module='CASH_INCOME'),coalesce(max(ordinal) FILTER (WHERE module='CASH_INCOME'),0),
   count(*) FILTER (WHERE module='CASH_EGRESS'),coalesce(max(ordinal) FILTER (WHERE module='CASH_EGRESS'),0))
  FROM cash_sequence_legacy_codes; COMMIT;" | tail -1
}
# A income: CJ-0001..0003, ING-0007 and counter ING-0040 (CJ-0003 repeats; one row per code).
# A egress: EG-0001, EG-0004 (counters only repeat them). B: no history.
[[ "$(legacy "$A")" == "5:40:2:4" ]] || { echo "FAIL: legacy registry A $(legacy "$A")"; exit 1; }
[[ "$(legacy "$B")" == "0:0:0:0" ]] || { echo "FAIL: legacy registry B $(legacy "$B")"; exit 1; }
echo 'PASS: legacy registry is the floor (next CJ-000041 / EG-000005 for A; B starts at 1)'

# Runtime: non owner, NOBYPASSRLS, cannot rewrite the frozen history.
rt >/dev/null <<SQL
BEGIN;
SELECT set_config('app.tenant_id','$A',true);
DO \$\$ BEGIN
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolbypassrls)) THEN RAISE EXCEPTION 'runtime excessive privilege'; END IF;
 IF EXISTS(SELECT 1 FROM pg_class WHERE relname IN ('cash_sequence_legacy_codes','cash_cashier_sequences','cashier_identities_132')
   AND relowner=(SELECT oid FROM pg_roles WHERE rolname=current_user)) THEN RAISE EXCEPTION 'runtime owns cash identity tables'; END IF;
 IF has_table_privilege('cash_sequence_legacy_codes','INSERT') OR has_table_privilege('cash_sequence_legacy_codes','UPDATE')
   OR has_table_privilege('cash_sequence_legacy_codes','DELETE') OR has_table_privilege('cash_sequence_legacy_codes','TRUNCATE')
   OR NOT has_table_privilege('cash_sequence_legacy_codes','SELECT') THEN RAISE EXCEPTION 'legacy registry privileges'; END IF;
 IF has_table_privilege('cash_cashier_sequences','INSERT') OR has_table_privilege('cash_cashier_sequences','UPDATE')
   OR has_table_privilege('cash_cashier_sequences','DELETE') THEN RAISE EXCEPTION 'retired counters still writable'; END IF;
 IF (SELECT count(*) FROM cash_sequence_legacy_codes)<>7 THEN RAISE EXCEPTION 'runtime cannot read own legacy'; END IF;
 IF (SELECT ensure_cashier_identity_158('$A','$LUIS'))<>'CAJ0001' THEN RAISE EXCEPTION 'new cashier default is not CAJ0001'; END IF;
 IF (SELECT ensure_cashier_identity_132('$A','$LUIS'))<>'CAJ0001' THEN RAISE EXCEPTION '132 does not delegate'; END IF;
END \$\$;
SELECT set_config('app.tenant_id','$B',true);
DO \$\$ BEGIN
 IF EXISTS(SELECT 1 FROM cash_sequence_legacy_codes) OR (SELECT count(*) FROM cashier_identities_132)<>1 THEN RAISE EXCEPTION 'tenant isolation failed'; END IF;
END \$\$;
ROLLBACK;
SQL
if rt -c "BEGIN; SELECT set_config('app.tenant_id','$A',true); UPDATE cash_cashier_sequences SET next_income_value=99; COMMIT;" >/dev/null 2>"$WORK/runtime.err"; then
 echo 'FAIL: runtime rewrote retired counters'; exit 1; fi
grep -q 'permission denied' "$WORK/runtime.err" || { cat "$WORK/runtime.err"; exit 1; }
echo 'PASS: runtime non owner/RLS, CAJ0001 default, frozen registry and retired counters not writable'

# Even the owner cannot edit or delete the frozen registry.
for statement in 'UPDATE cash_sequence_legacy_codes SET ordinal=1' 'DELETE FROM cash_sequence_legacy_codes' 'TRUNCATE cash_sequence_legacy_codes'; do
 if run -c "BEGIN; SELECT set_config('app.tenant_id','$A',true); $statement; COMMIT;" >/dev/null 2>"$WORK/owner.err"; then
  echo "FAIL: owner executed '$statement' on the frozen registry"; exit 1; fi
 grep -q 'Historical cash sequence codes are immutable' "$WORK/owner.err" || { cat "$WORK/owner.err"; exit 1; }
done
echo 'PASS: frozen registry rejects UPDATE/DELETE/TRUNCATE even for the owner'

# Optional recertification probe: the frozen registry is not a substitute for
# protecting the operation's original identifier. Every probe is rolled back.
if [[ "${CASH158_CHECK_HISTORY:-0}" == 1 ]]; then
 failures=0
 for target in 'cash_movements:sequence_code' 'cash_sessions:session_code'; do
  table="${target%%:*}"; column="${target##*:}"
  if rt -c "BEGIN; SELECT set_config('app.tenant_id','$A',true),
     set_config('app.branch_scope_enabled','true',true),set_config('app.branch_all','true',true);
     UPDATE $table SET $column='HISTORY-PROBE' WHERE tenant_id='$A'; ROLLBACK;" \
     >"$WORK/history-probe.log" 2>&1; then
   echo "FAIL: nonowner runtime rewrote historical $table.$column (probe rolled back)"
   failures=$((failures+1))
  else
   # A disconnected database or a missing grant must not pass as a guard.
   grep -Eq 'CASH.*(CODE|SEQUENCE).*IMMUTABLE|permission denied.*(cash_movements|cash_sessions)' "$WORK/history-probe.log" \
     || { cat "$WORK/history-probe.log"; exit 1; }
   echo "PASS: runtime cannot rewrite historical $table.$column"
  fi
 done
 [[ "$failures" == 0 ]] || exit 1
fi

# New-series reservations after 158 are never re-registered as legacy codes.
run >/dev/null <<SQL
BEGIN;
SELECT set_config('app.tenant_id','$A',true);
INSERT INTO cash_movements(tenant_id,branch_id,cash_session_id,movement_type,direction,category,amount,currency,operational_date,reason,created_by,idempotency_key,sequence_code)
 SELECT s.tenant_id,s.branch_id,s.id,'OTHER','INFLOW','Fixture',10,'DOP','2026-10-17','Nueva serie','$JUAN',gen_random_uuid(),'CJ-000041'
 FROM cash_sessions s WHERE s.id='d1111111-1111-4111-8111-111111111158';
COMMIT;
SQL
for attempt in 1 2; do
 run -f "$ROOT/database/algocredito_preflight_158_cashier_identity_global_cash_sequences.sql" >/dev/null
 run -f "$ROOT/database/algocredito_upgrade_158_cashier_identity_global_cash_sequences.sql" >/dev/null
 run -f "$ROOT/database/algocredito_verify_158_cashier_identity_global_cash_sequences.sql" >/dev/null
done
[[ "$(legacy "$A")" == "5:40:2:4" ]] || { echo "FAIL: SQL158 repeat changed registry $(legacy "$A")"; exit 1; }
[[ "$(run -Atc 'SELECT count(*) FROM schema_migrations WHERE version=158')" == 1 ]]
migrate
[[ "$(legacy "$A")" == "5:40:2:4" && "$(run -Atc 'SELECT max(version) FROM schema_migrations')" == 158 ]]
echo 'PASS: SQL158/verify repeat and no-change upgrade keep the frozen floor; new series not registered as legacy'
