#!/usr/bin/env bash
#
# Paquete, install-release.sh, update.sh y rollback.sh de verdad, sobre una
# instalación simulada bajo APP_ROOT_PREFIX. Lo que toca el sistema
# —systemctl, nginx, psql, pg_dump, curl, sudo— son comandos falsos que dejan
# constancia de cada llamada; migrate.sh y verify-backup-access.sh son dobles.
# APP_DEPLOY_SELFTEST=1 solo salta root, Debian y la comprobación HTTPS.
#
# Demuestra:
#   - un paquete alterado, con archivos de más en lo que se instala o con un
#     releaseId que no corresponde a su contenido no se acepta; lo que el
#     operador deja en deployment/env sí;
#   - una instalación con el layout por componente se adopta sin modificarla y
#     systemd/Nginx con las rutas antiguas siguen sirviendo lo mismo que current;
#   - update.sh respalda solo si hay migraciones, migra, mueve current,
#     reinicia, comprueba salud, sincroniza los scripts y aplica retención;
#   - repetir el mismo paquete no cambia nada (NO_CHANGE);
#   - si la versión nueva no arranca y no hubo migraciones vuelve sola a la
#     anterior; si hubo migraciones no vuelve atrás;
#   - un paquete más antiguo que la base no se instala;
#   - update.sh acepta el .tar.gz y se relanza con el código del paquete;
#   - rollback.sh vuelve a previous, lo deshace al repetirlo y se niega si la
#     base ya está en un esquema que el destino no conoce.
set -Eeuo pipefail

TEST_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd -- "$TEST_DIR/../.." && pwd)"
fail() { printf 'FALLO update/rollback: %s\n' "$*" >&2; exit 1; }
info() { printf '[update-rollback] %s\n' "$*"; }

for tool in python3 node sha256sum tar openssl; do
  command -v "$tool" >/dev/null || { info "OMITIDA: falta $tool."; exit 0; }
done
[[ $EUID -ne 0 ]] || { info "OMITIDA: se ejecuta sin root."; exit 0; }

WORK="$(cd "$(mktemp -d "${TMPDIR:-/tmp}/algocredito-update.XXXXXX")" && pwd -P)"
trap '[[ -n "${KEEP:-}" ]] || rm -rf "$WORK"' EXIT
openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 -out "$WORK/release-private.pem" 2>/dev/null
openssl pkey -in "$WORK/release-private.pem" -pubout -out "$WORK/release-public.pem" 2>/dev/null
export APP_RELEASE_SIGNING_KEY="$WORK/release-private.pem" APP_RELEASE_PUBLIC_KEY="$WORK/release-public.pem"
export CALLS="$WORK/calls.log" DB_VERSION_FILE="$WORK/db-version" FAKE_ROOT="$WORK/root"
PREFIX="$FAKE_ROOT"
APP="$PREFIX/opt/algocredito"
ETC="$PREFIX/etc/algocredito"
LIB="$PREFIX/usr/local/lib/algocredito"

# --- Scripts reales, con dobles para lo que hace trabajo externo. ------------
SCRIPTS="$WORK/scripts"
cp -R "$REPO_ROOT/deployment/scripts" "$SCRIPTS"
double() { cat > "$SCRIPTS/$1"; chmod +x "$SCRIPTS/$1"; }
double migrate.sh <<'EOF'
#!/usr/bin/env bash
echo "migrate $*" >> "$CALLS"
database="${@: -1}"
latest="$(ls "$database"/algocredito_upgrade_*.sql | sed -nE 's/.*_upgrade_0*([0-9]+)_.*/\1/p' | sort -n | tail -1)"
if [[ " $* " == *" --check-pending "* ]]; then
  [[ "$(cat "$DB_VERSION_FILE")" -lt "$latest" ]] && exit 0 || exit 3
fi
echo "$latest" > "$DB_VERSION_FILE"
EOF
double verify-backup-access.sh <<'EOF'
#!/usr/bin/env bash
echo "verify-backup-access" >> "$CALLS"
EOF
double preflight.sh <<'EOF'
#!/usr/bin/env bash
echo "preflight $*" >> "$CALLS"
EOF

BIN="$WORK/bin"
mkdir -p "$BIN"
shim() { cat > "$BIN/$1"; chmod +x "$BIN/$1"; }
shim systemctl <<'EOF'
#!/usr/bin/env bash
echo "systemctl $*" >> "$CALLS"
EOF
shim nginx <<'EOF'
#!/usr/bin/env bash
echo "nginx $*" >> "$CALLS"
EOF
# El health check falla si el backend activo lleva la marca UNHEALTHY.
shim curl <<'EOF'
#!/usr/bin/env bash
url="${@: -1}"
echo "curl $url" >> "$CALLS"
case "$url" in
  */api/health) [[ ! -e "$FAKE_ROOT/opt/algocredito/current/backend/dist/UNHEALTHY" ]] || exit 22 ;;
esac
exit 0
EOF
shim psql <<'EOF'
#!/usr/bin/env bash
sql="${*: -1}"
printf 'psql %s\n' "$(tr '\n' ' ' <<< "$sql")" >> "$CALLS"
case "$sql" in
  *rolbypassrls*) echo t ;;
  *pg_database_size*) echo 1000 ;;
  *schema_migrations*) cat "$DB_VERSION_FILE" ;;
  *) echo 1 ;;
esac
EOF
shim pg_dump <<'EOF'
#!/usr/bin/env bash
echo "pg_dump" >> "$CALLS"
for argument in "$@"; do case "$argument" in --file=*) echo dump > "${argument#--file=}" ;; esac; done
EOF
shim pg_restore <<'EOF'
#!/usr/bin/env bash
echo "pg_restore $*" >> "$CALLS"
EOF
shim sudo <<'EOF'
#!/usr/bin/env bash
[[ "$1" == "-u" ]] && shift 2
exec "$@"
EOF
for name in flock chown; do shim "$name" <<'EOF'
#!/usr/bin/env bash
exit 0
EOF
done
shim stat <<'EOF'
#!/usr/bin/env bash
python3 -c 'import os,sys;print(format(os.stat(sys.argv[1]).st_mode & 0o777, "o"))' "${@: -1}"
EOF
shim install <<'EOF'
#!/usr/bin/env bash
args=()
while (($#)); do case "$1" in -o|-g) shift 2 ;; *) args+=("$1"); shift ;; esac; done
exec /usr/bin/install "${args[@]}"
EOF

# --- Paquetes de prueba, sellados con la misma función que package-release. --
# shellcheck source=/dev/null
source "$SCRIPTS/lib/identity.sh"
# shellcheck source=/dev/null
source "$SCRIPTS/lib/package.sh"
# make_package VERSION ESQUEMA MARCA [unhealthy] -> carpeta del paquete
make_package() {
  local version="$1" schema="$2" marker="$3" unhealthy="${4:-}" package
  package="$WORK/packages/$marker/algocredito-$version"
  rm -rf "$package"
  mkdir -p "$package/backend/dist/core/config" "$package/backend/node_modules/dep" "$package/frontend" \
    "$package/database" "$package/deployment"
  echo "// servidor $marker" > "$package/backend/dist/server.js"
  echo 'export {};' > "$package/backend/dist/core/config/environment.js"
  echo 'module.exports = 1;' > "$package/backend/node_modules/dep/index.js"
  [[ -z "$unhealthy" ]] || echo 1 > "$package/backend/dist/UNHEALTHY"
  printf '{"name":"backend","version":"%s","engines":{"node":">=1"},"dependencies":{"dep":"1.0.0"}}\n' "$version" \
    > "$package/backend/package.json"
  printf '{"permissions":["uno","%s"]}\n' "$marker" > "$package/backend/.permissions.json"
  printf '<html><app-root></app-root>%s</html>\n' "$marker" > "$package/frontend/index.html"
  for number in $(seq 137 "$schema"); do echo "-- $number" > "$package/database/algocredito_upgrade_${number}_x.sql"; done
  echo '{"baselineVersion":137}' > "$package/database/algocredito_baseline.json"
  cp -R "$SCRIPTS" "$package/deployment/scripts"
  mkdir -p "$package/deployment/env"
  echo 'plantilla' > "$package/deployment/env/install.conf.example"
  app_package_write_launchers "$package" algocredito
  if [[ -n "${UNSIGNED:-}" ]]; then
    app_package_seal "$package" "$version" "$schema" 137 "$schema" "$schema" 24 '' '' false >/dev/null
  else
    app_package_seal "$package" "$version" "$schema" 137 "$schema" "$schema" 24 '' '' true >/dev/null
    openssl dgst -sha256 -sign "$APP_RELEASE_SIGNING_KEY" -out "$package/RELEASE.sig" "$package/RELEASE.json"
  fi
  printf '%s' "$package"
}

installation() {
  rm -rf "$PREFIX"; : > "$CALLS"
  mkdir -p "$APP/shared" "$PREFIX/var/lib/algocredito/tmp" "$PREFIX/var/backups/algocredito" \
    "$PREFIX/var/log/algocredito" "$ETC" "$WORK/lock"
  cp "$APP_RELEASE_PUBLIC_KEY" "$ETC/release-signing.pub"
  cat > "$ETC/algocredito.env" <<EOF
DATABASE_URL=postgresql://runtime@127.0.0.1/algocredito
PORT=3000
WEB_URL=https://credito.example.test
EXPECTED_SCHEMA_VERSION=137
EOF
  echo 'MIGRATION_DATABASE_URL=postgresql://migrator@127.0.0.1/algocredito' > "$ETC/migration.env"
  echo 'DATABASE_URL=postgresql://backup@127.0.0.1/algocredito' > "$ETC/backup.env"
  chmod 600 "$ETC/algocredito.env" "$ETC/migration.env"
  echo 137 > "$DB_VERSION_FILE"
}
# Instalación de una versión anterior, con el layout por componente.
component_layout() {
  local id="$1" backend frontend database
  backend="$APP/backend/releases/$id"; frontend="$APP/frontend/releases/$id"; database="$APP/database/artifacts/$id"
  mkdir -p "$backend/dist/core/config" "$backend/node_modules/dep" "$frontend" "$database"
  echo "// servidor $id" > "$backend/dist/server.js"
  echo 'export {};' > "$backend/dist/core/config/environment.js"
  printf '{"name":"backend","version":"1.3.4","dependencies":{"dep":"1.0.0"}}\n' > "$backend/package.json"
  printf '{"releaseId":"%s","packageVersion":"1.3.4","minimumSchemaVersion":137,"maximumSchemaVersion":137}\n' "$id" \
    > "$backend/.release.json"
  touch "$backend/.ready"
  printf '<html><app-root></app-root>%s</html>\n' "$id" > "$frontend/index.html"
  echo '{"baselineVersion":137}' > "$database/algocredito_baseline.json"
  echo '-- 137' > "$database/algocredito_upgrade_137_x.sql"
  ln -sfn "$backend" "$APP/backend/current"
  ln -sfn "$frontend" "$APP/frontend/current"
  ln -sfn "$database" "$APP/database/applied"
  # Como lo dejó 1.3.5: `current` era un directorio de compatibilidad con
  # enlaces a los componentes, y releases/ conservaba las del layout previo.
  mkdir -p "$APP/shared/legacy-current" "$APP/releases/legacy132/backend/dist"
  echo '// servidor legacy132' > "$APP/releases/legacy132/backend/dist/server.js"
  ln -sfn "$APP/backend/current" "$APP/shared/legacy-current/backend"
  ln -sfn "$APP/frontend/current" "$APP/shared/legacy-current/frontend"
  ln -sfn "$APP/database/applied" "$APP/shared/legacy-current/database"
  ln -sfn "$APP/shared/legacy-current" "$APP/current"
}
run() {
  local script="$1"; shift
  env PATH="$BIN:$PATH" APP_DEPLOY_SELFTEST=1 APP_SLUG=algocredito \
    APP_ROOT_PREFIX="$PREFIX" APP_INSTANCE_ANCHOR="$WORK/no-anchor" UPDATE_LOCK="$WORK/lock/update.lock" \
    APP_API_HEALTH_INTERVAL=0 APP_API_HEALTH_ATTEMPTS=1 SHELL=/bin/bash \
    bash "$script" "$@" > "$WORK/out.log" 2>&1
}
must() { run "$@" || { cat "$WORK/out.log" >&2; fail "$(basename "$1") $* falló."; }; }
must_fail() { ! run "$@" || { cat "$WORK/out.log" >&2; fail "$(basename "$1") debía fallar."; }; }
called() { grep -Eq "$1" "$CALLS"; }
current() { basename "$(readlink -f "$APP/current")"; }
previous() { basename "$(readlink -f "$APP/previous")"; }
tree_hash() { (cd "$1" && find . -type f -print0 | LC_ALL=C sort -z | xargs -0 sha256sum | sha256sum); }

# --- 1. Integridad del paquete -------------------------------------------------
P140="$(make_package 1.4.0 137 v140)"
app_package_verify "$P140" "$APP_RELEASE_PUBLIC_KEY" >/dev/null || fail "un paquete recién sellado no se verifica."
id140="$(app_package_field "$P140" releaseId)"
[[ "$id140" =~ ^1\.4\.0-[0-9a-f]{12}$ ]] || fail "releaseId con formato inesperado: $id140"
echo 'respuestas del operador' > "$P140/deployment/env/install.conf"
app_package_verify "$P140" "$APP_RELEASE_PUBLIC_KEY" >/dev/null 2>&1 || fail "install.conf del operador invalidó el paquete."
rm "$P140/deployment/env/install.conf"
cp -R "$P140" "$WORK/tampered"
echo '// alterado' >> "$WORK/tampered/backend/dist/server.js"
! app_package_verify "$WORK/tampered" >/dev/null 2>&1 || fail "un archivo alterado pasó la verificación."
rm -rf "$WORK/tampered"; cp -R "$P140" "$WORK/tampered"
echo 'extra' > "$WORK/tampered/backend/dist/extra.js"
! app_package_verify "$WORK/tampered" >/dev/null 2>&1 || fail "un archivo de más en backend/ pasó la verificación."
rm -rf "$WORK/tampered"; cp -R "$P140" "$WORK/tampered"
python3 - "$WORK/tampered/RELEASE.json" <<'PY'
import json, sys
data = json.load(open(sys.argv[1])); data["releaseId"] = "1.4.0-000000000000"
json.dump(data, open(sys.argv[1], "w"))
PY
! app_package_verify "$WORK/tampered" >/dev/null 2>&1 || fail "un releaseId inventado pasó la verificación."
info "paquete: alteraciones, archivos de más e identidad falsa rechazados."

# --- 2a. Primera actualización desde 1.3.5 con ./update.sh del paquete ---------
# 1.3.5 no instaló update.sh. Sin clave de firma configurada, el lanzador del
# paquete arranca su propio update.sh; después ya existe el instalado.
installation
rm -f "$ETC/release-signing.pub"
component_layout old134
PU="$(UNSIGNED=1 make_package 1.4.0 137 v140u)"
idU="$(app_package_field "$PU" releaseId)"
[[ ! -e "$LIB/update.sh" ]] || fail "la instalación 1.3.5 simulada ya tenía update.sh."
must "$PU/update.sh"
grep -q 'Primera actualización con update.sh' "$WORK/out.log" || fail "el lanzador no usó el update.sh del paquete."
[[ "$(current)" == "$idU" ]] || fail "la primera actualización desde 1.3.5 no activó el release."
[[ -x "$LIB/update.sh" ]] || fail "la primera actualización no instaló update.sh."
must "$PU/update.sh"
grep -q 'Nada que actualizar' "$WORK/out.log" || fail "la segunda vez no pasó por el update.sh instalado."
! grep -q 'Primera actualización con update.sh' "$WORK/out.log" || fail "con update.sh instalado el lanzador no debe usar el del paquete."
# Con una clave de firma confiada, el lanzador no ejecuta código del paquete
# sin que antes lo verifique el update.sh instalado.
installation
component_layout old134
must_fail "$P140/update.sh"
grep -q 'confía en una clave de firma' "$WORK/out.log" || fail "el lanzador no explicó por qué se negó."
[[ "$(readlink -f "$APP/current")" == "$APP/shared/legacy-current" ]] || fail "la negativa cambió current."
info "lanzador ./update.sh: primera vez desde 1.3.5 y negativa con clave de firma sin update.sh instalado."

# --- 2. Adopción del layout por componente + actualización sin migraciones -----
installation
component_layout old134
old_hash="$(tree_hash "$APP/backend/releases/old134")"
must "$P140/deployment/scripts/update.sh"
[[ "$(current)" == "$id140" ]] || fail "current no es el release nuevo."
[[ "$(previous)" == old134 ]] || fail "previous no es la instalación adoptada."
[[ "$(tree_hash "$APP/backend/releases/old134")" == "$old_hash" ]] || fail "la adopción modificó la versión anterior."
[[ "$(readlink -f "$APP/backend/current")" == "$APP/releases/$id140/backend" ]] \
  || fail "backend/current (ruta antigua de systemd) no sigue a current."
grep -q v140 "$APP/frontend/current/index.html" || fail "frontend/current (ruta antigua de Nginx) no sigue a current."
[[ -L "$APP/current" && "$(readlink -f "$APP/current")" == "$APP/releases/$id140" ]] \
  || fail "current sigue siendo el directorio de compatibilidad de 1.3.5."
grep -q v140 "$APP/current/frontend/index.html" || fail "current/frontend (ruta nueva de Nginx) no sirve el release nuevo."
[[ -f "$APP/releases/legacy132/backend/dist/server.js" ]] || fail "la adopción tocó un release del layout previo."
[[ -L "$APP/shared/legacy-current/backend" ]] || fail "la adopción escribió dentro del directorio de compatibilidad."
! called '^pg_dump' || fail "sin migraciones no debía respaldar."
called '^preflight --update' || fail "no comprobó el servidor antes de actualizar."
called '^systemctl restart algocredito-api' || fail "no reinició el API."
called '^systemctl reload nginx' || fail "no recargó Nginx."
[[ -x "$LIB/update.sh" && -f "$LIB/lib/package.sh" && -f "$LIB/components/backend.sh" ]] \
  || fail "no sincronizó los scripts instalados."
grep -q '"origin": "update"' "$APP/releases/$id140/.release.json" || fail ".release.json sin origen."
info "adopción sin tocar la versión anterior; actualización sin migraciones sin respaldo."

# --- 3. Mismo paquete: nada que hacer ------------------------------------------
: > "$CALLS"
must "$P140/deployment/scripts/update.sh"
grep -q 'Nada que actualizar' "$WORK/out.log" || fail "repetir el paquete no dijo NO_CHANGE."
! called '^systemctl restart' || fail "repetir el paquete reinició el API."

# --- 4. Actualización con migraciones, desde el .tar.gz ------------------------
P141="$(make_package 1.4.1 139 v141)"
id141="$(app_package_field "$P141" releaseId)"
(cd "$(dirname "$P141")" && COPYFILE_DISABLE=1 tar -czf "$WORK/algocredito-1.4.1.tar.gz" "$(basename "$P141")")
(cd "$WORK" && sha256sum algocredito-1.4.1.tar.gz > algocredito-1.4.1.tar.gz.sha256)
: > "$CALLS"
must "$LIB/update.sh" "$WORK/algocredito-1.4.1.tar.gz"
[[ "$(current)" == "$id141" && "$(previous)" == "$id140" ]] || fail "la actualización con migraciones no activó 1.4.1."
called '^pg_dump' || fail "con migraciones pendientes no respaldó."
called "^migrate $APP/releases/$id141/database" || fail "no migró con la base del release."
[[ "$(cat "$DB_VERSION_FILE")" == 139 ]] || fail "la base no quedó en 139."
grep -q '^EXPECTED_SCHEMA_VERSION=139$' "$ETC/algocredito.env" || fail "no registró el esquema esperado."
grep -q '"result":"SUCCESS"' "$PREFIX/var/log/algocredito/updates.jsonl" || fail "no registró la actualización."
info "migraciones con respaldo previo, esquema registrado y paquete .tar.gz relanzado."

# --- 5. La versión nueva no arranca ---------------------------------------------
PBAD="$(make_package 1.4.2 139 v142 unhealthy)"
must_fail "$PBAD/deployment/scripts/update.sh"
[[ "$(current)" == "$id141" ]] || fail "sin migraciones debía volver a 1.4.1."
grep -q 'vuelve a estar en servicio' "$WORK/out.log" || fail "no informó la vuelta atrás."
PBADM="$(make_package 1.4.3 140 v143 unhealthy)"
idbadm="$(app_package_field "$PBADM" releaseId)"
must_fail "$PBADM/deployment/scripts/update.sh"
[[ "$(current)" == "$idbadm" ]] || fail "con la base ya migrada no debía volver atrás."
grep -q 'no se vuelve atrás automáticamente' "$WORK/out.log" || fail "no explicó por qué no vuelve atrás."
info "vuelta automática solo cuando no hubo migraciones."

# --- 6. Paquete más antiguo que la base -----------------------------------------
must_fail "$P140/deployment/scripts/update.sh"
grep -q 'es más antiguo que lo instalado' "$WORK/out.log" || fail "aceptó un paquete más antiguo que la base."

# --- 7. rollback.sh --------------------------------------------------------------
P144="$(make_package 1.4.4 140 v144)"
id144="$(app_package_field "$P144" releaseId)"
must "$P144/deployment/scripts/update.sh"
[[ "$(current)" == "$id144" ]] || fail "1.4.4 no quedó activo."
# previous es la 1.4.3, que no arranca: el rollback se intenta y se recupera.
must_fail "$LIB/rollback.sh"
[[ "$(current)" == "$id144" ]] || fail "un rollback a una versión que no arranca no recuperó la activa."
grep -q 'vuelve a estar en servicio' "$WORK/out.log" || fail "no informó la recuperación."
P145="$(make_package 1.4.5 140 v145)"
id145="$(app_package_field "$P145" releaseId)"
must "$P145/deployment/scripts/update.sh"
must "$LIB/rollback.sh"
[[ "$(current)" == "$id144" && "$(previous)" == "$id145" ]] || fail "rollback no volvió a la versión anterior."
must "$LIB/rollback.sh"
[[ "$(current)" == "$id145" ]] || fail "repetir rollback no lo deshizo."
must_fail "$LIB/rollback.sh" --target "$id141"
grep -q 'demasiado antiguo\|solo admite hasta' "$WORK/out.log" || fail "rollback a un esquema desconocido no se negó."
[[ "$(current)" == "$id145" ]] || fail "un rollback rechazado movió current."
must "$LIB/rollback.sh" --list
grep -q "^\* $id145" "$WORK/out.log" || fail "--list no marca el release activo."
info "rollback, deshacer el rollback y negativa ante un esquema más nuevo."

# --- 8. Retención ----------------------------------------------------------------
releases="$(find "$APP/releases" -mindepth 1 -maxdepth 1 -type d | wc -l | tr -d ' ')"
[[ "$releases" -le 5 ]] || fail "la retención dejó $releases releases."
[[ -d "$APP/releases/$(current)" && -d "$APP/releases/$(previous)" ]] || fail "la retención borró current o previous."
info "retención: current, previous y los más recientes."
echo "update.sh y rollback.sh OK"
