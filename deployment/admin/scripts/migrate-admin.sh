#!/usr/bin/env bash
# Ledger/checksums propios de algocredito_admin. No carga backend/.env.
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
: "${ADMIN_MIGRATION_DATABASE_URL:?Indica la conexión del migrador de algocredito_admin}"
# En el repositorio database/admin; en un paquete Admin, database-admin (ADMIN_SQL_DIR).
SQL="${ADMIN_SQL_DIR:-$ROOT/database/admin}"
node --input-type=module - "$SQL" <<'JS'
import fs from 'node:fs';import path from 'node:path';import {createHash} from 'node:crypto';
const root=process.argv[2],m=JSON.parse(fs.readFileSync(path.join(root,'manifest.json'),'utf8'));
if(m.schemaVersion!==1||m.ledger!=='admin_schema_migrations')throw Error('ADMIN_MANIFEST_INVALID');
for(const name of ['001_preflight.sql','001_independent_admin_database.sql','001_verify.sql']){
 const actual=createHash('sha256').update(fs.readFileSync(path.join(root,name))).digest('hex');
 if(m.files[name]!==actual)throw Error('ADMIN_ARTIFACT_CHECKSUM_MISMATCH: '+name);
}
JS
PSQL=(psql "$ADMIN_MIGRATION_DATABASE_URL" -X -v ON_ERROR_STOP=1 -P pager=off)
"${PSQL[@]}" -f "$SQL/001_preflight.sql" >/dev/null
present="$("${PSQL[@]}" -Atqc "SELECT to_regclass('public.admin_schema_migrations') IS NOT NULL")"
if command -v sha256sum >/dev/null; then checksum="$(sha256sum "$SQL/001_independent_admin_database.sql" | cut -d' ' -f1)"
else checksum="$(shasum -a 256 "$SQL/001_independent_admin_database.sql" | cut -d' ' -f1)"; fi
if [[ "$present" == t ]];then
 current="$("${PSQL[@]}" -Atqc 'SELECT coalesce(max(version),0) FROM admin_schema_migrations')"
 [[ "$current" == 1 ]]||{ echo 'ADMIN_SCHEMA_UNSUPPORTED: no downgrade ni adopción de ledger';exit 1; }
 recorded="$("${PSQL[@]}" -Atqc 'SELECT checksum FROM admin_schema_migrations WHERE version=1')"
 [[ "$recorded" == "$checksum" ]]||{ echo 'ADMIN_CHECKSUM_MISMATCH: no se modifica un ledger registrado';exit 1; }
else
 "${PSQL[@]}" -f "$SQL/001_independent_admin_database.sql" >/dev/null
 "${PSQL[@]}" -f "$SQL/001_verify.sql" >/dev/null
 "${PSQL[@]}" -qc "UPDATE admin_schema_migrations SET checksum='$checksum' WHERE version=1 AND checksum IS NULL"
fi
"${PSQL[@]}" -f "$SQL/001_verify.sql" >/dev/null
echo 'Admin schema1/checksum/verify PASS; no migraciones pendientes.'
