#!/usr/bin/env bash
# Regresión de permisos: operador root, respaldos0600 dentro de directorio0700.
# Solo Debian desechable; nunca bases/usuarios del host ni publicación de puertos.
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
command -v docker >/dev/null || { echo 'NOT RUN: Docker requerido';exit 69; }
docker run --rm -i --mount "type=bind,source=$ROOT,target=/src,readonly" debian:trixie bash -s <<'GUEST'
set -Eeuo pipefail
[[ -f /.dockerenv ]]
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq --no-install-recommends postgresql-17 postgresql-contrib python3 >/dev/null
install -d -m0700 -o postgres -g postgres /tmp/source-restore
runuser -u postgres -- /usr/lib/postgresql/17/bin/initdb -D /tmp/source-restore/data --auth=trust --no-locale -E UTF8 >/dev/null
runuser -u postgres -- /usr/lib/postgresql/17/bin/pg_ctl -D /tmp/source-restore/data -o '-F -p5541 -h 127.0.0.1 -k /tmp/source-restore' -l /tmp/source-restore/log -w start >/dev/null
export PGHOST=/tmp/source-restore PGPORT=5541 PGUSER=postgres
createdb algocredito_admin
createdb principal
psql -d algocredito_admin -Xq -v ON_ERROR_STOP=1 -f /src/database/admin/001_independent_admin_database.sql >/dev/null
pg_restore -d principal --exit-on-error --no-owner --no-privileges /src/database/algocredito_baseline_v179.backup
install -d -m0700 /tmp/root-private-backup
pg_dump -Fc --no-owner --no-privileges -d algocredito_admin -f /tmp/root-private-backup/admin.dump
pg_dump -Fc --no-owner --no-privileges -d principal -f /tmp/root-private-backup/principal.dump
psql -d algocredito_admin -XAtq -v ON_ERROR_STOP=1 <<'SQL' > /tmp/root-private-backup/admin-fingerprint.tsv
SET TIME ZONE 'UTC';
SELECT format('SELECT %L||E''\t''||count(*)||E''\t''||md5(coalesce(string_agg(t::text,E''\n'' ORDER BY t::text COLLATE "C"),'''')) FROM %I t',c.relname,c.relname)
FROM pg_class c WHERE c.relnamespace='public'::regnamespace AND c.relkind IN ('r','p') ORDER BY c.relname
\gexec
SQL
python3 - <<'PY'
import json,hashlib,pathlib
root=pathlib.Path('/tmp/root-private-backup')
def sha(p):return hashlib.sha256(p.read_bytes()).hexdigest()
m={'files':{p.name:sha(p) for p in root.iterdir() if p.name!='principal.dump'},'principalBackup':{'path':str(root/'principal.dump'),'sha256':sha(root/'principal.dump')}}
(root/'manifest.json').write_text(json.dumps(m))
PY
chmod 0600 /tmp/root-private-backup/*
# El usuario del servidor no puede abrir el respaldo; el operador sí.
if runuser -u postgres -- test -r /tmp/root-private-backup/admin.dump;then echo 'FAIL: fixture no es privado';exit 1;fi
bash /src/deployment/admin/scripts/admin-deploy.sh restore-rehearsal --from /tmp/root-private-backup
runuser -u postgres -- /usr/lib/postgresql/17/bin/pg_ctl -D /tmp/source-restore/data -m immediate stop >/dev/null
printf 'PASS: operador root restaura ambos respaldos privados0700/0600; servidor aislado como postgres; cotejo de par e integridad.\n'
GUEST
