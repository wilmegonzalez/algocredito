#!/usr/bin/env bash
set -Eeuo pipefail
root="$PWD"
source "$root/deployment/scripts/lib/migration-policy.sh"
app_baseline_artifact_verified "$root/database" algocredito_baseline_v234.backup
export PGGSSENCMODE=disable PGCONNECT_TIMEOUT=5
if [[ "${PERMISSION_AUDIT_USE_DOCKER:-0}" == 1 ]]; then
  container="$(docker run --rm -d -p 127.0.0.1::5432 -e POSTGRES_HOST_AUTH_METHOD=trust \
    -e POSTGRES_DB=permissions_test postgres:17-bookworm)"
  trap 'docker stop "$container" >/dev/null 2>&1 || true' EXIT
  port="$(docker port "$container" 5432/tcp | awk -F: '{print $NF}')"
  url="postgresql://postgres@127.0.0.1:$port/permissions_test"
  for attempt in {1..25}; do
    if psql "$url" -XAtqc 'SELECT 1' >/dev/null 2>&1; then break; fi
    sleep 1
  done
else
  work="$(mktemp -d /tmp/ac-permissions.XXXXXX)"
  port="$((58000 + RANDOM % 800))"
  trap 'pg_ctl -D "$work/db" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$work"' EXIT
  initdb -D "$work/db" --auth=trust --no-locale -E UTF8 >/dev/null
  pg_ctl -D "$work/db" -o "-F -p $port -h 127.0.0.1 -k $work" -l "$work/log" -w start >/dev/null
  createdb -h 127.0.0.1 -p "$port" permissions_test
  url="postgresql://$(id -un)@127.0.0.1:$port/permissions_test"
fi
pg_restore --exit-on-error --no-owner --no-privileges --dbname="$url" "$root/database/algocredito_baseline_v234.backup"
# A legacy record whose projection still granted permission, plus a stale
# ownership link left by an earlier transfer. All identities are synthetic.
psql "$url" -Xq -v ON_ERROR_STOP=1 <<'SQL'
INSERT INTO organizations(id,name,slug)
VALUES ('10000000-0000-4000-8000-000000000001','Prueba migración','rbac-migration');
SET app.tenant_id='10000000-0000-4000-8000-000000000001';
INSERT INTO users(id,name,username,email,password_hash) VALUES
  ('10000000-0000-4000-8000-000000000002','Titular','rbac-owner','owner@example.test','synthetic'),
  ('10000000-0000-4000-8000-000000000003','Operador','rbac-staff','operator@example.test','synthetic');
INSERT INTO roles(id,tenant_id,code,name,permissions,is_system,is_owner) VALUES
  ('10000000-0000-4000-8000-000000000004',current_setting('app.tenant_id')::uuid,'OWNER','Propietario',ARRAY['*'],true,true),
  ('10000000-0000-4000-8000-000000000005',current_setting('app.tenant_id')::uuid,'LEGACY','Legado',ARRAY['clients.view'],false,false);
INSERT INTO memberships(id,tenant_id,user_id,role,role_id) VALUES
  ('10000000-0000-4000-8000-000000000006',current_setting('app.tenant_id')::uuid,'10000000-0000-4000-8000-000000000002','OWNER','10000000-0000-4000-8000-000000000004'),
  ('10000000-0000-4000-8000-000000000007',current_setting('app.tenant_id')::uuid,'10000000-0000-4000-8000-000000000003','CUSTOM','10000000-0000-4000-8000-000000000005');
DELETE FROM membership_roles WHERE membership_id='10000000-0000-4000-8000-000000000007';
INSERT INTO membership_roles(tenant_id,membership_id,user_id,role_id,is_primary)
VALUES(current_setting('app.tenant_id')::uuid,'10000000-0000-4000-8000-000000000007','10000000-0000-4000-8000-000000000003','10000000-0000-4000-8000-000000000004',false);
SQL
synthetic_grants() {
  psql "$url" -XAtq -v ON_ERROR_STOP=1 -c "SET app.tenant_id='10000000-0000-4000-8000-000000000001';
    SELECT membership_effective_permissions_058('10000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000007');"
}
before="$(synthetic_grants)"
[[ "$before" == '{*,clients.view}' || "$before" == '{clients.view,*}' ]]
for migration in preflight upgrade upgrade verify; do
  psql "$url" -Xq -v ON_ERROR_STOP=1 -f "$root/database/algocredito_${migration}_235_canonical_role_memberships.sql"
done
[[ "$(synthetic_grants)" == "{*,clients.view}" ]]
echo 'PASS 235 conserva la unión ante una asignación histórica incompleta'

for migration in preflight upgrade upgrade verify; do
  psql "$url" -Xq -v ON_ERROR_STOP=1 -f "$root/database/algocredito_${migration}_236_ownership_membership_revocation.sql"
done
[[ "$(synthetic_grants)" == "{clients.view}" ]]
[[ "$(psql "$url" -XAtq -c "SELECT count(*) FROM audit_logs WHERE action='OWNERSHIP_LINK_RECONCILED'")" == 1 ]]
echo 'PASS 236 retira el comodín obsoleto y registra una única auditoría tras reaplicar'

for migration in preflight upgrade upgrade verify; do
  psql "$url" -Xq -v ON_ERROR_STOP=1 -f "$root/database/algocredito_${migration}_237_membership_authorization.sql"
done

psql "$url" -Xq -v ON_ERROR_STOP=1 -c 'CREATE ROLE permission_runtime LOGIN NOSUPERUSER NOBYPASSRLS'
psql "$url" -Xq -v ON_ERROR_STOP=1 -v app_role=permission_runtime -f "$root/deployment/scripts/lib/runtime-privileges.sql" >/dev/null
cd "$root/backend"
RUN_PERMISSION_AUDIT_TEST=1 RUN_POSTGRES_TESTS=1 APP_TEST_USE_TCP=1 DOTENV_CONFIG_PATH=/dev/null JWT_SECRET=synthetic-local-permission-test-key-2026 \
SECURITY_SWEEP_OWNER_URL="$url" REPORT_SCHEDULE_SEED_DATABASE_URL="$url" DATABASE_URL="postgresql://permission_runtime@127.0.0.1:$port/permissions_test" \
node --import tsx --test --test-concurrency=1 --test-force-exit test/postgres-permission-audit.test.ts test/postgres-role-assignment-batch.test.ts test/postgres-membership-roles.test.ts "$@"
