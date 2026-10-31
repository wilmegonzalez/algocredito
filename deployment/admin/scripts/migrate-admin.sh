#!/usr/bin/env bash
# Ledger/checksums propios de algocredito_admin. No carga backend/.env.
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
: "${ADMIN_MIGRATION_DATABASE_URL:?Indica la conexión del migrador de algocredito_admin}"
SQL="${ADMIN_SQL_DIR:-$ROOT/database/admin}"
node --input-type=module - "$SQL" <<'JS'
import fs from 'node:fs';import path from 'node:path';import {createHash} from 'node:crypto';
const root=process.argv[2],m=JSON.parse(fs.readFileSync(path.join(root,'manifest.json'),'utf8'));
const names=['001_preflight.sql','001_independent_admin_database.sql','001_verify.sql','002_preflight.sql','002_passkeys.sql','002_verify.sql',
 '003_preflight.sql','003_savings_eligibility_requests.sql','003_verify.sql'];
if(m.schemaVersion!==3||m.ledger!=='admin_schema_migrations'||Object.keys(m.files).length!==names.length)throw Error('ADMIN_MANIFEST_INVALID');
for(const name of names){
 const actual=createHash('sha256').update(fs.readFileSync(path.join(root,name))).digest('hex');
 if(m.files[name]!==actual)throw Error('ADMIN_ARTIFACT_CHECKSUM_MISMATCH: '+name);
}
JS
PSQL=(psql "$ADMIN_MIGRATION_DATABASE_URL" -X -v ON_ERROR_STOP=1 -P pager=off)
MIGRATIONS=(001_independent_admin_database.sql 002_passkeys.sql 003_savings_eligibility_requests.sql)
TARGET=${#MIGRATIONS[@]}
checksum_of() { node -e "process.stdout.write(require('node:crypto').createHash('sha256').update(require('node:fs').readFileSync(process.argv[1])).digest('hex'))" "$1"; }
"${PSQL[@]}" -f "$SQL/001_preflight.sql" >/dev/null
present="$("${PSQL[@]}" -Atqc "SELECT to_regclass('public.admin_schema_migrations') IS NOT NULL")"
current=0
if [[ "$present" == t ]];then
 current="$("${PSQL[@]}" -Atqc 'SELECT coalesce(max(version),0) FROM admin_schema_migrations')"
 count="$("${PSQL[@]}" -Atqc 'SELECT count(*) FROM admin_schema_migrations')"
 [[ "$current" =~ ^[1-9][0-9]*$ && "$current" -le "$TARGET" && "$count" == "$current" ]]||{ echo 'ADMIN_SCHEMA_UNSUPPORTED: no downgrade ni adopción de ledger';exit 1; }
 for ((version=1;version<=current;version++));do
  file="${MIGRATIONS[$((version-1))]}"
  recorded="$("${PSQL[@]}" -Atqc "SELECT checksum FROM admin_schema_migrations WHERE version=$version")"
  [[ "$recorded" == "$(checksum_of "$SQL/$file")" ]]||{ echo 'ADMIN_CHECKSUM_MISMATCH: no se modifica un ledger registrado';exit 1; }
 done
fi
for ((version=current+1;version<=TARGET;version++));do
 file="${MIGRATIONS[$((version-1))]}";prefix="${file:0:3}"
 "${PSQL[@]}" -f "$SQL/${prefix}_preflight.sql" >/dev/null
 "${PSQL[@]}" -f "$SQL/$file" >/dev/null
 "${PSQL[@]}" -f "$SQL/${prefix}_verify.sql" >/dev/null
 checksum="$(checksum_of "$SQL/$file")"
 "${PSQL[@]}" -qc "UPDATE admin_schema_migrations SET checksum='$checksum' WHERE version=$version AND checksum IS NULL"
done
"${PSQL[@]}" -f "$SQL/$(printf '%03d' "$TARGET")_verify.sql" >/dev/null
echo "Admin schema$TARGET/checksums/verify PASS; no migraciones pendientes."
