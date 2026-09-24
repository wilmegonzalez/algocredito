#!/usr/bin/env bash
#
# restore.sh con pg_stat_statements en el volcado y en el destino.
#
# pg_stat_statements la crea el superusuario después de migrar, así que cada
# respaldo de una instalación la incluye. Restaurar con el rol de migraciones
# fallaba en tres sitios:
#   - pg_restore: «permission denied to create extension» (destino sin ella) o
#     «must be owner of extension» con --clean (destino con ella);
#   - privilegios: `GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public` alcanzaba
#     pg_stat_statements_reset, sin EXECUTE para PUBLIC: «permission denied».
#
# Se ejecuta el restore.sh real contra un PostgreSQL propio con la librería
# precargada, partiendo de una base con el baseline vigente preparada por el migrate.sh real:
#   a. restauración normal sobre un destino con la extensión (el estado de una
#      instalación): termina, conserva la extensión del destino y deja
#      EXACTAMENTE el mismo ACL de runtime sobre los objetos propios que
#      migrate.sh, incluidas las restricciones contables de la 124, sin
#      esperar al siguiente despliegue;
#   b. repetida: mismo resultado, misma extensión;
#   c. destino sin la extensión: termina sin crearla;
#   d. ningún privilegio del runtime sobre objetos de extensiones;
#   e. --test con una conexión explícita sin superusuario: termina, sella el
#      estado y borra la base temporal.
set -Eeuo pipefail

TEST_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd -- "$TEST_DIR/../.." && pwd)"
RESTORE="$REPO_ROOT/deployment/scripts/restore.sh"
MIGRATE="$REPO_ROOT/deployment/scripts/migrate.sh"
DATABASE_DIR="$REPO_ROOT/database"

fail() { printf 'FALLO restore con extensiones: %s\n' "$*" >&2; exit 1; }
info() { printf '[restore-ext] %s\n' "$*"; }

for tool in initdb pg_ctl psql pg_dump pg_restore sha256sum python3 node; do
  command -v "$tool" >/dev/null || {
    info "OMITIDA: falta $tool en esta máquina."
    exit 0
  }
done
ARTIFACT="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["artifact"])' \
  "$DATABASE_DIR/algocredito_baseline.json")"
[[ -s "$DATABASE_DIR/$ARTIFACT" ]] \
  || fail "falta $ARTIFACT en database/ (artefacto fuera de Git; cópialo antes de probar)."

WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/algocredito-restore-ext.XXXXXX")"
CLUSTER="$WORK_DIR/pg"
PORT="$((58000 + RANDOM % 900))"
cleanup() {
  pg_ctl -D "$CLUSTER" stop -m immediate >/dev/null 2>&1 || true
  rm -rf "$WORK_DIR"
}
trap cleanup EXIT INT TERM

initdb -D "$CLUSTER" -U postgres --auth=trust --no-locale -E UTF8 >/dev/null 2>&1 \
  || fail "no se pudo inicializar el clúster."
printf "shared_preload_libraries = 'pg_stat_statements'\n" >> "$CLUSTER/postgresql.conf"
pg_ctl -D "$CLUSTER" -w -l "$WORK_DIR/pg.log" \
  -o "-F -p $PORT -c listen_addresses=127.0.0.1 -c unix_socket_directories=''" \
  start >/dev/null || fail "PostgreSQL no arrancó."

admin() {  # DB=base admin -c SQL
  PGOPTIONS='-c client_min_messages=warning' \
    psql -h 127.0.0.1 -p "$PORT" -U postgres -d "${DB:-postgres}" -X -v ON_ERROR_STOP=1 -Atq "$@"
}
admin -c "CREATE ROLE algocredito_migrator LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS" \
      -c "CREATE ROLE algocredito LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS" \
      -c "CREATE ROLE algocredito_backup LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE BYPASSRLS" \
      -c "CREATE ROLE restaurador LOGIN NOSUPERUSER CREATEDB NOCREATEROLE" \
      -c "CREATE DATABASE origen OWNER algocredito_migrator ENCODING 'UTF8'"

ETC="$WORK_DIR/etc"
mkdir -p "$ETC"
env_for() {  # env_for BASE -> archivo de entorno de migraciones para esa base
  printf 'MIGRATION_DATABASE_URL=postgresql://algocredito_migrator@127.0.0.1:%s/%s\nDATABASE_URL=postgresql://algocredito@127.0.0.1:%s/%s\nAPP_DB_ROLE=algocredito\n' \
    "$PORT" "$1" "$PORT" "$1" > "$ETC/$1.env"
  printf '%s' "$ETC/$1.env"
}

# Origen: baseline vigente con los privilegios que deja migrate.sh, y después la extensión
# como la crea el rol de la aplicación de Ansible.
ORIGEN_ENV="$(env_for origen)"
env -u DATABASE_URL -u MIGRATION_DATABASE_URL \
  APP_MIGRATE_SELFTEST=1 APP_SLUG=algocredito APP_INSTANCE_ANCHOR="$WORK_DIR/no-anchor" \
  MIGRATION_ENV="$ORIGEN_ENV" APP_ENV="$ORIGEN_ENV" MIGRATION_LOG_DIR="$WORK_DIR/migrate-log" \
  bash "$MIGRATE" "$DATABASE_DIR" > "$WORK_DIR/migrate.out" 2>&1 \
  || { cat "$WORK_DIR/migrate.out" >&2; fail "migrate.sh no preparó la base de origen."; }
DB=origen admin -c 'CREATE EXTENSION pg_stat_statements'

# El respaldo como lo hace backup.sh.
DUMP="$WORK_DIR/respaldo.dump"
pg_dump --format=custom --no-owner --no-privileges -h 127.0.0.1 -p "$PORT" -U postgres \
  -d origen -f "$DUMP" || fail "pg_dump falló."
grep -q 'EXTENSION - pg_stat_statements' <<< "$(pg_restore --list "$DUMP")" \
  || fail "el volcado no incluye pg_stat_statements; la prueba no reproduce el caso."

# ACL efectivo sobre objetos propios (no de extensiones): lo concedido al
# runtime y lo concedido a PUBLIC, que el runtime hereda. Sin ACL explícito se
# usa el de PostgreSQL por defecto (EXECUTE a PUBLIC en funciones).
acl_propios() {
  DB="$1" admin -c "
    SELECT c.relkind::text || '|' || c.relname || '|' ||
           coalesce((SELECT string_agg(CASE x.grantee WHEN 0 THEN 'PUBLIC:' ELSE '' END || privilege_type,
                                       ',' ORDER BY x.grantee, privilege_type)
                       FROM aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) x
                      WHERE x.grantee IN (0, 'algocredito'::regrole)), '')
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public' AND c.relkind IN ('r','p','v','m','f','S')
       AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_class'::regclass
                         AND d.objid = c.oid AND d.deptype = 'e')
    UNION ALL
    SELECT 'fn|' || p.oid::regprocedure::text || '|' ||
           coalesce((SELECT string_agg(CASE x.grantee WHEN 0 THEN 'PUBLIC:' ELSE '' END || privilege_type,
                                       ',' ORDER BY x.grantee, privilege_type)
                       FROM aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) x
                      WHERE x.grantee IN (0, 'algocredito'::regrole)), '')
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public'
       AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_proc'::regclass
                         AND d.objid = p.oid AND d.deptype = 'e')
     ORDER BY 1"
}
acl_extensiones() {
  DB="$1" admin -c "
    SELECT count(*) FROM (
      SELECT c.relacl AS acl FROM pg_class c
        JOIN pg_depend d ON d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype = 'e'
      UNION ALL
      SELECT p.proacl FROM pg_proc p
        JOIN pg_depend d ON d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e'
    ) o, aclexplode(o.acl) x
     WHERE x.grantee = 'algocredito'::regrole"
}
extension_de() {
  DB="$1" admin -c "SELECT coalesce((SELECT oid::text || '|' || extversion FROM pg_extension
                                      WHERE extname = 'pg_stat_statements'), '')"
}
# Referencia: el ACL que deja migrate.sh en origen.
REFERENCIA="$WORK_DIR/acl-migrate.txt"
acl_propios origen > "$REFERENCIA"
[[ "$(wc -l < "$REFERENCIA")" -gt 100 ]] || fail "la referencia de privilegios está vacía."
grep -qF 'r|schema_migrations|DELETE,INSERT,SELECT,UPDATE' "$REFERENCIA" \
  || fail "migrate.sh no dejó privilegios de runtime en origen."
grep -qF 'r|accounting_periods|INSERT,SELECT' "$REFERENCIA" \
  || fail "migrate.sh no dejó restringido accounting_periods; la referencia no sirve."

# Lo que el runtime NO puede hacer sobre los objetos contables sensibles, tal
# como lo evalúa PostgreSQL (incluye lo heredado de PUBLIC).
sensibles_restringidos() {
  DB="$1" admin -c "
    SELECT NOT has_table_privilege('algocredito', 'public.accounting_periods', 'UPDATE')
       AND NOT has_table_privilege('algocredito', 'public.accounting_periods', 'DELETE')
       AND NOT has_table_privilege('algocredito', 'public.accounting_period_transitions', 'INSERT')
       AND NOT has_table_privilege('algocredito', 'public.accounting_period_transitions', 'UPDATE')
       AND NOT has_table_privilege('algocredito', 'public.accounting_period_transitions', 'DELETE')
       AND NOT has_function_privilege('algocredito',
             'public.accounting_period_transition_124(uuid, uuid, varchar, uuid, varchar, jsonb)', 'EXECUTE')
       AND has_table_privilege('algocredito', 'public.accounting_periods', 'SELECT')
       AND has_table_privilege('algocredito', 'public.accounting_periods', 'INSERT')"
}
[[ "$(sensibles_restringidos origen)" == t ]] \
  || fail "migrate.sh no deja restringidos los objetos contables sensibles."

run_restore() {  # run_restore BASE SALIDA
  set +e
  APP_SLUG=algocredito APP_INSTANCE_ANCHOR="$WORK_DIR/no-anchor" \
    bash "$RESTORE" --into-env "$(env_for "$1")" "$DUMP" <<< 'RESTAURAR' > "$2" 2>&1
  RESTORE_STATUS=$?
  set -e
}

# a. Destino con la extensión, como una instalación.
admin -c "CREATE DATABASE destino OWNER algocredito_migrator ENCODING 'UTF8'"
DB=destino admin -c 'CREATE EXTENSION pg_stat_statements'
EXTENSION_DESTINO="$(extension_de destino)"
run_restore destino "$WORK_DIR/a.out"
[[ $RESTORE_STATUS -eq 0 ]] || { cat "$WORK_DIR/a.out" >&2; fail "la restauración sobre un destino con la extensión falló."; }
grep -Fq 'Restauración completa.' "$WORK_DIR/a.out" || fail "la restauración no llegó al final."
if grep -qiE 'must be owner of extension|permission denied' "$WORK_DIR/a.out"; then
  fail "la restauración todavía choca con la extensión."
fi
[[ "$(extension_de destino)" == "$EXTENSION_DESTINO" ]] \
  || fail "la restauración sustituyó la extensión del destino."
diff "$REFERENCIA" <(acl_propios destino) >&2 \
  || fail "el ACL de runtime tras restore no coincide con el de migrate.sh."
[[ "$(sensibles_restringidos destino)" == t ]] \
  || fail "tras restore el runtime conserva permisos sobre objetos contables sensibles."
info "a. destino con la extensión: restaurado, extensión intacta, ACL igual a migrate.sh y contabilidad restringida."

# b. Repetida, ahora con --into (URL en la línea de órdenes).
set +e
APP_SLUG=algocredito APP_INSTANCE_ANCHOR="$WORK_DIR/no-anchor" APP_DB_ROLE=algocredito \
  bash "$RESTORE" --into "postgresql://algocredito_migrator@127.0.0.1:$PORT/destino" "$DUMP" \
  <<< 'RESTAURAR' > "$WORK_DIR/b.out" 2>&1
RESTORE_STATUS=$?
set -e
[[ $RESTORE_STATUS -eq 0 ]] || { cat "$WORK_DIR/b.out" >&2; fail "la segunda restauración falló."; }
[[ "$(extension_de destino)" == "$EXTENSION_DESTINO" ]] || fail "la segunda restauración cambió la extensión."
diff "$REFERENCIA" <(acl_propios destino) >/dev/null || fail "la segunda restauración cambió los privilegios."
[[ "$(sensibles_restringidos destino)" == t ]] || fail "la segunda restauración abrió la contabilidad."
info "b. repetida con --into: mismo resultado."

# c. Destino sin la extensión.
admin -c "CREATE DATABASE vacia OWNER algocredito_migrator ENCODING 'UTF8'"
run_restore vacia "$WORK_DIR/c.out"
[[ $RESTORE_STATUS -eq 0 ]] || { cat "$WORK_DIR/c.out" >&2; fail "la restauración sobre un destino sin la extensión falló."; }
[[ -z "$(extension_de vacia)" ]] || fail "la restauración creó la extensión con el rol de migraciones."
diff "$REFERENCIA" <(acl_propios vacia) >/dev/null || fail "privilegios distintos en el destino sin la extensión."
[[ "$(sensibles_restringidos vacia)" == t ]] || fail "contabilidad sin restringir en el destino sin la extensión."
info "c. destino sin la extensión: restaurado sin crearla; la recrea Ansible."

# d. Nada concedido sobre objetos de extensiones.
for base in destino vacia; do
  [[ "$(acl_extensiones "$base")" == 0 ]] \
    || fail "el runtime recibió privilegios sobre objetos de extensiones en $base."
done
info "d. ningún privilegio del runtime sobre objetos de extensiones."

# e. --test con conexión explícita sin superusuario.
printf 'DATABASE_URL=postgresql://restaurador@127.0.0.1:%s/postgres\n' "$PORT" > "$ETC/restore-test.env"
printf '{"lastBackupOk": true}\n' > "$WORK_DIR/estado.json"
set +e
APP_SLUG=algocredito APP_INSTANCE_ANCHOR="$WORK_DIR/no-anchor" BACKUP_STATUS_PATH="$WORK_DIR/estado.json" \
  bash "$RESTORE" --test "$DUMP" --env "$ETC/restore-test.env" > "$WORK_DIR/e.out" 2>&1
status=$?
set -e
[[ $status -eq 0 ]] || { cat "$WORK_DIR/e.out" >&2; fail "restore --test con el volcado con extensión falló."; }
grep -Fq 'Restauración de prueba correcta.' "$WORK_DIR/e.out" || fail "--test no terminó correctamente."
python3 -c 'import json,sys; v=json.load(open(sys.argv[1])); assert v["restoreTestedAt"] and v["lastBackupOk"]' \
  "$WORK_DIR/estado.json" || fail "--test no selló el estado o lo estropeó."
[[ "$(admin -c "SELECT count(*) FROM pg_database WHERE datname LIKE 'algocredito_restore_test_%'")" == 0 ]] \
  || fail "--test dejó la base temporal."
info "e. --test sin superusuario: correcta, sellada y sin base huérfana."

echo "OK: restore.sh restaura con pg_stat_statements presente, sin tocar la extensión y con el mismo ACL que migrate.sh."
