#!/usr/bin/env bash
# Real historical baselines -> current migrate.sh, separate nonowner runtime.
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
DATABASE_DIR="${APP_TEST_DATABASE_DIR:-$ROOT/database}"
source "$ROOT/deployment/scripts/lib/migration-policy.sh"
for tool in initdb pg_ctl createdb dropdb psql pg_restore pg_dump sha256sum python3; do
 command -v "$tool" >/dev/null || { echo "BLOCKED: missing $tool"; exit 69; }
done
WORK="$(mktemp -d /tmp/ac-compat.XXXXXX)"; PORT="$((57000 + RANDOM % 800))"
cleanup() { pg_ctl -D "$WORK/pg" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"; }
trap cleanup EXIT
export PGGSSENCMODE=disable PGCONNECT_TIMEOUT=5 PGOPTIONS='-c client_min_messages=warning'
mkdir "$WORK/bin" "$WORK/log"
cat > "$WORK/bin/systemctl" <<'SH'
#!/usr/bin/env bash
[[ "$1" != show ]] || { echo loaded; exit 0; }
[[ "$1" != is-active ]] || exit 3
exit 1
SH
chmod +x "$WORK/bin/systemctl"
initdb -D "$WORK/pg" --auth=trust --no-locale -E UTF8 >/dev/null
pg_ctl -D "$WORK/pg" -o "-F -p $PORT -h 127.0.0.1 -k $WORK" -l "$WORK/pg.log" -w start >/dev/null
ADMIN="postgresql://$(id -un)@127.0.0.1:$PORT/postgres"
psql "$ADMIN" -Xq -v ON_ERROR_STOP=1 -c 'CREATE ROLE compat_migrator LOGIN NOSUPERUSER NOBYPASSRLS; CREATE ROLE compat_runtime LOGIN NOSUPERUSER NOBYPASSRLS'
CURRENT="$(python3 -c 'import json,sys;print(json.load(open(sys.argv[1]))["baselineVersion"])' "$DATABASE_DIR/algocredito_baseline.json")"
SOURCES=(); while IFS= read -r version; do SOURCES+=("$version"); done < <(python3 -c 'import json,sys;print(*json.load(open(sys.argv[1]))["validationCandidates"],sep="\n")' "$DATABASE_DIR/algocredito_baseline_compatibility.json")
# Optional focused certification: every requested source must belong to the declared inventory.
if [[ -n "${BASELINE_COMPATIBILITY_SOURCES:-}" ]];then
 selected=();IFS=',' read -r -a selected <<< "$BASELINE_COMPATIBILITY_SOURCES"
 for v in "${selected[@]}";do
  [[ "$v" =~ ^[0-9]+$ && " ${SOURCES[*]} " == *" $v "* ]] || { echo "FAIL: undeclared compatibility source $v";exit 1; }
 done
 SOURCES=("${selected[@]}")
fi
OUTPUT="${BASELINE_COMPATIBILITY_EVIDENCE:-$WORK/results.json}"
printf '[]\n' > "$OUTPUT"
record() { python3 - "$OUTPUT" "$1" "$CURRENT" "$2" <<'PY'
import json,sys
p,v,t,kind=sys.argv[1:];d=json.load(open(p));d.append({'source':int(v),'target':int(t),'kind':kind,'status':'PASS','dataPreserved':True,'runtimeNonOwner':True,'rls':True});json.dump(d,open(p,'w'),indent=2)
PY
}
if [[ -n "${BASELINE_COMPATIBILITY_INTERMEDIATE_DIR:-}" && ${#SOURCES[@]} -ne 1 ]]; then
 echo 'FAIL: intermediate compatibility requires exactly one source'; exit 1
fi
create() {
 createdb -h 127.0.0.1 -p "$PORT" -O compat_migrator "$1"
 URL="postgresql://compat_migrator@127.0.0.1:$PORT/$1"
}
run() { psql "$URL" -Xq -v ON_ERROR_STOP=1 "$@"; }
migrate() {
 printf 'MIGRATION_DATABASE_URL=%s\n' "$URL" > "$WORK/migration.env"
 printf 'DATABASE_URL=postgresql://compat_runtime@127.0.0.1:%s/%s\nAPP_DB_ROLE=compat_runtime\n' "$PORT" "${URL##*/}" > "$WORK/app.env"
 env PATH="$WORK/bin:$PATH" APP_MIGRATE_SELFTEST=1 APP_INSTANCE_ANCHOR="$WORK/none" MIGRATION_ENV="$WORK/migration.env" APP_ENV="$WORK/app.env" MIGRATION_LOG_DIR="$WORK/log" bash "$ROOT/deployment/scripts/migrate.sh" --maintenance-window "${ACTIVE_DATABASE_DIR:-$DATABASE_DIR}" > "$WORK/migrate.log" 2>&1
}
for v in "${SOURCES[@]}"; do
 artifact="$(printf 'algocredito_baseline_v%03d.backup' "$v")"
 app_baseline_artifact_verified "$DATABASE_DIR" "$artifact" || { echo "FAIL: baseline $v integrity"; exit 1; }
 create "compat_$v"
 pg_restore --exit-on-error --no-owner --no-privileges --dbname="$URL" "$DATABASE_DIR/$artifact"
 expected="$(python3 - "$DATABASE_DIR/algocredito_baseline_fingerprints.json" "$v" <<'PY'
import json,sys
print(json.load(open(sys.argv[1]))['baselines'][sys.argv[2]]['dataSha256'])
PY
)"
 actual="$(run -At -f "$ROOT/deployment/scripts/lib/baseline-data-fingerprint.sql" | tail -1)"
 [[ "$actual" == "$expected" ]] || { echo "FAIL: baseline $v data fingerprint"; exit 1; }
 TENANT=11111111-1111-4111-8111-111111111163
 OTHER=22222222-2222-4222-8222-222222222163
 run <<SQL
BEGIN;
SELECT set_config('app.tenant_id','$TENANT',true);
INSERT INTO organizations(id,name,slug) VALUES('$TENANT','Synthetic compatibility A','compat-a-$v');
INSERT INTO users(id,name,username,email,password_hash) VALUES('55555555-5555-4555-8555-555555555163','Synthetic user','compat-user','compat@example.test','test-only');
INSERT INTO roles(tenant_id,code,name,permissions,is_system,is_owner) VALUES('$TENANT','OWNER','Synthetic owner',ARRAY['*']::text[],true,true);
INSERT INTO branches(tenant_id,name,code,timezone) VALUES('$TENANT','Synthetic branch','COMPAT','America/Santo_Domingo');
INSERT INTO memberships(tenant_id,user_id,role,role_id) SELECT '$TENANT','55555555-5555-4555-8555-555555555163','OWNER',id FROM roles WHERE tenant_id='$TENANT' AND code='OWNER';
INSERT INTO tenant_policy_versions(tenant_id,version,config,config_hash,change_reason) VALUES('$TENANT',1,'{}',encode(digest('{}','sha256'),'hex'),'Synthetic upgrade fixture');
INSERT INTO clients(id,tenant_id,first_name,last_name,phone,created_by,policy_version_id,policy_snapshot,origin_branch_id,servicing_branch_id) SELECT '33333333-3333-4333-8333-333333333163','$TENANT','Synthetic','Baseline','8090000000','55555555-5555-4555-8555-555555555163',p.id,'{}',b.id,b.id FROM tenant_policy_versions p JOIN branches b ON b.tenant_id=p.tenant_id WHERE p.tenant_id='$TENANT' LIMIT 1;
SELECT set_config('app.tenant_id','$OTHER',true);
INSERT INTO organizations(id,name,slug) VALUES('$OTHER','Synthetic compatibility B','compat-b-$v');
INSERT INTO roles(tenant_id,code,name,permissions,is_system,is_owner) VALUES('$OTHER','OWNER','Synthetic owner',ARRAY['*']::text[],true,true);
INSERT INTO branches(tenant_id,name,code,timezone) VALUES('$OTHER','Synthetic branch','COMPAT','America/Santo_Domingo');
INSERT INTO memberships(tenant_id,user_id,role,role_id) SELECT '$OTHER','55555555-5555-4555-8555-555555555163','OWNER',id FROM roles WHERE tenant_id='$OTHER' AND code='OWNER';
INSERT INTO tenant_policy_versions(tenant_id,version,config,config_hash,change_reason) VALUES('$OTHER',1,'{}',encode(digest('{}','sha256'),'hex'),'Synthetic upgrade fixture');
INSERT INTO clients(id,tenant_id,first_name,last_name,phone,created_by,policy_version_id,policy_snapshot,origin_branch_id,servicing_branch_id) SELECT '44444444-4444-4444-8444-444444444163','$OTHER','Other','Baseline','8090000000','55555555-5555-4555-8555-555555555163',p.id,'{}',b.id,b.id FROM tenant_policy_versions p JOIN branches b ON b.tenant_id=p.tenant_id WHERE p.tenant_id='$OTHER' LIMIT 1;
COMMIT;
SQL
 before="$(run -Atc "BEGIN;SELECT set_config('app.tenant_id','$TENANT',true);SELECT md5(to_jsonb(c)::text) FROM clients c WHERE id='33333333-3333-4333-8333-333333333163';COMMIT;" | tail -1)"
 if [[ -n "${BASELINE_COMPATIBILITY_INTERMEDIATE_DIR:-}" ]]; then
  intermediate="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["baselineVersion"])' "$BASELINE_COMPATIBILITY_INTERMEDIATE_DIR/algocredito_baseline.json")"
  [[ "$intermediate" =~ ^[0-9]+$ ]] && ((v < intermediate && intermediate < CURRENT)) || exit 1
  ACTIVE_DATABASE_DIR="$BASELINE_COMPATIBILITY_INTERMEDIATE_DIR"
  migrate || { tail -25 "$WORK/migrate.log"; echo "FAIL: intermediate upgrade $v -> $intermediate"; exit 1; }
  unset ACTIVE_DATABASE_DIR
  [[ "$(run -Atc 'SELECT max(version) FROM schema_migrations')" == "$intermediate" ]]
  [[ "$(run -Atc "SELECT version FROM schema_migrations WHERE name ~ '^baseline_v[0-9]{3,}$'")" == "$v" ]]
  echo "PASS: original baseline $v advanced to $intermediate with its ledger origin intact"
 fi
 migrate || { tail -15 "$WORK/migrate.log"; echo "FAIL: official upgrade $v -> $CURRENT"; exit 1; }
 # K1 deliberately adds company fields to clients. Verify the default and then
 # compare the entire historical row projection, including all other columns.
 projection='to_jsonb(c)'
 if (( v < 201 && CURRENT >= 201 )); then
  person="$(run -Atc "BEGIN;SELECT set_config('app.tenant_id','$TENANT',true);SELECT party_type='PERSON' AND legal_name IS NULL AND trade_name IS NULL FROM clients WHERE id='33333333-3333-4333-8333-333333333163';COMMIT;" | tail -1)"
  [[ "$person" == t ]] || { echo "FAIL: invalid K1 default for client from $v"; exit 1; }
  projection="to_jsonb(c) - ARRAY['party_type','legal_name','trade_name']"
 fi
 after="$(run -Atc "BEGIN;SELECT set_config('app.tenant_id','$TENANT',true);SELECT md5(($projection)::text) FROM clients c WHERE id='33333333-3333-4333-8333-333333333163';COMMIT;" | tail -1)"
 [[ "$before" == "$after" ]] || { echo "FAIL: upgrade changed client $v"; exit 1; }
 [[ "$(run -Atc 'SELECT max(version) FROM schema_migrations')" == "$CURRENT" ]] || exit 1
 RUNTIME="postgresql://compat_runtime@127.0.0.1:$PORT/compat_$v"
 psql "$RUNTIME" -Xq -v ON_ERROR_STOP=1 <<SQL
BEGIN;
SELECT set_config('app.tenant_id','$TENANT',true);
DO \$\$ BEGIN
 IF (SELECT count(*) FROM clients)<>1 OR EXISTS(SELECT 1 FROM clients WHERE tenant_id<>'$TENANT') THEN RAISE EXCEPTION 'RLS isolation failed'; END IF;
 IF EXISTS(SELECT 1 FROM pg_class WHERE relname='clients' AND (relowner=(SELECT oid FROM pg_roles WHERE rolname=current_user) OR NOT relrowsecurity OR NOT relforcerowsecurity)) THEN RAISE EXCEPTION 'Runtime owner/RLS failed'; END IF;
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolbypassrls)) THEN RAISE EXCEPTION 'Runtime excessive privilege'; END IF;
END \$\$;
ROLLBACK;
SQL
 migrate || { tail -10 "$WORK/migrate.log"; exit 1; }
 record "$v" baseline
 echo "PASS: original baseline $v -> $CURRENT; data unchanged, runtime/RLS, idempotent"
 dropdb -h 127.0.0.1 -p "$PORT" "compat_$v"
done

# A published original without a tested route is not the same as a supported upgrade.
BLOCKED_SOURCE="$(python3 - "$DATABASE_DIR/algocredito_baseline_compatibility.json" <<'PY'
import json,sys
p=json.load(open(sys.argv[1])); floor=min(p['validationCandidates']); print(max(int(v) for v in p['baselines'] if int(v)<floor))
PY
)"
create blocked_origin
artifact="$(printf 'algocredito_baseline_v%03d.backup' "$BLOCKED_SOURCE")"
app_baseline_artifact_verified "$DATABASE_DIR" "$artifact"
pg_restore --exit-on-error --no-owner --no-privileges --dbname="$URL" "$DATABASE_DIR/$artifact"
before="$(run -Atc 'SELECT max(version) FROM schema_migrations')"
if migrate; then echo "RED: accepted NOT VERIFIED original $BLOCKED_SOURCE -> $CURRENT"; exit 1; fi
grep -q 'baseline ledger fingerprint' "$WORK/migrate.log" || { tail -12 "$WORK/migrate.log"; exit 1; }
[[ "$(run -Atc 'SELECT max(version) FROM schema_migrations')" == "$before" ]] || exit 1
echo 'PASS: original without canonical ledger identity rejected before writes'
# Isolate the route decision using the already verified original schema hash.
# This changes only the disposable fixture ledger, never the original archive.
source_fingerprint="$(python3 - "$DATABASE_DIR/algocredito_baseline_fingerprints.json" "$BLOCKED_SOURCE" <<'PY'
import json,sys
print(json.load(open(sys.argv[1]))['baselines'][sys.argv[2]]['schemaSha256'])
PY
)"
run -c "ALTER TABLE schema_migrations ADD COLUMN IF NOT EXISTS checksum text; UPDATE schema_migrations SET checksum='$source_fingerprint'" >/dev/null
if migrate; then echo 'FAIL: canonical identity bypassed the unverified route'; exit 1; fi
grep -q 'NOT VERIFIED/BLOCKED' "$WORK/migrate.log" || { tail -12 "$WORK/migrate.log"; exit 1; }
[[ "$(run -Atc 'SELECT max(version) FROM schema_migrations')" == "$before" ]] || exit 1
# Compare a full dump of data/schema around all other negative paths.
createdb -h 127.0.0.1 -p "$PORT" -O compat_migrator negatives
URL="postgresql://compat_migrator@127.0.0.1:$PORT/negatives"
GOOD="$(printf 'algocredito_baseline_v%03d.backup' "${SOURCES[0]}")"
pg_restore --exit-on-error --no-owner --no-privileges --dbname="$URL" "$DATABASE_DIR/$GOOD"
run -c "UPDATE schema_migrations SET checksum=repeat('0',64)" >/dev/null
if migrate; then echo 'FAIL: wrong historical ledger fingerprint accepted'; exit 1; fi
grep -q 'baseline ledger fingerprint' "$WORK/migrate.log" || { tail -12 "$WORK/migrate.log"; exit 1; }
[[ "$(run -Atc 'SELECT max(version) FROM schema_migrations')" == "${SOURCES[0]}" ]] || exit 1
printf 'PASS: unverified route and wrong source fingerprint rejected before SQL\n'

# Snapshot observer is the temporary cluster administrator: FORCE RLS correctly
# prevents the migrator from dumping all tenants. Runtime checks above still
# execute exclusively with the restricted, nonowner runtime role.
snapshot() { pg_dump --no-owner --no-privileges "${ADMIN%/*}/${URL##*/}" | sed '/^\\restrict /d; /^\\unrestrict /d' | sha256sum | cut -d' ' -f1; }
rejected_without_writes() {
 local expected="$1" before after
 before="$(snapshot)"
 if migrate; then echo "FAIL: accepted negative $expected"; exit 1; fi
 grep -q "$expected" "$WORK/migrate.log" || { tail -15 "$WORK/migrate.log"; exit 1; }
 after="$(snapshot)"
 [[ "$before" == "$after" ]] || { echo "FAIL: rejected path changed schema/data ($expected)"; exit 1; }
 echo "PASS: $expected rejected; complete data/schema snapshot unchanged"
}
mkdir "$WORK/copied"
for file in "$DATABASE_DIR"/*.sql "$DATABASE_DIR"/*.json; do cp "$file" "$WORK/copied/"; done
CURRENT_ARTIFACT="$(python3 -c 'import json,sys;print(json.load(open(sys.argv[1]))["artifact"])' "$DATABASE_DIR/algocredito_baseline.json")"
ACTIVE_DATABASE_DIR="$WORK/copied"
rejected_without_writes 'Falta el artefacto'
cp "$DATABASE_DIR/$CURRENT_ARTIFACT" "$WORK/copied/"
printf 'changed byte' >> "$WORK/copied/$CURRENT_ARTIFACT"
rejected_without_writes 'Checksum inválido'
cp "$DATABASE_DIR/$CURRENT_ARTIFACT" "$WORK/copied/"
rm "$WORK/copied/algocredito_baseline_compatibility.json"
rejected_without_writes 'BASELINE COMPATIBILITY: BLOCKED'
cp "$DATABASE_DIR/algocredito_baseline_compatibility.json" "$WORK/copied/"
python3 - "$WORK/copied/algocredito_baseline.json" <<'PY'
import json,sys
p=sys.argv[1];d=json.load(open(p));d['dataSha256']='0'*64;json.dump(d,open(p,'w'))
PY
rejected_without_writes 'target dataSha256'
cp "$DATABASE_DIR/algocredito_baseline.json" "$WORK/copied/"
unset ACTIVE_DATABASE_DIR
run -c "UPDATE schema_migrations SET version=$((CURRENT+1)),name='baseline_v$(printf '%03d' "$((CURRENT+1))")'" >/dev/null
rejected_without_writes 'incompatible source/target'
echo 'PASS: compatibility negatives, verified original routes, RLS/runtime and idempotency'
