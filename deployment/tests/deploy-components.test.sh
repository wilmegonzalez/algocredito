#!/usr/bin/env bash
#
# deploy.sh y rollback.sh con artifacts y releases independientes.
#
# Ejecuta los deploy.sh y rollback.sh reales, con sus módulos (components/,
# platform/, lib/layout.sh, lib/artifact.sh), sobre una instalación simulada
# bajo APP_ROOT_PREFIX que empieza con el layout ANTERIOR (releases/<id> y
# current). Lo que toca el sistema —systemctl, nginx, psql, pg_dump, curl,
# sudo, npm— son comandos falsos que dejan constancia de cada llamada;
# migrate.sh, preflight.sh y verify.sh son dobles que registran cómo se les
# invocó. APP_DEPLOY_SELFTEST=1 solo salta root y Debian.
#
# Demuestra:
#   - la primera ejecución adopta el layout anterior sin tocar la release
#     activa y sin reinstalar (current sigue llevando a backend y frontend);
#   - frontend y backend se despliegan y vuelven atrás cada uno por su lado;
#   - un backend que no supera el health check tras activarse se sustituye
#     solo por el anterior, que se reinicia y se verifica;
#   - un frontend inválido no llega a activarse;
#   - un backend que espera otro esquema no se instala;
#   - la base se respalda, se migra y se registra; no tiene rollback;
#   - la retención conserva current, previous y los N más recientes;
#   - sin artifact, deploy.sh genera uno desde el árbol de fuentes;
#   - `deployment` actualiza los scripts instalados;
#   - un artifact con suma incorrecta no se despliega.
set -Eeuo pipefail

TEST_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd -- "$TEST_DIR/../.." && pwd)"

fail() { printf 'FALLO deploy por componentes: %s\n' "$*" >&2; exit 1; }
info() { printf '[deploy-components] %s\n' "$*"; }

for tool in python3 rsync node sha256sum; do
  command -v "$tool" >/dev/null || { info "OMITIDA: falta $tool."; exit 0; }
done
[[ $EUID -ne 0 ]] || { info "OMITIDA: se ejecuta sin root."; exit 0; }

WORK="$(cd "$(mktemp -d "${TMPDIR:-/tmp}/algocredito-deploy-components.XXXXXX")" && pwd -P)"
trap '[[ -n "${KEEP:-}" ]] || rm -rf "$WORK"' EXIT
export CALLS="$WORK/calls.log"
export DB_VERSION_FILE="$WORK/db-version"
export FAKE_ROOT="$WORK/root"
PREFIX="$FAKE_ROOT"
APP="$PREFIX/opt/algocredito"
ETC="$PREFIX/etc/algocredito"
ARTS="$WORK/artifacts"
mkdir -p "$ARTS"

# --- Scripts reales, con dobles para lo que ejecuta trabajo externo. ---------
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
[[ "${FAIL_MIGRATE:-}" != "1" ]] || exit 70
echo "$latest" > "$DB_VERSION_FILE"
EOF
for script in preflight.sh verify.sh verify-backup-access.sh; do
  double "$script" <<EOF
#!/usr/bin/env bash
echo "$script \$*" >> "\$CALLS"
EOF
done

# --- Comandos del sistema, simulados. -----------------------------------------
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
# El health check falla si el backend activo lleva la marca UNHEALTHY; la
# página principal es el index.html de frontend/current.
shim curl <<'EOF'
#!/usr/bin/env bash
url="${@: -1}"
echo "curl $url" >> "$CALLS"
app="$FAKE_ROOT/opt/algocredito"
case "$url" in
  */api/health) [[ ! -e "$(readlink -f "$app/backend/current")/dist/UNHEALTHY" ]] || exit 22 ;;
  */api/health/scanner) echo '{"status":"ok","scanner":"available"}' ;;
  */api/platform/config) echo '{"deploymentMode":"ON_PREMISES","tenancyMode":"SINGLE_TENANT","publicRegistrationEnabled":false,"initialSetupRequired":false}' ;;
  */runtime-config.json) echo '{"apiBaseUrl":"https://credito.example.test/api"}' ;;
  https://*/) cat "$app/frontend/current/index.html" ;;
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
for argument in "$@"; do
  case "$argument" in --file=*) echo dump > "${argument#--file=}" ;; esac
done
EOF
shim pg_restore <<'EOF'
#!/usr/bin/env bash
echo "pg_restore $*" >> "$CALLS"
EOF
shim npm <<'EOF'
#!/usr/bin/env bash
echo "npm $* @ ${PWD##*/}" >> "$CALLS"
case "$1 ${2:-}" in
  "ci "*) mkdir -p node_modules/dep ;;
  "run build")
    mkdir -p dist/algocredito-frontend
    printf '<html><link rel="stylesheet" href="styles-A.css"><app-root></app-root>%s</html>\n' \
      "$(cat src/marca 2>/dev/null)" > dist/algocredito-frontend/index.html ;;
esac
EOF
shim sudo <<'EOF'
#!/usr/bin/env bash
[[ "$1" == "-u" ]] && { echo "sudo -u $2" >> "$CALLS"; shift 2; }
exec "$@"
EOF
for name in flock chown id; do shim "$name" <<'EOF'
#!/usr/bin/env bash
exit 0
EOF
done
shim ss <<'EOF'
#!/usr/bin/env bash
echo "LISTEN 0 511 127.0.0.1:3000 0.0.0.0:*"
EOF
for name in clamdscan freshclam systemd-analyze openssl; do shim "$name" <<'EOF'
#!/usr/bin/env bash
echo "$(basename "$0") $*" >> "$CALLS"
EOF
done
shim stat <<'EOF'
#!/usr/bin/env bash
python3 -c 'import os,sys;print(format(os.stat(sys.argv[1]).st_mode & 0o777, "o"))' "${@: -1}"
EOF
shim du <<'EOF'
#!/usr/bin/env bash
for argument in "$@"; do [[ "$argument" == -* ]] || echo "1	$argument"; done
EOF
shim install <<'EOF'
#!/usr/bin/env bash
args=()
while (($#)); do
  case "$1" in -o|-g) shift 2 ;; *) args+=("$1"); shift ;; esac
done
exec /usr/bin/install "${args[@]}"
EOF

# --- Artifacts de prueba, con el empaquetador real. ---------------------------
# shellcheck source=/dev/null
source "$SCRIPTS/lib/artifact.sh"
# make_artifact COMPONENTE ID DIRECTORIO [ESQUEMA_MIN] [ESQUEMA_MAX] [JSON_EXTRA]
make_artifact() {
  local component="$1" id="$2" content="$3" schema="${4:-137}" maximum="${5:-${4:-137}}" extra="${6:-{\}}"
  local name="algocredito-$component-$id.tar.gz"
  python3 -c 'import json,sys
c,i,n,s,x,e=sys.argv[1:7]
m={"format":1,"component":c,"name":n,"releaseId":i,"version":i.split("-")[0],"sourceHash":"hash-"+i,
   "gitCommit":"a"*40,"gitDirty":False,"builtAt":"2026-09-25T00:00:00+00:00"}
if c in ("backend","database"): m["schemaVersion"]=int(s)
if c=="backend": m["minimumSchemaVersion"]=int(s); m["maximumSchemaVersion"]=int(x)
m.update(json.loads(e))
m={k:v for k,v in m.items() if v!="__borrar__"}
json.dump(m,open(sys.argv[7],"w"))' "$component" "$id" "$name" "$schema" "$maximum" "$extra" "$WORK/meta.json"
  app_artifact_pack "$component" "$content" "$WORK/meta.json" "$ARTS/$name"
  printf '%s' "$ARTS/$name"
}
frontend_artifact() {
  local id="$1" marker="$2" style="${3:-styles-A.css}" dir="$WORK/content-frontend-$1"
  rm -rf "$dir"; mkdir -p "$dir"
  printf '<html><link rel="stylesheet" href="%s"><app-root></app-root>%s</html>\n' "$style" "$marker" > "$dir/index.html"
  make_artifact frontend "$id" "$dir"
}
backend_artifact() {
  local id="$1" schema="${2:-137}" unhealthy="${3:-}" maximum="${4:-${2:-137}}" extra="${5:-{\}}" dir="$WORK/content-backend-$1"
  rm -rf "$dir"; mkdir -p "$dir/dist/core/config"
  echo "// servidor $id" > "$dir/dist/server.js"
  echo 'export {};' > "$dir/dist/core/config/environment.js"
  [[ -z "$unhealthy" ]] || echo 1 > "$dir/dist/UNHEALTHY"
  printf '{"name":"backend","version":"1.4.0","dependencies":{"dep":"1.0.0"}}\n' > "$dir/package.json"
  echo '{}' > "$dir/package-lock.json"
  printf '{"count":2,"permissions":["uno","%s"]}\n' "$id" > "$dir/.permissions.json"
  make_artifact backend "$id" "$dir" "$schema" "$maximum" "$extra"
}
database_artifact() {
  local id="$1" schema="$2" dir="$WORK/content-database-$1" version
  rm -rf "$dir"; mkdir -p "$dir"
  for version in $(seq 137 "$schema"); do echo "-- $version" > "$dir/algocredito_upgrade_${version}_x.sql"; done
  echo '{"baselineVersion":137,"artifact":"algocredito_baseline_v137.backup"}' > "$dir/algocredito_baseline.json"
  echo baseline > "$dir/algocredito_baseline_v137.backup"
  make_artifact database "$id" "$dir" "$schema"
}

# --- Instalación con el layout ANTERIOR. ------------------------------------
legacy_release() {
  local release="$APP/releases/$1"
  mkdir -p "$release/backend/dist/core/config" "$release/backend/node_modules/dep" \
    "$release/frontend" "$release/database"
  echo 'export {};' > "$release/backend/dist/core/config/environment.js"
  echo "// servidor $1" > "$release/backend/dist/server.js"
  printf '{"name":"backend","version":"1.3.0","dependencies":{"dep":"1.0.0"}}\n' > "$release/backend/package.json"
  printf '<html><link rel="stylesheet" href="styles-A.css"><app-root></app-root>%s</html>\n' "$1" \
    > "$release/frontend/index.html"
  echo '{"baselineVersion":137}' > "$release/database/algocredito_baseline.json"
  echo '-- 137' > "$release/database/algocredito_upgrade_137_x.sql"
  echo '{"count":1,"permissions":["uno"]}' > "$release/.permissions.json"
  printf '{"version":"%s","packageVersion":"1.3.0","schemaVersion":137}\n' "$1" > "$release/.release.json"
  touch "$release/.ready"
}
PROJECT="$WORK/project"
installation() {
  rm -rf "$PREFIX" "$PROJECT"; : > "$CALLS"
  mkdir -p "$APP/releases" "$APP/shared" "$PREFIX/var/lib/algocredito/tmp" "$PREFIX/var/lib/algocredito/files" \
    "$PREFIX/var/backups/algocredito" "$PREFIX/var/log/algocredito" \
    "$PREFIX/var/lib/algocredito-build/tmp" "$ETC" "$WORK/lock"
  legacy_release r0
  legacy_release r1
  ln -s "$APP/releases/r1" "$APP/current"
  ln -s "$APP/releases/r0" "$APP/previous"
  cat > "$ETC/algocredito.env" <<EOF
DATABASE_URL=postgresql://runtime@127.0.0.1/algocredito
PORT=3000
WEB_URL=https://credito.example.test
NODE_ENV=production
HOST=127.0.0.1
MALWARE_SCANNER=clamdscan
FILE_STORAGE_ROOT=$PREFIX/var/lib/algocredito/files
EXPECTED_SCHEMA_VERSION=137
SUBSCRIPTION_BILLING_AUTHORITY=LOCAL
BILLING_PROVIDER=NONE
DEPLOYMENT_MODE=ON_PREMISES
TENANCY_MODE=SINGLE_TENANT
EOF
  echo 'MIGRATION_DATABASE_URL=postgresql://migrator@127.0.0.1/algocredito' > "$ETC/migration.env"
  echo 'DATABASE_URL=postgresql://backup@127.0.0.1/algocredito' > "$ETC/backup.env"
  chmod 600 "$ETC/algocredito.env" "$ETC/migration.env"
  node -p 'process.versions.node.split(".")[0]' > "$ETC/node-major"
  echo 137 > "$DB_VERSION_FILE"
  # Árbol de fuentes para el modo sin artifact.
  mkdir -p "$PROJECT/frontend/src" "$PROJECT/backend" "$PROJECT/database" "$PROJECT/deployment"
  for component in backend frontend; do
    printf '{"name":"%s","version":"1.4.0"}\n' "$component" > "$PROJECT/$component/package.json"
    printf '{"version":"1.4.0","packages":{"":{"version":"1.4.0"}}}\n' > "$PROJECT/$component/package-lock.json"
  done
  echo 'fuente-1' > "$PROJECT/frontend/src/marca"
  echo '-- 137' > "$PROJECT/database/algocredito_upgrade_137_x.sql"
}
run() {
  local script="$1"; shift
  env PATH="$BIN:$PATH" APP_DEPLOY_SELFTEST=1 APP_SLUG=algocredito \
    APP_ROOT_PREFIX="$PREFIX" APP_INSTANCE_ANCHOR="$WORK/no-anchor" \
    APP_PROJECT_ROOT="$PROJECT" DEPLOY_LOCK="$WORK/lock/deploy.lock" \
    APP_API_HEALTH_INTERVAL=0 APP_API_HEALTH_ATTEMPTS=2 SHELL=/bin/bash CHROME_BIN=/bin/echo \
    bash "$SCRIPTS/$script" "$@" > "$WORK/out.log" 2>&1
}
must() { run "$@" || { cat "$WORK/out.log" >&2; fail "$* falló."; }; }
called() { grep -Eq "$1" "$CALLS"; }
not_called() { ! grep -Eq "$1" "$CALLS" || { grep -E "$1" "$CALLS" >&2; fail "$2"; }; }
current() { basename "$(readlink -f "$APP/$1/current")"; }
previous() { basename "$(readlink -f "$APP/$1/previous")"; }
tree_hash() { (cd "$1" && find . -type f -print0 | LC_ALL=C sort -z | xargs -0 sha256sum | sha256sum); }

# --- 1. Adopción + frontend independiente ------------------------------------
installation
legacy_before="$(tree_hash "$APP/releases/r1")"
FE2="$(frontend_artifact 1.4.0-fe2 v2)"
must deploy.sh frontend "$FE2"
[[ "$(current frontend)" == 1.4.0-fe2 ]] || fail "frontend/current no es el nuevo."
[[ "$(previous frontend)" == r1 ]] || fail "frontend/previous no es la release adoptada."
[[ "$(current backend)" == r1 && "$(previous backend)" == r0 ]] || fail "el backend adoptado no conserva current/previous."
[[ "$(readlink -f "$APP/current")" == "$APP/shared/legacy-current" ]] || fail "current no pasó a compatibilidad."
[[ -f "$APP/current/backend/dist/server.js" ]] || fail "current/backend ya no lleva al backend activo."
grep -q v2 "$APP/current/frontend/index.html" || fail "current/frontend no lleva al frontend activo."
[[ "$(tree_hash "$APP/releases/r1")" == "$legacy_before" ]] || fail "la adopción modificó la release anterior."
[[ -f "$APP/backend/releases/r1/.ready" && -f "$APP/backend/releases/r1/.release.json" ]] || fail "backend adoptado sin metadata."
not_called '^systemctl (restart|stop|start|daemon-reload)' "frontend reinició servicios."
not_called '^migrate|^pg_dump|^psql|^preflight|^npm' "frontend tocó PostgreSQL o compiló."
called '^systemctl reload nginx' || fail "frontend no recargó Nginx."
called '^curl https://credito.example.test/$' || fail "frontend no comprobó que Nginx lo sirve."
info "adopción del layout anterior sin tocarlo; frontend independiente del backend."

# --- 2. Backend independiente -------------------------------------------------
: > "$CALLS"
BE2="$(backend_artifact 1.4.0-be2)"
must deploy.sh backend "$BE2"
[[ "$(current backend)" == 1.4.0-be2 && "$(previous backend)" == r1 ]] || fail "backend/current no es el nuevo."
[[ "$(current frontend)" == 1.4.0-fe2 ]] || fail "desplegar backend cambió el frontend."
[[ -d "$APP/backend/releases/1.4.0-be2/node_modules/dep" ]] || fail "no se instalaron dependencias de producción."
grep -q 'npm ci --omit=dev --ignore-scripts' "$CALLS" || fail "no se usó npm ci --omit=dev."
grep -q '^sudo -u algocredito-build' "$CALLS" || fail "npm ci no corrió como usuario de compilación."
[[ -f "$APP/backend/releases/1.4.0-be2/.release.json" ]] || fail "backend sin .release.json."
called '^systemctl restart algocredito-api' || fail "backend no reinició el API."
not_called '^systemctl reload nginx' "backend recargó Nginx."
not_called '^migrate|^pg_dump' "backend migró o respaldó."
grep -q 'Permisos nuevos en este release' "$WORK/out.log" || fail "no se avisó de permisos nuevos."
info "backend: dependencias con npm ci --omit=dev, valida, activa, reinicia; frontend intacto."

# --- 3. Rollback independiente -----------------------------------------------
: > "$CALLS"
must rollback.sh frontend
[[ "$(current frontend)" == r1 && "$(current backend)" == 1.4.0-be2 ]] || fail "rollback frontend tocó el backend."
not_called '^systemctl restart' "rollback frontend reinició el API."
: > "$CALLS"
must rollback.sh backend
[[ "$(current backend)" == r1 && "$(current frontend)" == r1 ]] || fail "rollback backend incorrecto."
called '^systemctl restart algocredito-api' || fail "rollback backend no reinició."
not_called '^systemctl reload nginx' "rollback backend recargó Nginx."
must rollback.sh backend --target 1.4.0-be2
[[ "$(current backend)" == 1.4.0-be2 ]] || fail "rollback --target no activó el destino."
run rollback.sh database && fail "rollback database no se rechazó."
grep -q 'no tiene rollback' "$WORK/out.log" || fail "rollback database sin explicación."
info "rollback de frontend y de backend por separado; la base no tiene rollback."

# --- 4. Backend que falla tras activar: vuelve solo al anterior ----------------
: > "$CALLS"
BAD="$(backend_artifact 1.4.0-bad 137 unhealthy)"
run deploy.sh backend "$BAD" && fail "un backend sin salud terminó bien."
[[ "$(current backend)" == 1.4.0-be2 ]] || fail "no se recuperó el backend anterior."
grep -q 'se recuperó 1.4.0-be2' "$WORK/out.log" || { cat "$WORK/out.log" >&2; fail "no se informó la recuperación."; }
[[ "$(grep -c '^systemctl restart algocredito-api' "$CALLS")" -ge 2 ]] || fail "no se reinició tras recuperar."
[[ "$(grep '^curl' "$CALLS" | tail -1)" == "curl http://127.0.0.1:3000/api/health" ]] || fail "no se verificó la recuperación."
info "backend sin health check: vuelve al anterior, reinicia y verifica."

# --- 5. Frontend inválido: current no cambia ----------------------------------
: > "$CALLS"
INVALID="$(frontend_artifact 1.4.0-roto x sin-estilos.css)"
run deploy.sh frontend "$INVALID" && fail "un frontend inválido se desplegó."
[[ "$(current frontend)" == r1 ]] || fail "un frontend inválido cambió current."
[[ ! -e "$APP/frontend/releases/1.4.0-roto" ]] || fail "quedó un release de frontend inválido."
if ls -A "$APP/frontend/releases" | grep -q '^\.incoming'; then fail "quedó un .incoming a medias."; fi
not_called '^systemctl reload nginx' "se recargó Nginx con un frontend inválido."
info "frontend inválido rechazado antes de activar; current intacto."

# --- 6. Compatibilidad backend/esquema: se decide antes de instalar --------------
# Demasiado nuevo: necesita el 138 y la base está en el 137.
: > "$CALLS"
NEXT="$(backend_artifact 1.5.0-be3 138)"
run deploy.sh backend "$NEXT" && fail "se activó un backend que espera el esquema 138."
grep -q 'Backend incompatible: el backend necesita el esquema 138 y PostgreSQL está en 137' "$WORK/out.log" \
  || { cat "$WORK/out.log" >&2; fail "no se explicó la incompatibilidad."; }
grep -q 'deploy.sh database' "$WORK/out.log" && grep -q 'deploy.sh all' "$WORK/out.log" \
  || fail "no se pidió deploy.sh database o all."
[[ ! -e "$APP/backend/releases/1.5.0-be3" && "$(current backend)" == 1.4.0-be2 ]] || fail "backend incompatible instalado."
not_called '^migrate|^npm|^systemctl restart' "un backend incompatible migró, instaló o reinició."
called 'psql .*schema_migrations' || fail "no se consultó schema_migrations."
# Demasiado viejo: solo admite hasta el 136.
OLD="$(backend_artifact 1.2.0-viejo 136)"
run deploy.sh backend "$OLD" && fail "se activó un backend que solo admite el esquema 136."
grep -q 'el backend es demasiado antiguo' "$WORK/out.log" || fail "no se explicó que el backend es viejo."
[[ ! -e "$APP/backend/releases/1.2.0-viejo" && "$(current backend)" == 1.4.0-be2 ]] || fail "backend viejo instalado."
# Rango que incluye el esquema aplicado: compatible.
RANGE="$(backend_artifact 1.4.1-rango 136 "" 138)"
must deploy.sh backend "$RANGE"
grep -q "compatible: PostgreSQL en 137, backend admite 136–138" "$WORK/out.log" || { cat "$WORK/out.log" >&2; fail "un rango compatible no se aceptó."; }
must rollback.sh backend
[[ "$(current backend)" == 1.4.0-be2 ]] || fail "rollback tras el rango."
info "compatibilidad: backend demasiado nuevo o viejo rechazado antes de instalar; rango compatible aceptado."

# --- 6b. Manifest inválido ------------------------------------------------------------
for extra in '{"gitCommit":"__borrar__"}' '{"gitCommit":"no-es-un-commit"}' '{"builtAt":"ayer"}' \
    '{"minimumSchemaVersion":138,"maximumSchemaVersion":137}' '{"maximumSchemaVersion":"__borrar__"}' \
    '{"version":""}'; do
  BADMANIFEST="$(backend_artifact 1.4.9-manifest 137 "" 137 "$extra")"
  run deploy.sh backend "$BADMANIFEST" && fail "se aceptó un manifest inválido: $extra"
  grep -q 'Manifest inválido' "$WORK/out.log" || { cat "$WORK/out.log" >&2; fail "sin explicación del manifest inválido: $extra"; }
  [[ "$(current backend)" == 1.4.0-be2 && ! -e "$APP/backend/releases/1.4.9-manifest" ]] || fail "manifest inválido instalado."
  rm -f "$BADMANIFEST" "$BADMANIFEST.sha256"
done
info "manifest inválido (commit, fecha, rango, versión) rechazado."

# --- 7. Base: respaldo, migración y registro ------------------------------------
: > "$CALLS"
DB138="$(database_artifact v138-db1 138)"
must deploy.sh database "$DB138"
called '^pg_dump' || fail "database no respaldó."
dump_line="$(grep -n '^pg_dump' "$CALLS" | head -1 | cut -d: -f1)"
migrate_line="$(grep -n '^migrate [^-]' "$CALLS" | head -1 | cut -d: -f1)"
((dump_line < migrate_line)) || fail "migró antes de respaldar."
[[ "$(cat "$DB_VERSION_FILE")" == 138 ]] || fail "no se aplicó la migración."
[[ "$(basename "$(readlink -f "$APP/database/applied")")" == v138-db1 ]] || fail "database/applied no registra el artifact."
grep -q '"schemaVersion":138' "$APP/database/history.jsonl" || fail "sin historial de base."
grep -qx 'EXPECTED_SCHEMA_VERSION=138' "$ETC/algocredito.env" || fail "EXPECTED_SCHEMA_VERSION no siguió a la base."
[[ "$(current backend)" == 1.4.0-be2 && "$(current frontend)" == r1 ]] || fail "database cambió backend o frontend."
not_called '^systemctl restart' "database reinició el API sin ventana de mantenimiento."
must deploy.sh backend "$NEXT"
[[ "$(current backend)" == 1.5.0-be3 ]] || fail "tras migrar, el backend 138 no se activó."
info "database: respaldo, migración, EXPECTED y registro; después el backend 138 entra."

# --- 8. Retención ---------------------------------------------------------------
for n in 1 2 3 4 5 6 7; do
  run deploy.sh frontend "$(frontend_artifact "1.6.$n-ret" "r$n")" \
    || { cat "$WORK/out.log" >&2; fail "retención: deploy $n."; }
done
[[ "$(current frontend)" == 1.6.7-ret && "$(previous frontend)" == 1.6.6-ret ]] || fail "retención movió current/previous."
remaining="$(ls "$APP/frontend/releases" | grep -vc '\.json$')"
((remaining == 7)) || fail "con 5 por defecto deberían quedar current, previous y 5: quedan $remaining."
# Los dos más antiguos (la release adoptada y 1.4.0-fe2) se borran, con su metadata.
[[ ! -e "$APP/frontend/releases/r1" && ! -e "$APP/frontend/releases/1.4.0-fe2" \
   && ! -e "$APP/frontend/releases/1.4.0-fe2.json" ]] || fail "la retención no borró los más antiguos."
env PATH="$BIN:$PATH" APP_ROOT_PREFIX="$PREFIX" APP_SLUG=algocredito APP_INSTANCE_ANCHOR="$WORK/no-anchor" \
  APP_KEEP_RELEASES=1 bash -c 'source "$1/lib/identity.sh"; source "$1/lib/layout.sh"; app_layout_prune frontend' \
  _ "$SCRIPTS" >/dev/null
remaining="$(ls "$APP/frontend/releases" | grep -vc '\.json$')"
((remaining == 3)) || fail "con APP_KEEP_RELEASES=1 quedan $remaining (esperados current, previous y 1)."
[[ -d "$APP/frontend/releases/1.6.7-ret" && -d "$APP/frontend/releases/1.6.6-ret" ]] || fail "la poda borró current o previous."
info "retención: current y previous siempre, más los N más recientes (APP_KEEP_RELEASES)."

# --- 9. Sin artifact: se genera desde el árbol de fuentes -----------------------------
: > "$CALLS"
must deploy.sh frontend
grep -q 'npm run build @ frontend' "$CALLS" || fail "sin artifact no se compiló el frontend."
grep -q '^sudo -u algocredito-build' "$CALLS" || fail "la compilación no corrió como usuario de compilación."
grep -q 'fuente-1' "$APP/frontend/current/index.html" || fail "no se desplegó el frontend compilado."
ls "$PREFIX/var/lib/algocredito-build/artifacts/"algocredito-frontend-1.4.0-*.tar.gz.sha256 >/dev/null \
  || fail "el artifact generado no quedó con su .sha256."
: > "$CALLS"
must deploy.sh frontend
not_called 'npm run build' "un frontend sin cambios se recompiló."
grep -q 'Sin cambios en frontend' "$WORK/out.log" || fail "sin cambios no se reconoció."
info "sin artifact: build-artifact.sh como usuario de compilación, y NO_CHANGE si no cambió."

# --- 10. deployment ------------------------------------------------------------------
DEPLOY_CONTENT="$WORK/content-deployment"
rm -rf "$DEPLOY_CONTENT"; mkdir -p "$DEPLOY_CONTENT"
rsync -a --exclude tests/ "$REPO_ROOT/deployment/" "$DEPLOY_CONTENT/"
DEP="$(make_artifact deployment 1.4.0-dep1 "$DEPLOY_CONTENT")"
must deploy.sh deployment "$DEP"
[[ "$(current deployment)" == 1.4.0-dep1 ]] || fail "deployment/current no se movió."
LIB="$PREFIX/usr/local/lib/algocredito"
for installed in deploy.sh rollback.sh build-artifact.sh lib/layout.sh components/backend.sh platform/nginx.sh; do
  [[ -f "$LIB/$installed" ]] || fail "deployment no instaló $installed."
done
info "deployment: scripts operativos actualizados desde su artifact."

# --- 11. Suma o componente incorrectos ---------------------------------------------------
BROKEN="$(frontend_artifact 1.7.0-sum x)"
echo "0000000000000000000000000000000000000000000000000000000000000000  ${BROKEN##*/}" > "$BROKEN.sha256"
before="$(current frontend)"
run deploy.sh frontend "$BROKEN" && fail "se desplegó un artifact con suma incorrecta."
[[ "$(current frontend)" == "$before" ]] || fail "un artifact con suma incorrecta cambió current."
run deploy.sh backend "$FE2" && fail "se aceptó un artifact de frontend como backend."
info "suma o componente incorrectos: nada cambia."

# --- 12. Argumentos ----------------------------------------------------------------------
run deploy.sh frontend --maintenance-window && fail "frontend aceptó --maintenance-window."
run deploy.sh frontend backend && fail "se aceptaron dos componentes."
run deploy.sh all "$FE2" && fail "all aceptó un artifact."
run deploy.sh deployment && fail "deployment sin artifact."
run rollback.sh && fail "rollback sin componente."
info "argumentos inválidos rechazados."

# --- 12b. Instalación y rollback sobre el layout anterior -------------------------------
# La instalación (rol Ansible) construye una release compuesta y la activa con
# activate-release.sh, que ahora la importa al layout por componente.
installation
rm -f "$APP/current" "$APP/previous"
legacy_release install1
: > "$CALLS"
must activate-release.sh "$APP/releases/install1"
[[ "$(current backend)" == install1 && "$(current frontend)" == install1 ]] || fail "la instalación no activó backend y frontend."
[[ "$(basename "$(readlink -f "$APP/database/applied")")" == install1 ]] || fail "la instalación no registró la base."
[[ -f "$APP/current/backend/dist/server.js" && -f "$APP/current/frontend/index.html" ]] || fail "current de compatibilidad incompleto."
must activate-release.sh "$APP/releases/install1"
grep -q 'Release ya activo' "$WORK/out.log" || fail "activar dos veces no es idempotente."
# Un rollback como primera operación sobre el layout anterior también lo adopta.
installation
must rollback.sh backend
[[ "$(current backend)" == r0 && "$(current frontend)" == r1 ]] || fail "rollback sobre el layout anterior no adoptó y volvió atrás solo el backend."
info "instalación y rollback inicial: la release compuesta pasa al layout por componente."

# --- 12c. status, verify por componente, --plan y plataforma ---------------------------
installation
must deploy.sh frontend "$(frontend_artifact 2.0.0-fe-status status)"
must deploy.sh backend "$(backend_artifact 1.9.0-be-status 137)"
run status.sh || true
for section in FRONTEND BACKEND DATABASE BACKUPS PLATFORM; do
  grep -q "^$section" "$WORK/out.log" || { cat "$WORK/out.log" >&2; fail "status sin sección $section."; }
done
awk '/^FRONTEND/,/^BACKEND/' "$WORK/out.log" | grep -q 'release: *2.0.0-fe-status' || fail "status no muestra el frontend activo."
awk '/^BACKEND/,/^DATABASE/' "$WORK/out.log" | grep -q 'release: *1.9.0-be-status' || fail "status no muestra el backend activo."
awk '/^BACKEND/,/^DATABASE/' "$WORK/out.log" | grep -q 'anterior (rollback): *r1' || fail "status no muestra el backend anterior."
grep -q 'commit: *aaaaaaaaaaaa' "$WORK/out.log" || fail "status no muestra el commit."
grep -q 'Backend compatible con el esquema aplicado (137)' "$WORK/out.log" || fail "status no evalúa la compatibilidad."
grep -q 'esquema: *137' "$WORK/out.log" || fail "status no muestra el esquema."
info "status: frontend y backend con releases, commits y rollback distintos; base y plataforma."

: > "$CALLS"
APP_VERIFY_SELFTEST=1 must verify-installation.sh frontend
grep -q 'OK frontend' "$WORK/out.log" || fail "verify frontend no terminó."
not_called '^clamdscan|^psql|^systemctl' "verify frontend tocó ClamAV, PostgreSQL o servicios."
: > "$CALLS"
APP_VERIFY_SELFTEST=1 must verify-installation.sh backend
grep -q 'OK backend' "$WORK/out.log" || fail "verify backend no terminó."
not_called '^clamdscan' "verify backend corrió el EICAR de plataforma."
APP_VERIFY_SELFTEST=1 must verify-installation.sh database
grep -q 'OK base: esquema 137' "$WORK/out.log" || fail "verify database no terminó."
echo 140 > "$DB_VERSION_FILE"
APP_VERIFY_SELFTEST=1 run verify-installation.sh backend && fail "verify backend aceptó un esquema incompatible."
grep -q 'Backend incompatible con PostgreSQL' "$WORK/out.log" || fail "verify backend no explicó la incompatibilidad."
echo 137 > "$DB_VERSION_FILE"
APP_VERIFY_SELFTEST=1 run verify-installation.sh nada && fail "verify aceptó un alcance desconocido."
info "verify por componente: frontend, backend (con compatibilidad) y database por separado."

# --plan: nada cambia, nada se ejecuta.
snapshot() {
  (cd "$PREFIX" && find . -print0 | LC_ALL=C sort -z | xargs -0 stat -f '%N %p %z %m' 2>/dev/null) > "$WORK/snapshot.$1"
  sha256sum < "$WORK/snapshot.$1"
}
echo 'fuente-2' > "$PROJECT/frontend/src/marca"
before_plan="$(snapshot antes)"
: > "$CALLS"
must deploy.sh --plan
grep -Eq '^  Frontend: +YES' "$WORK/out.log" || { cat "$WORK/out.log" >&2; fail "--plan no detectó el frontend cambiado."; }
grep -Eq '^  Database: +NO' "$WORK/out.log" || fail "--plan pidió migrar sin migraciones nuevas."
grep -q -- '- build frontend' "$WORK/out.log" && grep -q -- '- deploy frontend' "$WORK/out.log" \
  && grep -q -- '- verify frontend' "$WORK/out.log" || fail "--plan no listó las acciones."
grep -Eq '^  Platform: +DESCONOCIDO' "$WORK/out.log" || fail "--plan sin huella de plataforma."
grep -q 'No se ha modificado nada' "$WORK/out.log" || fail "--plan no lo dice."
not_called '^npm|^migrate|^pg_dump|^systemctl|^nginx|^sudo' "--plan ejecutó algo."
must deploy.sh --plan backend "$NEXT"
grep -Eq '^  Backend: +BLOQUEADO' "$WORK/out.log" || { cat "$WORK/out.log" >&2; fail "--plan no bloqueó el backend incompatible."; }
grep -q 'deploy.sh database' "$WORK/out.log" || fail "--plan no indicó desplegar la base."
must deploy.sh --plan database "$DB138"
grep -Eq '^  Database: +YES .*137 → 138' "$WORK/out.log" || { cat "$WORK/out.log" >&2; fail "--plan no vio la migración pendiente."; }
[[ "$(snapshot despues)" == "$before_plan" ]] || { diff "$WORK/snapshot.antes" "$WORK/snapshot.despues" >&2; fail "--plan modificó la instalación."; }
not_called '^npm|^migrate|^pg_dump|^systemctl|^nginx|^sudo' "--plan ejecutó algo."
# Huella de plataforma registrada por install.sh: igual, NO; cambiada, YES.
bash -c 'source "$1/lib/identity.sh"; source "$1/lib/release.sh"; app_platform_record "$2" "$3"' \
  _ "$SCRIPTS" "$WORK" "$APP/shared/platform.json"
must deploy.sh --plan frontend
grep -Eq '^  Platform: +NO' "$WORK/out.log" || { cat "$WORK/out.log" >&2; fail "--plan no reconoció la plataforma aplicada."; }
mkdir -p "$WORK/nginx"; echo cambio > "$WORK/nginx/app.conf.j2"
must deploy.sh --plan frontend
grep -Eq '^  Platform: +YES' "$WORK/out.log" && grep -q 'install.sh --answers' "$WORK/out.log" \
  || fail "--plan no detectó un cambio de plataforma."
rm -rf "$WORK/nginx" "$APP/shared/platform.json"
info "--plan: detecta frontend, backend bloqueado, migraciones y plataforma sin modificar nada."

run deploy.sh platform && fail "deploy.sh platform se ejecutó."
grep -q 'install.sh --answers' "$WORK/out.log" || fail "deploy.sh platform no indicó install.sh."
info "plataforma: deploy.sh no la aplica; indica install.sh."

# --- 13. La plataforma queda fuera de deploy.sh -------------------------------------------
SCRIPTS_REAL="$REPO_ROOT/deployment/scripts"
for file in "$SCRIPTS_REAL/deploy.sh" "$SCRIPTS_REAL/rollback.sh" "$SCRIPTS_REAL"/components/*.sh "$SCRIPTS_REAL"/platform/*.sh; do
  code="$(grep -vE '^[[:space:]]*#' "$file")"
  for forbidden in 'ansible-playbook' 'apt-get' 'certbot ' 'freshclam' 'systemctl (enable|disable|mask)' \
      'systemctl (restart|reload|stop|start) (postgresql|clamav)'; do
    if grep -Eq "$forbidden" <<< "$code"; then
      fail "$(basename "$file") toca plataforma ($forbidden); eso es de install.sh."
    fi
  done
done
info "plataforma fuera de deploy.sh y rollback.sh."

echo "OK: artifacts y releases independientes de frontend y backend, rollback por componente, recuperación y adopción."
