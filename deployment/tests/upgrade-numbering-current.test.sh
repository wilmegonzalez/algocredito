#!/usr/bin/env bash
# Historical ledger -> current, official migrator, disposable loopback DB.
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
SOURCE_VERSION="${NUMBERING_HISTORY_SOURCE:-153}"
[[ "$SOURCE_VERSION" =~ ^[0-9]+$ ]] && ((SOURCE_VERSION>=153 && SOURCE_VERSION<=172)) || exit 64
WORK="$(mktemp -d /tmp/ac-numbering-history.XXXXXX)"; PORT="$((58000+RANDOM%700))"
cleanup(){ pg_ctl -D "$WORK/pg" stop -m immediate >/dev/null 2>&1||true; rm -rf "$WORK"; }
trap cleanup EXIT INT TERM
for tool in initdb pg_ctl createdb psql python3 sha256sum;do command -v "$tool" >/dev/null;done
mkdir "$WORK/bin" "$WORK/log" "$WORK/source" "$WORK/target"
export PGGSSENCMODE=disable PGCONNECT_TIMEOUT=5 PGOPTIONS='-c client_min_messages=warning'
initdb -D "$WORK/pg" -U postgres --auth=trust --no-locale -E UTF8 >/dev/null
pg_ctl -D "$WORK/pg" -o "-F -p $PORT -h 127.0.0.1 -k $WORK" -l "$WORK/pg.log" -w start >/dev/null
ADMIN="postgresql://postgres@127.0.0.1:$PORT/postgres"
psql "$ADMIN" -Xq -v ON_ERROR_STOP=1 -c 'CREATE ROLE numbering_migrator LOGIN NOSUPERUSER NOBYPASSRLS; CREATE ROLE numbering_runtime LOGIN NOSUPERUSER NOBYPASSRLS'
createdb -h 127.0.0.1 -p "$PORT" -U postgres -O numbering_migrator numbering_test
URL="postgresql://numbering_migrator@127.0.0.1:$PORT/numbering_test"
run(){ psql "$URL" -Xq -v ON_ERROR_STOP=1 "$@"; }
python3 - "$ROOT" "$WORK" "$SOURCE_VERSION" <<'PY'
import sys,json,re,hashlib,importlib.util
from pathlib import Path
root,work=map(Path,sys.argv[1:3]);source=int(sys.argv[3]);db=root/'database'
spec=importlib.util.spec_from_file_location('compat',root/'deployment/scripts/lib/baseline-compatibility.py');m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
for name in ['source','target']:
 folder=work/name
 for f in db.iterdir():
  if not f.is_file():continue
  match=re.match(r'algocredito_(?:upgrade|preflight|verify)_(\d+)',f.name)
  if name=='source' and match and int(match[1])>source:continue
  if f.name in ['algocredito_baseline.json','algocredito_baseline_compatibility.json']:continue
  (folder/f.name).symlink_to(f)
 manifest=json.loads((db/'algocredito_baseline.json').read_text())
 if name=='source':
  artifact=f'algocredito_baseline_v{source}.backup';fingerprint=json.loads((db/'algocredito_baseline_fingerprints.json').read_text())['baselines'][str(source)]
  manifest={'formatVersion':1,'baselineVersion':source,'artifact':artifact,'sha256':hashlib.sha256((db/artifact).read_bytes()).hexdigest(),**fingerprint}
 policy=json.loads((db/'algocredito_baseline_compatibility.json').read_text())
 policy['target']={k:manifest[k] for k in ['baselineVersion','schemaSha256','dataSha256']}
 policy['migrationInventorySha256']=m.migration_inventory_digest(folder)
 # Synthetic bootstrap only, never authorization for an operator database.
 policy['historyRoutes']={'1':'PASS',str(source):'PASS',str(manifest['baselineVersion']):'PASS'}
 (folder/'algocredito_baseline.json').write_text(json.dumps(manifest))
 (folder/'algocredito_baseline_compatibility.json').write_text(json.dumps(policy))
PY
cat > "$WORK/bin/systemctl" <<'SH'
#!/usr/bin/env bash
[[ "$1" != show ]] || { echo loaded;exit 0; }
[[ "$1" != is-active ]] || exit 3
exit 1
SH
chmod +x "$WORK/bin/systemctl"
printf 'MIGRATION_DATABASE_URL=%s\n' "$URL" > "$WORK/migration.env"
printf 'DATABASE_URL=postgresql://numbering_runtime@127.0.0.1:%s/numbering_test\nAPP_DB_ROLE=numbering_runtime\n' "$PORT" > "$WORK/app.env"
migrate(){
 env -u DATABASE_URL -u MIGRATION_DATABASE_URL PATH="$WORK/bin:$PATH" APP_MIGRATE_SELFTEST=1 APP_INSTANCE_ANCHOR="$WORK/none" \
 MIGRATION_ENV="$WORK/migration.env" APP_ENV="$WORK/app.env" MIGRATION_LOG_DIR="$WORK/log" \
 bash "$ROOT/deployment/scripts/migrate.sh" --maintenance-window "$WORK/$1" > "$WORK/migrate.log" 2>&1 || { tail -20 "$WORK/migrate.log";return 1; }
}
awk '/^COPY .* FROM stdin;$/{skip=1;next} skip && /^\\\.$/{skip=0;next} !skip && !/^\\/' "$ROOT/database/algocredito_full.sql" > "$WORK/v1.sql"
run -f "$WORK/v1.sql" >/dev/null
migrate source
[[ "$(run -Atc 'SELECT max(version) FROM schema_migrations')" == "$SOURCE_VERSION" ]]
[[ "$(run -Atc 'SELECT count(*) FROM schema_migrations')" == "$SOURCE_VERSION" ]]
TENANT=11111111-1111-4111-8111-111111111156
run <<SQL
BEGIN;
SELECT set_config('app.tenant_id','$TENANT',true);
INSERT INTO organizations(id,name,slug) VALUES('$TENANT','Synthetic history153','history153');
-- Organization provisioning already creates the principal branch.
COMMIT;
SQL
before="$(run -Atc "BEGIN;SELECT set_config('app.tenant_id','$TENANT',true);SELECT md5((to_jsonb(o)-'onboarding_state')::text) FROM organizations o WHERE id='$TENANT';COMMIT;"|tail -1)"
migrate target
latest="$(python3 -c 'import json,sys;print(json.load(open(sys.argv[1]))["baselineVersion"])' "$ROOT/database/algocredito_baseline.json")"
[[ "$(run -Atc 'SELECT max(version) FROM schema_migrations')" == "$latest" ]]
after="$(run -Atc "BEGIN;SELECT set_config('app.tenant_id','$TENANT',true);SELECT md5((to_jsonb(o)-'onboarding_state')::text) FROM organizations o WHERE id='$TENANT';COMMIT;"|tail -1)"
[[ "$before" == "$after" ]]
run <<SQL
BEGIN;
SELECT set_config('app.tenant_id','$TENANT',true);
INSERT INTO users(id,name,email,username,password_hash) VALUES('$TENANT','Synthetic owner','history153@example.test','history153','test-only');
INSERT INTO commercial_numbering_formats(tenant_id,module,template,reset,revision,updated_by,sequence_start,sequence_period,sequence_generation)
 VALUES('$TENANT','RECEIPTS','R-{SEQ:6}','NONE',1,'$TENANT',50,'ALL','$TENANT');
COMMIT;
SQL
# La repetición del SQL histórico se hace en una copia: desde174 los upgrades se protegen
# por versión y repetir SQL161/164 sin protección devuelve funciones que 174/176
# redefinen a su forma anterior, sin forma de restaurarlas repitiendo 174/176. Así la
# copia comprueba la repetición hasta173 (verify173) y la base principal conserva el
# esquema que el migrador verifica al final (verify del destino).
psql "$ADMIN" -Xq -v ON_ERROR_STOP=1 -c 'CREATE DATABASE numbering_replay TEMPLATE numbering_test OWNER numbering_migrator'
psql "$ADMIN" -Xq -v ON_ERROR_STOP=1 -c 'GRANT CONNECT ON DATABASE numbering_replay TO numbering_runtime'
MAIN_URL="$URL";URL="postgresql://numbering_migrator@127.0.0.1:$PORT/numbering_replay"
run -f "$ROOT/database/algocredito_upgrade_156_commercial_sequence_start.sql" >/dev/null
run -f "$ROOT/database/algocredito_verify_156_commercial_sequence_start.sql" >/dev/null
run -f "$ROOT/database/algocredito_upgrade_157_contract_numbering.sql" >/dev/null
run -f "$ROOT/database/algocredito_verify_157_contract_numbering.sql" >/dev/null
run -f "$ROOT/database/algocredito_upgrade_158_cashier_identity_global_cash_sequences.sql" >/dev/null
run -f "$ROOT/database/algocredito_verify_158_cashier_identity_global_cash_sequences.sql" >/dev/null
run -f "$ROOT/database/algocredito_upgrade_159_cash_operation_identifier_guards.sql" >/dev/null
run -f "$ROOT/database/algocredito_verify_159_cash_operation_identifier_guards.sql" >/dev/null
run -f "$ROOT/database/algocredito_upgrade_160_customer_accounts_foundation.sql" >/dev/null
run -f "$ROOT/database/algocredito_verify_160_customer_accounts_foundation.sql" >/dev/null
run -f "$ROOT/database/algocredito_upgrade_161_customer_accounts_security.sql" >/dev/null
run -f "$ROOT/database/algocredito_verify_161_customer_accounts_security.sql" >/dev/null
run -f "$ROOT/database/algocredito_upgrade_162_customer_accounts_ledger.sql" >/dev/null
# verify162/163 describen su versión (D-007): 163 habilita CASH_DEPOSIT y 164
# CASH_WITHDRAWAL, así que tras repetir SQL162/163 se comprueba con verify164.
run -f "$ROOT/database/algocredito_upgrade_163_customer_accounts_deposits.sql" >/dev/null
run -f "$ROOT/database/algocredito_upgrade_164_customer_accounts_withdrawals.sql" >/dev/null
run -f "$ROOT/database/algocredito_upgrade_165_customer_accounts_integrity.sql" >/dev/null
run -f "$ROOT/database/algocredito_upgrade_166_customer_accounts_provenance_completion.sql" >/dev/null
run -f "$ROOT/database/algocredito_upgrade_167_customer_accounts_restore_contract.sql" >/dev/null
run -f "$ROOT/database/algocredito_upgrade_168_customer_accounts_statements.sql" >/dev/null
# verify167/168 describen su versión (D-007): 169 habilita las transferencias,
# 170 los pagos de préstamos desde cuentas, 171 sus débitos automáticos, 172 sus
# alertas y 173 los intereses de ahorro, así que tras repetir SQL hasta 168 se repiten
# 169–173 y se comprueba con verify173.
run -f "$ROOT/database/algocredito_upgrade_169_customer_accounts_transfers.sql" >/dev/null
run -f "$ROOT/database/algocredito_upgrade_170_customer_accounts_loan_payments.sql" >/dev/null
run -f "$ROOT/database/algocredito_upgrade_171_customer_accounts_autodebit.sql" >/dev/null
run -f "$ROOT/database/algocredito_upgrade_172_customer_accounts_autodebit_alerts.sql" >/dev/null
run -f "$ROOT/database/algocredito_upgrade_173_customer_accounts_savings_interest.sql" >/dev/null
# 188 habilita FEE_DEBIT y redefine el contrato 173 para admitirlo; repetir SQL173 lo
# devuelve a su forma anterior, así que en una base 188 se repite también SQL188 (que es
# repetible) antes de verify173, y se comprueba con verify188.
# 189 vuelve a redefinir las guardas protegidas y el contrato 173 sobre su texto de 188; repetir SQL188 las
# devuelve a la forma de 188 (cuyo contrato no conoce los tipos bancarios), así que en una base 189 se repite también
# SQL189 antes de comprobar con verify188 y verify189.
if [[ "$(psql "$URL" -XAtq -c "SELECT count(*) FROM schema_migrations WHERE version=188")" == 1 ]]; then
  run -f "$ROOT/database/algocredito_upgrade_188_customer_account_fees.sql" >/dev/null
  if [[ "$(psql "$URL" -XAtq -c "SELECT count(*) FROM schema_migrations WHERE version=189")" == 1 ]]; then
    run -f "$ROOT/database/algocredito_upgrade_189_customer_account_bank_deposits.sql" >/dev/null
    run -f "$ROOT/database/algocredito_verify_189_customer_account_bank_deposits.sql" >/dev/null
  fi
  run -f "$ROOT/database/algocredito_verify_188_customer_account_fees.sql" >/dev/null
fi
run -f "$ROOT/database/algocredito_verify_173_customer_accounts_savings_interest.sql" >/dev/null
psql "postgresql://numbering_runtime@127.0.0.1:$PORT/numbering_replay" -Xq -v ON_ERROR_STOP=1 <<SQL
BEGIN;
SELECT set_config('app.tenant_id','$TENANT',true);
DO \$\$ BEGIN
 IF (SELECT count(*) FROM branches)<>1 OR (SELECT count(*) FROM organizations)<>1 OR
    (SELECT count(*) FROM commercial_numbering_formats WHERE sequence_start=50)<>1 OR
    EXISTS(SELECT 1 FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolbypassrls)) OR
    EXISTS(SELECT 1 FROM pg_class WHERE relname='commercial_numbering_formats' AND relowner=(SELECT oid FROM pg_roles WHERE rolname=current_user)) THEN
  RAISE EXCEPTION 'Runtime data/privileges changed'; END IF;
END \$\$;
SELECT set_config('app.tenant_id','22222222-2222-4222-8222-222222222156',true);
-- Organizations is the global registry; tenant-owned branches and formats use RLS.
DO \$\$ BEGIN IF EXISTS(SELECT 1 FROM commercial_numbering_formats) OR EXISTS(SELECT 1 FROM branches) THEN RAISE EXCEPTION 'Tenant isolation failed';END IF;END \$\$;
ROLLBACK;
SQL
URL="$MAIN_URL"
migrate target
echo "PASS: historical ledger$SOURCE_VERSION -> $latest, data preserved, nonowner runtime/RLS, SQL156/157/158/159/160/161/162/163/164 repeat and no-change upgrade."
