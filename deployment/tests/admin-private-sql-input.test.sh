#!/usr/bin/env bash
# Reproduce el temporal0700 de root y el lector sin privilegios en Debian aislado.
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
docker run --rm -i --network none -v "$ROOT:/repo:ro" debian:trixie bash -s <<'SH'
set -Eeuo pipefail
source="$(mktemp -d)"
trap 'rm -rf "$source" /tmp/admin-sql-received' EXIT
chmod 0700 "$source"
mkdir -p "$source/deployment/admin/scripts"
printf 'PRIVATE_SQL_SENTINEL\n' > "$source/deployment/admin/scripts/database-connect-isolation.sql"
if runuser -u nobody -- cat "$source/deployment/admin/scripts/database-connect-isolation.sql" 2>/dev/null; then
  echo 'FAIL: no se reprodujo la denegación del lector original'; exit 1
fi
admin_superuser_psql() {
  runuser -u nobody -- sh -c 'cat > /tmp/admin-sql-received'
}
principal_db=main_test ADMIN_DB_NAME=admin_test app_role=public_test
ADMIN_DB_RUNTIME=admin_runtime_test ADMIN_DB_INTEGRATION=bridge_test
# Ejecuta la invocación real del instalador (incluida la redirección), sin PostgreSQL.
statement="$(sed -n '/^  admin_superuser_psql postgres -q -v main_database=/,/database-connect-isolation.sql/p' /repo/deployment/admin/scripts/admin-deploy.sh)"
[[ -n "$statement" ]]
eval "$statement"
cmp "$source/deployment/admin/scripts/database-connect-isolation.sql" /tmp/admin-sql-received
[[ "$(stat -c %a "$source")" == 700 ]]
echo 'PASS: lector sin privilegios recibe SQL íntegro por stdin; temporal sigue0700.'
SH
