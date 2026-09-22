#!/usr/bin/env bash
# Contrato real del rol de respaldo en PostgreSQL efímero.
set -Eeuo pipefail

TEST_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd -- "$TEST_DIR/../.." && pwd)"
VERIFY="$ROOT/deployment/scripts/verify-backup-access.sh"

fail() { printf 'FALLO rol backup: %s\n' "$*" >&2; exit 1; }
info() { printf '[backup-role] %s\n' "$*"; }

for tool in initdb pg_ctl createdb psql pg_dump pg_restore; do
  command -v "$tool" >/dev/null || { info "OMITIDA: falta $tool."; exit 0; }
done

WORK="$(mktemp -d "${TMPDIR:-/tmp}/algocredito-backup-role.XXXXXX")"
CLUSTER="$WORK/pg"
SOCKET="$WORK/socket"
PORT="$((57000 + RANDOM % 600))"
DB=backup_contract
MIGRATOR=backup_test_migrator
BACKUP=backup_test_reader
mkdir -p "$SOCKET" "$WORK/root/var/lib/algocredito/tmp"

cleanup() {
  pg_ctl -D "$CLUSTER" stop -m immediate >/dev/null 2>&1 || true
  rm -rf -- "$WORK"
}
trap cleanup EXIT INT TERM

initdb -D "$CLUSTER" --auth=trust --no-locale >/dev/null
pg_ctl -D "$CLUSTER" -o "-F -p $PORT -k $SOCKET -h 127.0.0.1" \
  -l "$WORK/postgres.log" -w start >/dev/null

SUPER_URL="postgresql://$(id -un)@127.0.0.1:$PORT/postgres"
psql "$SUPER_URL" -X -v ON_ERROR_STOP=1 -q <<SQL
CREATE ROLE $MIGRATOR LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
CREATE ROLE $BACKUP LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE BYPASSRLS;
CREATE DATABASE $DB OWNER $MIGRATOR;
SQL
MIGRATION_URL="postgresql://$MIGRATOR@127.0.0.1:$PORT/$DB"
BACKUP_URL="postgresql://$BACKUP@127.0.0.1:$PORT/$DB"
SUPER_DB_URL="postgresql://$(id -un)@127.0.0.1:$PORT/$DB"

psql "$MIGRATION_URL" -X -v ON_ERROR_STOP=1 -q <<'SQL'
CREATE TABLE organizations (id uuid PRIMARY KEY, name text NOT NULL);
INSERT INTO organizations VALUES ('00000000-0000-0000-0000-000000000001', 'Tenant');
ALTER TABLE organizations ENABLE ROW LEVEL SECURITY;
ALTER TABLE organizations FORCE ROW LEVEL SECURITY;
CREATE POLICY organizations_denied ON organizations USING (false);
CREATE SEQUENCE receipt_sequence;
SQL

printf 'DATABASE_URL=%s\nFILE_STORAGE_ROOT=%s\n' "$BACKUP_URL" "$WORK/files" \
  >"$WORK/backup.env"
chmod 0600 "$WORK/backup.env"

run_verify() {
  APP_ROOT_PREFIX="$WORK/root" APP_SLUG=algocredito APP_DISPLAY_NAME=AlgoCredito \
  APP_BACKUP_ENV_FILE="$WORK/backup.env" "$VERIFY" "$@"
}

if run_verify >"$WORK/missing.out" 2>"$WORK/missing.err"; then
  fail "rol sin grants fue aceptado."
fi
grep -Fq 'Falta SELECT sobre tablas: public.organizations' "$WORK/missing.err" \
  || fail "no diagnosticó organizations sin SELECT."

psql "$MIGRATION_URL" -X -v ON_ERROR_STOP=1 -q <<SQL
GRANT USAGE ON SCHEMA public TO $BACKUP;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO $BACKUP;
SQL
if run_verify >"$WORK/sequence.out" 2>"$WORK/sequence.err"; then
  fail "rol sin SELECT sobre secuencias fue aceptado."
fi
grep -Fq 'Falta SELECT sobre secuencias: public.receipt_sequence' "$WORK/sequence.err" \
  || { sed -n '1,8p' "$WORK/sequence.err" >&2; fail "no diagnosticó secuencia sin SELECT."; }

# Mismo contrato aplicado por Ansible, incluido FOR ROLE migrator.
psql "$SUPER_DB_URL" -X -v ON_ERROR_STOP=1 -q <<SQL
GRANT SELECT ON ALL SEQUENCES IN SCHEMA public TO $BACKUP;
ALTER DEFAULT PRIVILEGES FOR ROLE $MIGRATOR IN SCHEMA public
  GRANT SELECT ON TABLES TO $BACKUP;
ALTER DEFAULT PRIVILEGES FOR ROLE $MIGRATOR IN SCHEMA public
  GRANT SELECT ON SEQUENCES TO $BACKUP;
SQL
run_verify >/dev/null || fail "rol correcto no pudo respaldar."

# Simula migración futura: defaults deben cubrir objetos nuevos sin repetir GRANT.
psql "$MIGRATION_URL" -X -v ON_ERROR_STOP=1 -q <<'SQL'
CREATE TABLE migration_created_after_grants (id bigint PRIMARY KEY);
CREATE SEQUENCE migration_created_sequence;
SQL
run_verify >/dev/null || fail "objetos de migración nueva no heredaron SELECT."

[[ "$(psql "$BACKUP_URL" -X -Atqc 'SELECT count(*) FROM organizations')" == "1" ]] \
  || fail "BYPASSRLS no permitió SELECT real sobre organizations."
if psql "$BACKUP_URL" -X -v ON_ERROR_STOP=1 -qc \
  "INSERT INTO migration_created_after_grants VALUES (1)" >/dev/null 2>&1; then
  fail "rol de respaldo obtuvo escritura."
fi

info "LOGIN/BYPASSRLS/solo lectura/default privileges/pg_dump verificados."
