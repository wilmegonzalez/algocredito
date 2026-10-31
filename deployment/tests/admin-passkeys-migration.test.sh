#!/usr/bin/env bash
# Upgrade poblado Admin1→2 y negativos en un clúster propio; nunca carga .env.
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
WORK="$(mktemp -d /tmp/ac-admin-passkeys.XXXXXX)"; chmod 700 "$WORK"
PORT="$((60100+RANDOM%500))"
trap 'pg_ctl -D "$WORK/pg" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT
export PGGSSENCMODE=disable PGCONNECT_TIMEOUT=5
initdb -D "$WORK/pg" --auth=trust --no-locale -E UTF8 >/dev/null
pg_ctl -D "$WORK/pg" -o "-F -p $PORT -h 127.0.0.1 -k $WORK" -l "$WORK/pg.log" -w start >/dev/null
createdb -h 127.0.0.1 -p "$PORT" algocredito_admin_upgrade
export ADMIN_MIGRATION_DATABASE_URL="postgresql://$(id -un)@127.0.0.1:$PORT/algocredito_admin_upgrade"
PSQL=(psql "$ADMIN_MIGRATION_DATABASE_URL" -Xq -v ON_ERROR_STOP=1)
for file in 001_preflight.sql 001_independent_admin_database.sql 001_verify.sql; do "${PSQL[@]}" -f "$ROOT/database/admin/$file" >/dev/null; done
checksum="$(shasum -a 256 "$ROOT/database/admin/001_independent_admin_database.sql" | cut -d' ' -f1)"
"${PSQL[@]}" -c "UPDATE admin_schema_migrations SET checksum='$checksum' WHERE version=1"
"${PSQL[@]}" <<'SQL'
INSERT INTO platform_admin_users(email,display_name,status,password_hash,mfa_secret_ciphertext,mfa_secret_iv,mfa_secret_auth_tag,mfa_key_version,mfa_enabled_at,created_via)
 VALUES('upgrade@example.test','Upgrade sintético','ACTIVE','$2a$12$synthetic-fixture-not-a-real-password','\x01','\x02','\x03',1,now(),'LOCAL_CLI');
INSERT INTO platform_admin_sessions(admin_user_id,token_hash,csrf_token_hash,stage,auth_version,idle_expires_at,absolute_expires_at,mfa_verified_at,reauthenticated_at)
 SELECT id,repeat('a',64),repeat('b',64),'ACTIVE',auth_version,now()+interval '20 minutes',now()+interval '8 hours',now(),now() FROM platform_admin_users;
SQL
snapshot() { "${PSQL[@]}" -Atqc "SELECT to_jsonb(t)::text FROM platform_admin_users t UNION ALL SELECT (to_jsonb(t)-'strong_auth_method')::text FROM platform_admin_sessions t UNION ALL SELECT to_jsonb(t)::text FROM admin_schema_migrations t WHERE version=1"; }
snapshot > "$WORK/before"
bash "$ROOT/deployment/admin/scripts/migrate-admin.sh"
snapshot > "$WORK/after";diff -u "$WORK/before" "$WORK/after"
[[ "$("${PSQL[@]}" -Atqc "SELECT strong_auth_method FROM platform_admin_sessions")" == PASSWORD_TOTP ]]
bash "$ROOT/deployment/admin/scripts/migrate-admin.sh"
recorded="$("${PSQL[@]}" -Atqc 'SELECT checksum FROM admin_schema_migrations WHERE version=2')"
"${PSQL[@]}" -c "UPDATE admin_schema_migrations SET checksum=repeat('0',64) WHERE version=2"
if bash "$ROOT/deployment/admin/scripts/migrate-admin.sh" > "$WORK/negative" 2>&1;then echo 'FAIL: checksum2 alterado aceptado';exit 1;fi
rg -q ADMIN_CHECKSUM_MISMATCH "$WORK/negative"
"${PSQL[@]}" -c "UPDATE admin_schema_migrations SET checksum='$recorded' WHERE version=2"
cp -R "$ROOT/database/admin" "$WORK/altered"
echo '-- manipulado' >> "$WORK/altered/002_passkeys.sql"
if ADMIN_SQL_DIR="$WORK/altered" bash "$ROOT/deployment/admin/scripts/migrate-admin.sh" > "$WORK/negative" 2>&1;then echo 'FAIL: DDL alterado aceptado';exit 1;fi
rg -q ADMIN_ARTIFACT_CHECKSUM_MISMATCH "$WORK/negative"
# 003 (elegibilidad de ahorro) amplía solo los tipos de solicitud; el ledger continúa sin huecos.
[[ "$("${PSQL[@]}" -Atqc "SELECT string_agg(version::text,',' ORDER BY version) FROM admin_schema_migrations")" == 1,2,3 ]]
[[ "$("${PSQL[@]}" -Atqc "SELECT pg_get_constraintdef(oid) LIKE '%SAVINGS_ELIGIBILITY_REVOKE%' FROM pg_constraint WHERE conname='platform_admin_requests_request_type_check'")" == t ]]
"${PSQL[@]}" -c "INSERT INTO admin_schema_migrations(version,name,checksum) VALUES(4,'Futuro',repeat('f',64))"
if bash "$ROOT/deployment/admin/scripts/migrate-admin.sh" > "$WORK/negative" 2>&1;then echo 'FAIL: downgrade aceptado';exit 1;fi
rg -q ADMIN_SCHEMA_UNSUPPORTED "$WORK/negative"
echo 'PASS Admin1 poblado→2→3: identidad/sesiones/ledger1 íntegros, provenance, repetición, checksum2/artefacto alterados y downgrade rechazados.'
