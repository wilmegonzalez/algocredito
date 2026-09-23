#!/usr/bin/env bash
# Las versiones base se declaran en cuatro sitios y tienen que coincidir.
#
# PostgreSQL 17, Node.js 24 y Angular 22 se eligieron por su ciclo de vida.
# Cada pieza del sistema las comprueba por su cuenta —el instalador, las
# migraciones, el motor de alertas y los package.json— y declaradas por
# separado una se queda atrás: el desfase aparece entonces en la máquina del
# cliente, a mitad de una restauración, y no aquí.
set -Eeuo pipefail

TEST_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd -- "$TEST_DIR/../.." && pwd)"
SCRIPTS="$ROOT/deployment/scripts"

fail() { echo "FALLO versiones base: $*" >&2; exit 1; }
pass() { echo "OK: $*"; }

# shellcheck source=../scripts/lib/version-floors.sh
source "$SCRIPTS/lib/version-floors.sh"

[[ "$APP_POSTGRES_MAJOR_FLOOR" == "17" ]] || fail "el piso de PostgreSQL no es 17."
[[ "$APP_NODE_MAJOR_FLOOR" == "24" ]] || fail "el piso de Node.js no es 24."
[[ "$APP_ANGULAR_MAJOR_FLOOR" == "22" ]] || fail "el piso de Angular no es 22."
pass "pisos declarados: PostgreSQL 17, Node.js 24, Angular 22"

# --- El backend habla de los mismos números -------------------------------
floors_ts="$ROOT/backend/src/core/platform-floors.ts"
[[ -f "$floors_ts" ]] || fail "falta platform-floors.ts en el backend."
for pair in \
  "POSTGRES_MAJOR_FLOOR $APP_POSTGRES_MAJOR_FLOOR" \
  "NODE_MAJOR_FLOOR $APP_NODE_MAJOR_FLOOR" \
  "ANGULAR_MAJOR_FLOOR $APP_ANGULAR_MAJOR_FLOOR"; do
  set -- $pair
  grep -Eq "export const $1 = $2;" "$floors_ts" \
    || fail "$1 en el backend no coincide con $2."
done
pass "el backend declara los mismos pisos"

# --- Ansible instala esa versión, no la que traiga la distribución ---------
grep -Eq "app_postgres_major: $APP_POSTGRES_MAJOR_FLOOR\b" "$ROOT/deployment/ansible/site.yml" \
  || fail "Ansible no fija app_postgres_major en $APP_POSTGRES_MAJOR_FLOOR."
postgres_role="$ROOT/deployment/ansible/roles/postgresql/tasks/main.yml"
grep -q 'postgresql-{{ app_postgres_major }}' "$postgres_role" \
  || fail "el rol instala el metapaquete de la distribución, no la versión fijada."
grep -q 'postgresql-client-{{ app_postgres_major }}' "$postgres_role" \
  || fail "el cliente no está fijado a la versión exigida."
grep -q 'ansible.builtin.assert' "$postgres_role" \
  || fail "nada comprueba la versión realmente instalada."
pass "Ansible instala y verifica PostgreSQL $APP_POSTGRES_MAJOR_FLOOR"

# --- El instalador y las migraciones lo comprueban antes de tocar nada -----
grep -q 'app_pg_tool_major' "$SCRIPTS/preflight.sh" \
  || fail "preflight no comprueba la versión de las herramientas de PostgreSQL."
grep -q 'app_pg_tool_major pg_restore' "$SCRIPTS/migrate.sh" \
  || fail "migrate.sh no comprueba pg_restore antes de restaurar el baseline."
pass "preflight y migrate comprueban PostgreSQL antes de restaurar"

# --- Node y Angular en los package.json ------------------------------------
node_engine_backend="$(node -p "require('$ROOT/backend/package.json').engines.node")"
node_engine_frontend="$(node -p "require('$ROOT/frontend/package.json').engines.node")"
for engine in "$node_engine_backend" "$node_engine_frontend"; do
  # El rango se cierra por arriba a propósito: `>=24` deja entrar la 26, que es
  # justo lo que esta decisión quiere evitar durante los próximos años.
  [[ "$engine" == ">=$APP_NODE_MAJOR_FLOOR <$((APP_NODE_MAJOR_FLOOR + 1))" ]] \
    || fail "engines.node es '$engine'; se espera '>=$APP_NODE_MAJOR_FLOOR <$((APP_NODE_MAJOR_FLOOR + 1))'."
done
pass "ambos package.json fijan Node.js $APP_NODE_MAJOR_FLOOR"

# Los guiones del instalador traen 24 como valor por omisión en cuatro sitios.
# No se refactorizan para leer esta librería —tocar el instalador por estética
# tiene su propio riesgo— pero sí se comprueba que ninguno se quede atrás.
for script in install.sh deploy.sh verify-installation.sh; do
  grep -Eq "node-major[^0-9]*$APP_NODE_MAJOR_FLOOR|NODE_MAJOR[^0-9]*$APP_NODE_MAJOR_FLOOR|printf '$APP_NODE_MAJOR_FLOOR'" "$SCRIPTS/$script" \
    || fail "$script no usa $APP_NODE_MAJOR_FLOOR como versión de Node por omisión."
done
pass "los guiones del instalador traen Node.js $APP_NODE_MAJOR_FLOOR por omisión"

angular_version="$(node -p "require('$ROOT/frontend/package.json').dependencies['@angular/core']")"
angular_major="$(app_major_version "$angular_version")"
[[ "$angular_major" == "$APP_ANGULAR_MAJOR_FLOOR" ]] \
  || fail "Angular instalado es $angular_version; se espera la línea $APP_ANGULAR_MAJOR_FLOOR."
cli_version="$(node -p "require('$ROOT/frontend/package.json').devDependencies['@angular/cli']")"
[[ "$(app_major_version "$cli_version")" == "$APP_ANGULAR_MAJOR_FLOOR" ]] \
  || fail "el CLI de Angular es $cli_version y no acompaña a la línea $APP_ANGULAR_MAJOR_FLOOR."
pass "Angular y su CLI en la línea $APP_ANGULAR_MAJOR_FLOOR"

# --- El comparador no se deja engañar --------------------------------------
app_version_meets 17 17 || fail "17 debería cumplir el piso 17."
app_version_meets 18 17 || fail "18 debería cumplir el piso 17."
! app_version_meets 16 17 || fail "16 no puede cumplir el piso 17."
! app_version_meets "" 17 || fail "una versión vacía no puede cumplir ningún piso."
pass "el comparador de versiones distingue por encima y por debajo del piso"

# --- El parser lee las salidas reales, con sufijos de distribución ---------
# Debian 13 imprime «psql (PostgreSQL) 17.11 (Debian 17.11-0+deb13u1)». El
# parser anterior recortaba desde el final y devolvía vacío: el preflight
# bloqueaba una instalación con PostgreSQL 17 correcto.
while IFS='|' read -r entrada esperado; do
  obtenido="$(app_major_version "$entrada" || true)"
  [[ "$obtenido" == "$esperado" ]] \
    || fail "app_major_version '$entrada' devolvió '$obtenido'; se esperaba '$esperado'."
done <<'CASOS'
17|17
17.11|17
17.11-0+deb13u1|17
psql (PostgreSQL) 17.11|17
psql (PostgreSQL) 17.4|17
psql (PostgreSQL) 17.11 (Debian 17.11-0+deb13u1)|17
pg_dump (PostgreSQL) 17.11 (Debian 17.11-0+deb13u1)|17
pg_restore (PostgreSQL) 17.11 (Debian 17.11-0+deb13u1)|17
psql (PostgreSQL) 17.6 (Debian 17.6-1.pgdg120+1)|17
pg_restore (PostgreSQL) 15.14 (Debian 15.14-0+deb12u1)|15
v24.18.0|24
24.18.0|24
^22.1.7|22
~22.1.0|22
CASOS
for vacio in '' 'sin versión' 'psql (PostgreSQL)'; do
  [[ -z "$(app_major_version "$vacio" || true)" ]] \
    || fail "app_major_version '$vacio' debería devolver vacío."
done
pass "app_major_version lee versiones con y sin sufijos de distribución"

# --- El preflight reconoce psql, pg_dump y pg_restore 17 de Debian 13 -------
# Binarios falsos que imprimen exactamente lo que imprime Debian 13, delante en
# PATH. Se ejecuta el bloque real de versiones de preflight.sh, extraído del
# script, no una copia.
FALSOS="$(mktemp -d)"
trap 'rm -rf "$FALSOS"' EXIT
for herramienta in psql pg_dump pg_restore; do
  printf '#!/usr/bin/env bash\necho "%s (PostgreSQL) 17.11 (Debian 17.11-0+deb13u1)"\n' \
    "$herramienta" > "$FALSOS/$herramienta"
  chmod +x "$FALSOS/$herramienta"
done
for herramienta in psql pg_dump pg_restore; do
  mayor="$(PATH="$FALSOS:$PATH" app_pg_tool_major "$herramienta" || true)"
  [[ "$mayor" == 17 ]] || fail "app_pg_tool_major $herramienta devolvió '$mayor' con la salida de Debian 13."
done

BLOQUE_PREFLIGHT="$(awk '/^for pg_tool in psql pg_dump pg_restore; do$/,/^done$/' "$SCRIPTS/preflight.sh")"
[[ -n "$BLOQUE_PREFLIGHT" ]] || fail "no se encontró el bloque de versiones PostgreSQL en preflight.sh."
SALIDA_PREFLIGHT="$(
  PATH="$FALSOS:$PATH" bash -c '
    set -Eeuo pipefail
    source "$1"
    ok() { echo "OK $*"; }
    blocker() { echo "BLOQUEO $*"; }
    eval "$2"
  ' _ "$SCRIPTS/lib/version-floors.sh" "$BLOQUE_PREFLIGHT"
)"
for herramienta in psql pg_dump pg_restore; do
  grep -qx "OK $herramienta 17." <<< "$SALIDA_PREFLIGHT" \
    || fail "preflight no reconoce $herramienta 17 de Debian 13: $SALIDA_PREFLIGHT"
done
if grep -q '^BLOQUEO' <<< "$SALIDA_PREFLIGHT"; then
  fail "preflight bloquea PostgreSQL 17 de Debian 13: $SALIDA_PREFLIGHT"
fi

# Y sigue bloqueando un cliente 15 con el mismo formato de salida.
printf '#!/usr/bin/env bash\necho "pg_restore (PostgreSQL) 15.14 (Debian 15.14-0+deb12u1)"\n' \
  > "$FALSOS/pg_restore"
SALIDA_PREFLIGHT="$(
  PATH="$FALSOS:$PATH" bash -c '
    set -Eeuo pipefail
    source "$1"
    ok() { echo "OK $*"; }
    blocker() { echo "BLOQUEO $*"; }
    eval "$2"
  ' _ "$SCRIPTS/lib/version-floors.sh" "$BLOQUE_PREFLIGHT"
)"
grep -q '^BLOQUEO pg_restore 15;' <<< "$SALIDA_PREFLIGHT" \
  || fail "preflight no bloquea pg_restore 15: $SALIDA_PREFLIGHT"
pass "preflight reconoce psql, pg_dump y pg_restore 17 de Debian 13 y bloquea 15"

echo "OK: PostgreSQL 17, Node.js 24 y Angular 22 declarados y comprobados en todo el sistema."
