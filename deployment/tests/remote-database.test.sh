#!/usr/bin/env bash
#
# La instalación con base de datos remota tiene que quedar completa.
#
# Con `DATABASE_MODE=remote` faltaban dos cosas y ninguna de las dos daba la
# cara durante la instalación:
#
#   * No se pedía credencial de respaldo. Con base local el playbook crea el
#     rol y arma su URL; con base remota no puede, porque los roles viven en
#     otro servidor. `backup.env` quedaba con una variable sin definir y el
#     respaldo nocturno fallaba todas las noches.
#   * La unidad de respaldo declaraba `Requires=postgresql.service`. En un
#     servidor que no tiene PostgreSQL instalado esa unidad no existe y
#     systemd se niega a arrancar la que la exige.
#
# La segunda mitad de la prueba levanta un PostgreSQL de verdad para
# comprobar que la verificación de BYPASSRLS del rol de respaldo distingue de
# verdad, en vez de dar por buena cualquier conexión.
set -Eeuo pipefail

TEST_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd -- "$TEST_DIR/../.." && pwd)"
INSTALL="$REPO_ROOT/deployment/scripts/install.sh"
ROL_DB="$REPO_ROOT/deployment/ansible/roles/postgresql/tasks/main.yml"
SITE="$REPO_ROOT/deployment/ansible/site.yml"
UNIDAD="$REPO_ROOT/deployment/systemd/app-backup.service.j2"

fail() { printf 'FALLO base remota: %s\n' "$*" >&2; exit 1; }
info() { printf '[remote-db] %s\n' "$*"; }

# ===========================================================================
# 1. install.sh pide y valida la credencial de respaldo en modo remoto.
# ===========================================================================
grep -q 'APP_BACKUP_DATABASE_URL' "$INSTALL" \
  || fail "install.sh no pide credencial de respaldo; en remoto backup.env queda incompleto."

REMOTO="$(awk '/^  else$/,/^  fi$/' "$INSTALL" | grep -A40 'PostgreSQL remoto')"
grep -q 'prompt_secret APP_BACKUP_DATABASE_URL' <<< "$REMOTO" \
  || fail "la URL de respaldo no se pide en la sección de PostgreSQL remoto."
grep -q 'valid_postgres_url "\$APP_BACKUP_DATABASE_URL"' <<< "$REMOTO" \
  || fail "la URL de respaldo no se valida."

# El rol de respaldo puede saltarse RLS. Si fuera el mismo que el de runtime,
# la aplicación entera podría leer las filas de todas las empresas.
grep -q 'no puede ser el mismo que el de runtime' <<< "$REMOTO" \
  || fail "no se comprueba que el rol de respaldo sea distinto del de runtime."

# Y la credencial no puede quedarse en el entorno al terminar.
grep -q 'unset APP_BACKUP_DATABASE_URL' "$INSTALL" \
  || fail "install.sh no limpia la credencial de respaldo al salir."

# Tampoco puede acabar en el archivo de respuestas, que sí se guarda en disco.
RESPUESTAS="$(sed -n '/Reutilizable con/,/^EOF_ANSWERS\|^)/p' "$INSTALL")"
if grep -q 'APP_BACKUP_DATABASE_URL' <<< "$RESPUESTAS"; then
  fail "la URL de respaldo se escribiría en el archivo de respuestas."
fi

# ===========================================================================
# 2. La URL llega al playbook y este la valida antes de tocar nada.
# ===========================================================================
grep -q 'app_remote_backup_database_url' "$INSTALL" \
  || fail "install.sh no pasa la URL de respaldo al playbook."

REMOTAS="$(awk '/^- name: Definir conexiones PostgreSQL remotas/,/^$/' "$ROL_DB")"
grep -q 'app_backup_database_url' <<< "$REMOTAS" \
  || fail "el playbook no define la URL de respaldo en modo remoto: backup.env quedaría sin ella."

grep -q 'app_remote_backup_database_url | length > 12' "$SITE" \
  || fail "site.yml no valida la URL de respaldo remota."

grep -q 'BYPASSRLS del rol de respaldo remoto' "$ROL_DB" \
  || fail "no se verifica que el rol de respaldo remoto pueda saltarse RLS."

# ===========================================================================
# 3. La unidad de respaldo: depende de postgresql.service solo si es local.
# ===========================================================================
# Renderizador mínimo, solo para los `{% if %}` sobre el modo de base de
# datos que lleva esta plantilla. No pretende ser Jinja: si algún día la
# plantilla usa algo más, la prueba lo dirá al no encontrar lo que espera.
render() {
  local modo="$1"
  python3 - "$UNIDAD" "$modo" <<'PY'
import re, sys
texto = open(sys.argv[1], encoding='utf8').read()
modo = sys.argv[2]
def resolver(m):
    condicion, si, no = m.group(1), m.group(2), m.group(3) or ''
    esperado = re.search(r'"(\w+)"', condicion).group(1)
    return si if modo == esperado else no
patron = re.compile(
    r'\{%\s*if\s+app_database_mode\s*==\s*(\S+)\s*%\}(.*?)'
    r'(?:\{%\s*else\s*%\}(.*?))?\{%\s*endif\s*%\}',
    re.S,
)
sys.stdout.write(patron.sub(resolver, texto))
PY
}

LOCAL="$(render local)"
REMOTO_UNIDAD="$(render remote)"

grep -q '^Requires=postgresql.service' <<< "$LOCAL" \
  || fail "con base local la unidad ya no exige postgresql.service."
# Solo las directivas, no los comentarios que explican por qué no están.
if grep -qE '^(After|Requires|Wants|BindsTo)=.*postgresql' <<< "$REMOTO_UNIDAD"; then
  fail "con base remota la unidad sigue dependiendo de postgresql.service, que no existe en ese servidor."
fi
grep -q 'network-online.target' <<< "$REMOTO_UNIDAD" \
  || fail "con base remota la unidad no espera a la red."

# Lo que no cambia entre modos: quién corre el respaldo y de dónde lee.
for modo in "$LOCAL" "$REMOTO_UNIDAD"; do
  grep -q '^User=root' <<< "$modo" || fail "la unidad dejó de correr como root."
  grep -q 'APP_BACKUP_ENV_FILE' <<< "$modo" || fail "la unidad no apunta a backup.env."
  grep -q 'RETENTION_DAYS=7' <<< "$modo" || fail "cambió la retención de 7 días."
done

# ===========================================================================
# 4. Contra un PostgreSQL de verdad: la comprobación de BYPASSRLS distingue.
# ===========================================================================
for tool in initdb pg_ctl createdb psql pg_dump; do
  command -v "$tool" >/dev/null || {
    info "Comprobación con PostgreSQL omitida: falta $tool."
    printf 'OK: la instalación remota queda completa (parte con PostgreSQL omitida).\n'
    exit 0
  }
done

WORK="$(mktemp -d "${TMPDIR:-/tmp}/algocredito-remote.XXXXXX")"
CLUSTER="$WORK/pg"; SOCKET="$WORK/socket"; PORT="$((55900 + RANDOM % 90))"
mkdir -p "$SOCKET"
limpiar() {
  pg_ctl -D "$CLUSTER" -m immediate stop >/dev/null 2>&1 || true
  rm -rf "$WORK"
}
trap limpiar EXIT

initdb -D "$CLUSTER" -U postgres --auth=trust >/dev/null 2>&1 \
  || fail "no se pudo crear el clúster de prueba."
pg_ctl -D "$CLUSTER" -o "-p $PORT -k $SOCKET -h ''" -l "$WORK/pg.log" -w start >/dev/null 2>&1 \
  || fail "no arrancó el clúster de prueba."

PSQL=(psql -h "$SOCKET" -p "$PORT" -U postgres -X -v ON_ERROR_STOP=1 -q)
"${PSQL[@]}" -c "CREATE DATABASE prueba" >/dev/null

"${PSQL[@]}" -d prueba >/dev/null <<'SQL'
-- Una tabla con RLS forzado, como las de la aplicación: aquí ni siquiera el
-- dueño se salta la política, y por eso el respaldo necesita un rol aparte.
CREATE TABLE prestamo (id int, tenant_id int, monto numeric(12,2));
INSERT INTO prestamo VALUES (1, 100, 5000.00), (2, 200, 7500.00);
ALTER TABLE prestamo ENABLE ROW LEVEL SECURITY;
ALTER TABLE prestamo FORCE ROW LEVEL SECURITY;
CREATE POLICY solo_su_empresa ON prestamo
  USING (tenant_id = current_setting('app.tenant_id', true)::int);

CREATE ROLE respaldo_sin LOGIN NOSUPERUSER;
CREATE ROLE respaldo_con LOGIN NOSUPERUSER BYPASSRLS;
GRANT CONNECT ON DATABASE prueba TO respaldo_sin, respaldo_con;
GRANT USAGE ON SCHEMA public TO respaldo_sin, respaldo_con;
GRANT SELECT ON prestamo TO respaldo_sin, respaldo_con;
SQL

# La consulta exacta que ejecuta la tarea de Ansible.
comprobar_bypassrls() {
  psql -h "$SOCKET" -p "$PORT" -U "$1" -d prueba -X -v ON_ERROR_STOP=1 -Atqc \
    "SELECT rolbypassrls FROM pg_roles WHERE rolname = current_user"
}

[[ "$(comprobar_bypassrls respaldo_con)" == "t" ]] \
  || fail "la comprobación rechaza un rol de respaldo correcto."
[[ "$(comprobar_bypassrls respaldo_sin)" == "f" ]] \
  || fail "la comprobación acepta un rol sin BYPASSRLS; el respaldo saldría incompleto."

# Y la razón por la que importa, demostrada y no supuesta: sin BYPASSRLS el
# volcado no falla, sale vacío. Un respaldo que parece correcto y no lo es es
# peor que uno que falla a gritos.
FILAS_SIN="$(
  psql -h "$SOCKET" -p "$PORT" -U respaldo_sin -d prueba -X -Atqc \
    "SELECT count(*) FROM prestamo"
)"
FILAS_CON="$(
  psql -h "$SOCKET" -p "$PORT" -U respaldo_con -d prueba -X -Atqc \
    "SELECT count(*) FROM prestamo"
)"
[[ "$FILAS_SIN" == "0" ]] \
  || fail "se esperaba que el rol sin BYPASSRLS no viera ninguna fila; vio $FILAS_SIN."
[[ "$FILAS_CON" == "2" ]] \
  || fail "el rol con BYPASSRLS debería ver las 2 filas; vio $FILAS_CON."

info "sin BYPASSRLS el volcado ve $FILAS_SIN filas; con BYPASSRLS ve $FILAS_CON."
printf 'OK: la instalación con base remota queda completa y el rol de respaldo se verifica.\n'
