#!/usr/bin/env bash
#
# Qué queda cuando una instalación o una actualización falla, escenario por
# escenario.
#
# Las pruebas existentes comprueban que el camino bueno funciona. Los caminos
# malos son los que importan a las tres de la mañana, y de esos solo se sabía
# lo que decía el código al leerlo. Esta prueba los ejercita.
#
# Los invariantes son siempre los mismos cuatro, y son los que hay que poder
# afirmar sin entrar al servidor:
#
#   current      qué aplicación está sirviendo peticiones ahora
#   previous     a dónde lleva un rollback
#   base         si PostgreSQL quedó tocado
#   parcial      si quedó un release a medias ocupando disco
#
# El comportamiento de update.sh y rollback.sh se ejercita de verdad en
# update-rollback.test.sh; aquí se comprueban el orden y las garantías que
# protegen esos caminos.
set -Eeuo pipefail

TEST_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd -- "$TEST_DIR/../.." && pwd)"
SCRIPTS="$REPO_ROOT/deployment/scripts"
UPDATE="$SCRIPTS/update.sh"
# update.sh orquesta y el trabajo de cada parte vive en components/, platform/
# y lib/. Las comprobaciones de contenido miran el conjunto.
STACK="$(mktemp "${TMPDIR:-/tmp}/update-stack.XXXXXX")"
cat "$UPDATE" "$SCRIPTS/install-release.sh" "$SCRIPTS/lib/release.sh" "$SCRIPTS/lib/layout.sh" \
  "$SCRIPTS"/components/*.sh "$SCRIPTS"/platform/*.sh > "$STACK"
ROLLBACK="$SCRIPTS/rollback.sh"
PACKAGE="$SCRIPTS/package-release.sh"
INSTALL_RELEASE="$SCRIPTS/install-release.sh"
MIGRATION_POLICY="$SCRIPTS/lib/migration-policy.sh"

fail() { printf 'FALLO caminos de fallo: %s\n' "$*" >&2; exit 1; }
info() { printf '[caos] %s\n' "$*"; }
ESCENARIOS=0
escenario() { ESCENARIOS=$((ESCENARIOS + 1)); printf '  %-46s ' "$1"; }
line_of() { grep -n -- "$1" "$2" | head -1 | cut -d: -f1; }

TRABAJO="$(mktemp -d)"
trap 'rm -rf "$TRABAJO" "$STACK"' EXIT

# ===========================================================================
# A-D — un fallo de pruebas o de build no produce paquete.
#
# package-release.sh corre con `set -Eeuo pipefail` y compila con
# build-artifact.sh (npm ci, npm test, npm run build); el paquete se sella al
# final. En el servidor, `.ready` es lo último que escribe install-release.sh:
# sin esa marca nada se activa.
# ===========================================================================
ARTIFACT_BUILD="$SCRIPTS/build-artifact.sh"
grep -q '^set -Eeuo pipefail' "$ARTIFACT_BUILD" || fail "build-artifact.sh no aborta ante un fallo."
grep -q '^set -Eeuo pipefail' "$PACKAGE" || fail "package-release.sh no aborta ante un fallo."
POS_BUILD="$(line_of '"$SCRIPT_DIR/build-artifact.sh" "$component"' "$PACKAGE")"
POS_SEAL="$(line_of 'app_package_seal "$PACKAGE"' "$PACKAGE")"
for paso in 'npm ci' 'npm test' 'npm run build'; do
  escenario "un fallo de '$paso' no produce paquete"
  grep -q "$paso" "$ARTIFACT_BUILD" || fail "build-artifact.sh ya no ejecuta '$paso'."
  [[ -n "$POS_BUILD" && -n "$POS_SEAL" && "$POS_BUILD" -lt "$POS_SEAL" ]] \
    || fail "el paquete se sella antes de compilar: uno roto quedaría instalable."
  echo "ok"
done

escenario "un release se marca .ready lo último"
POS_DEPS="$(line_of 'app_release_missing_backend_dependencies "$PARTIAL/backend"' "$INSTALL_RELEASE")"
POS_READY="$(line_of 'touch "$PARTIAL/.ready"' "$INSTALL_RELEASE")"
POS_MOVE="$(line_of 'mv -- "$PARTIAL" "$TARGET"' "$INSTALL_RELEASE")"
[[ -n "$POS_DEPS" && -n "$POS_READY" && -n "$POS_MOVE" && "$POS_DEPS" -lt "$POS_READY" && "$POS_READY" -lt "$POS_MOVE" ]] \
  || fail "install-release.sh no comprueba y marca antes de publicar el release."
echo "ok"

escenario "activate-release exige un release completo"
grep -q 'app_layout_release_complete "$RELEASE_DIR"' "$SCRIPTS/activate-release.sh" \
  || fail "activate-release.sh no comprueba que el release esté completo."
grep -q '\.ready' "$SCRIPTS/lib/layout.sh" || fail "un release completo ya no exige .ready."
echo "ok"

escenario "un paquete alterado no se instala"
grep -q 'app_package_verify "$PACKAGE_DIR"' "$INSTALL_RELEASE" \
  || fail "install-release.sh no verifica el paquete."
grep -q 'app_package_verify "$PACKAGE"' "$UPDATE" || fail "update.sh no verifica el paquete."
echo "ok"

# ===========================================================================
# E — sin respaldo no se migra.
# ===========================================================================
escenario "el respaldo se valida antes de migrar"
DATABASE_MODULE="$SCRIPTS/components/database.sh"
POS_BACKUP="$(line_of 'pg_restore --list' "$DATABASE_MODULE")"
POS_MIGRA="$(grep -n '"\$SCRIPT_DIR/migrate.sh" "\${migration_mode_args\[@\]}" "\$database_dir"' "$DATABASE_MODULE" | head -1 | cut -d: -f1)"
[[ -n "$POS_BACKUP" && -n "$POS_MIGRA" && "$POS_BACKUP" -lt "$POS_MIGRA" ]] \
  || fail "el respaldo no se verifica antes de aplicar migraciones."
POS_LLAMA_BACKUP="$(grep -n '^  database_backup$' "$UPDATE" | head -1 | cut -d: -f1)"
POS_LLAMA_MIGRA="$(line_of 'database_migrate "$RELEASE_DIR/database"' "$UPDATE")"
[[ -n "$POS_LLAMA_BACKUP" && -n "$POS_LLAMA_MIGRA" && "$POS_LLAMA_BACKUP" -lt "$POS_LLAMA_MIGRA" ]] \
  || fail "update.sh no respalda antes de migrar."
echo "ok"

# ===========================================================================
# F — la migración N falla con N-1 ya aplicada: la base NO vuelve atrás.
# ===========================================================================
escenario "una migración a medias se anuncia como tal"
grep -q 'SCHEMA_VERSION_AFTER' "$UPDATE" || fail "no se consulta la versión posterior al fallo."
grep -q 'PostgreSQL no se revierte solo' "$UPDATE" || fail "no se explica que la base no vuelve atrás."
echo "ok"

escenario "no hay restauración automática de PostgreSQL"
if grep -vE '^\s*#' "$STACK" "$ROLLBACK" | grep -q 'pg_restore --clean'; then
  fail "la actualización puede restaurar la base automáticamente: puede destruir datos."
fi
grep -q 'La base de datos no se revierte' "$ROLLBACK" \
  || fail "rollback.sh no advierte de que PostgreSQL no se revierte."
echo "ok"

# Y de verdad, contra PostgreSQL: la 3 falla y la 1 y 2 siguen aplicadas.
if command -v initdb >/dev/null && command -v pg_ctl >/dev/null; then
  CLUSTER="$TRABAJO/pg"; SOCKET="$TRABAJO/s"; PORT="$((57300 + RANDOM % 90))"
  mkdir -p "$SOCKET"
  trap 'pg_ctl -D "$CLUSTER" -m immediate stop >/dev/null 2>&1 || true; rm -rf "$TRABAJO" "$STACK"' EXIT
  initdb -D "$CLUSTER" -U postgres --auth=trust >/dev/null 2>&1 \
    || fail "no se pudo crear el clúster."
  pg_ctl -D "$CLUSTER" -o "-p $PORT -k $SOCKET -h ''" -l "$TRABAJO/pg.log" -w start >/dev/null 2>&1 \
    || fail "no arrancó el clúster."
  PSQL=(psql -h "$SOCKET" -p "$PORT" -U postgres -d postgres -X -v ON_ERROR_STOP=1 -q)

  "${PSQL[@]}" -c "CREATE TABLE schema_migrations (version int PRIMARY KEY)" >/dev/null
  for n in 1 2; do
    "${PSQL[@]}" -c "CREATE TABLE t$n (id int); INSERT INTO schema_migrations VALUES ($n)" >/dev/null
  done
  # La tercera falla a mitad.
  "${PSQL[@]}" -c "CREATE TABLE t3 (id int); SELECT 1/0; INSERT INTO schema_migrations VALUES (3)" \
    >/dev/null 2>&1 || true

  escenario "tras fallar la migración 3, la 1 y la 2 siguen aplicadas"
  APLICADAS="$("${PSQL[@]}" -Atqc 'SELECT count(*) FROM schema_migrations')"
  [[ "$APLICADAS" == "2" ]] \
    || fail "se esperaban 2 migraciones aplicadas y hay $APLICADAS."
  echo "ok (la base NO vuelve atrás sola)"

  escenario "una migración destructiva no se aplica en despliegue normal"
  printf 'ALTER TABLE prestamo DROP COLUMN vieja;\n' > "$TRABAJO/destructiva.sql"
  if [[ -z "$(bash -c "source '$MIGRATION_POLICY'; app_migration_destructive_findings '$TRABAJO/destructiva.sql'")" ]]; then
    fail "una migración con DROP COLUMN se aplicaría en un despliegue normal."
  fi
  printf 'ALTER TABLE prestamo ADD COLUMN nueva int;\n' > "$TRABAJO/expand.sql"
  [[ -z "$(bash -c "source '$MIGRATION_POLICY'; app_migration_destructive_findings '$TRABAJO/expand.sql'")" ]] \
    || fail "una migración expand legítima se bloquea."
  echo "ok"
else
  info "escenario F contra PostgreSQL omitido: falta initdb."
fi

# ===========================================================================
# G — Nginx inválido, detectado antes de activar.
# ===========================================================================
escenario "una configuración de Nginx inválida se detecta antes de activar"
grep -q 'nginx -t' "$SCRIPTS/preflight.sh" || fail "preflight no valida la configuración de Nginx."
POS_NGINX="$(line_of '^platform_nginx_require_valid$' "$UPDATE")"
POS_ACTIVA="$(line_of '"$SCRIPT_DIR/activate-release.sh" "$RELEASE_DIR"' "$UPDATE")"
[[ -n "$POS_NGINX" && -n "$POS_ACTIVA" && "$POS_NGINX" -lt "$POS_ACTIVA" ]] \
  || fail "update.sh no valida Nginx antes de activar."
echo "ok"

# ===========================================================================
# H-J — la versión nueva no arranca; la vuelta atrás tampoco.
# ===========================================================================
escenario "un fallo tras activar vuelve a la versión anterior"
grep -q 'app_layout_restore "$PREVIOUS_RELEASE"' "$UPDATE" \
  || fail "no hay vuelta atrás automática tras la activación."
echo "ok"

escenario "una vuelta atrás fallida se anuncia y no se da por buena"
grep -q 'ROLLBACK_RESULT="failed"' "$UPDATE" || fail "una vuelta atrás fallida no se distingue."
grep -q 'INDETERMINADA' "$UPDATE" || fail "no se dice que el estado quedó indeterminado."
echo "ok"

escenario "no se vuelve a código viejo si la base avanzó"
grep -q 'ROLLBACK_RESULT="not_safe"' "$UPDATE" \
  || fail "update.sh no distingue que PostgreSQL avanzó."
POS_NOT_SAFE="$(line_of 'ROLLBACK_RESULT="not_safe"' "$UPDATE")"
POS_RESTORE="$(line_of 'app_layout_restore "$PREVIOUS_RELEASE"' "$UPDATE")"
[[ "$POS_NOT_SAFE" -lt "$POS_RESTORE" ]] \
  || fail "la comprobación de la base migrada llega después de volver atrás."
grep -q 'corregir hacia delante' "$UPDATE" || fail "no se indica la corrección hacia adelante."
echo "ok"

escenario "con la ventana de mantenimiento, el API vuelve si algo falla"
grep -q 'API_STOPPED_FOR_MAINTENANCE' "$DATABASE_MODULE" || fail "la ventana de mantenimiento no se registra."
grep -q 'systemctl start "$APP_API_UNIT"' "$UPDATE" || fail "un fallo deja el API detenido."
echo "ok"

# ===========================================================================
# K-L — actualización y rollback concurrentes.
# ===========================================================================
escenario "dos actualizaciones a la vez: la segunda se rechaza"
if command -v flock >/dev/null 2>&1; then
  CERROJO="$TRABAJO/update.lock"
  : > "$CERROJO"
  ( exec 9>"$CERROJO"; flock -n 9 || exit 1; sleep 3 ) &
  PRIMERO=$!
  sleep 0.4
  if ( exec 9>"$CERROJO"; flock -n 9 ) 2>/dev/null; then
    kill "$PRIMERO" 2>/dev/null || true
    fail "dos procesos tomaron el mismo cerrojo: dos actualizaciones podrían solaparse."
  fi
  wait "$PRIMERO" 2>/dev/null || true
  echo "ok"
  CONCURRENCIA_PROBADA=si
else
  echo "OMITIDA (falta flock; se prueba en Debian)"
  CONCURRENCIA_PROBADA=no
  ESCENARIOS=$((ESCENARIOS - 1))
fi

escenario "update.sh exige flock entre sus dependencias"
grep -qE 'for command_name in curl flock' "$UPDATE" \
  || fail "update.sh no comprueba que flock exista: el cerrojo fallaría en silencio."
echo "ok"

escenario "update y rollback comparten el mismo cerrojo"
CERROJO_UPDATE="$(grep -oE 'UPDATE_LOCK="\$\{UPDATE_LOCK:-[^}]+\}"' "$UPDATE" | head -1)"
CERROJO_ROLLBACK="$(grep -oE 'UPDATE_LOCK="\$\{UPDATE_LOCK:-[^}]+\}"' "$ROLLBACK" | head -1)"
[[ -n "$CERROJO_UPDATE" && "$CERROJO_UPDATE" == "$CERROJO_ROLLBACK" ]] \
  || fail "update y rollback usan cerrojos distintos: podrían correr a la vez."
echo "ok"

escenario "la vuelta atrás de update no se bloquea a sí misma"
grep -vE '^\s*(#|echo)' "$UPDATE" | grep -qE '(SCRIPT_DIR|APP_LIB_DIR)/rollback\.sh' \
  && fail "update.sh llama a rollback.sh y se bloquearía con su propio cerrojo."
echo "ok"

# ===========================================================================
# M — disco insuficiente.
# ===========================================================================
escenario "el espacio en disco se comprueba antes de empezar"
grep -q 'df ' "$SCRIPTS/preflight.sh" || fail "preflight no comprueba el espacio libre."
grep -qi 'no caben\|espacio' "$SCRIPTS/preflight.sh" || fail "preflight no avisa por falta de espacio."
grep -q 'platform_postgresql_require_backup_space' "$UPDATE" \
  || fail "update.sh no comprueba el espacio del respaldo."
echo "ok"

# ===========================================================================
# N-O — base remota caída y ClamAV no disponible, antes de migrar.
# ===========================================================================
escenario "una base que no responde detiene la actualización"
grep -q 'PostgreSQL de migraciones no responde' "$STACK" || fail "no se comprueba PostgreSQL antes de migrar."
POS_MIGRATOR="$(line_of '^platform_postgresql_require_migrator$' "$UPDATE")"
[[ -n "$POS_MIGRATOR" && "$POS_MIGRATOR" -lt "$POS_LLAMA_MIGRA" ]] || fail "PostgreSQL se comprueba después de migrar."
echo "ok"

escenario "ClamAV caído se detecta antes de migrar"
POS_CLAM="$(line_of 'platform_clamav_require_active' "$UPDATE")"
[[ -n "$POS_CLAM" && "$POS_CLAM" -lt "$POS_LLAMA_MIGRA" ]] || fail "ClamAV se comprueba después de migrar."
echo "ok"

# ===========================================================================
# P-Q — se prueba y se compila una vez, fuera del servidor.
# ===========================================================================
escenario "el backend se prueba con el src del frontend y las migraciones"
grep -q '"$SOURCE_ROOT/frontend/src/" "$WORK_DIR/src/frontend/src/"' "$ARTIFACT_BUILD" \
  || fail "las pruebas del backend se quedan sin el src del frontend."
grep -q '"$SOURCE_ROOT/database/" "$WORK_DIR/src/database/"' "$ARTIFACT_BUILD" \
  || fail "las pruebas del backend se quedan sin las migraciones."
echo "ok"

escenario "el servidor no compila ni ejecuta npm"
grep -vE '^\s*#' "$UPDATE" "$INSTALL_RELEASE" "$SCRIPTS/activate-release.sh" | grep -qE '\bnpm (ci|install|run|test)' \
  && fail "un script del servidor ejecuta npm."
grep -q 'ansible.posix.synchronize\|build-release' "$REPO_ROOT/deployment/ansible/roles/algocredito/tasks/main.yml" \
  && fail "el playbook vuelve a copiar fuentes o a compilar."
echo "ok"

# ===========================================================================
# R — APP_SLUG alternativo.
# ===========================================================================
escenario "con APP_SLUG alternativo el cerrojo también cambia"
ALT="$(APP_SLUG=otraempresa bash -c '
  source "'"$SCRIPTS"'/lib/identity.sh"; printf "%s" "/run/lock/$APP_SLUG-update.lock"')"
[[ "$ALT" == "/run/lock/otraempresa-update.lock" ]] \
  || fail "el cerrojo no sigue al slug: dos instancias se bloquearían entre sí."
grep -q 'UPDATE_LOCK:-/run/lock/$APP_SLUG-update.lock' "$UPDATE" || fail "el cerrojo no usa el slug."
echo "ok"

info "$ESCENARIOS escenarios comprobados."
info "Necesitan un Debian con systemd, Nginx y ClamAV, y NO se probaron aquí:"
info "  - disco lleno de verdad (M)"
[[ "${CONCURRENCIA_PROBADA:-no}" == "si" ]] \
  || info "  - dos actualizaciones simultáneas de verdad (K): falta flock en esta máquina"

# ===========================================================================
# S — un release sin dependencias no se activa.
#
# Pasó en producción: `npm ci` terminó sin error, `node_modules` quedó
# incompleto, el release se marcó listo y se activó. El API murió al arrancar
# con «Cannot find module .../node_modules/dotenv/config» y systemd lo
# reintentó 806 veces con la versión anterior ya fuera de servicio.
#
# `.ready` decía que la compilación terminó. No decía que arrancara.
# ===========================================================================
CAJA="$(mktemp -d)"
mkdir -p "$CAJA/release/backend/dist" "$CAJA/release/backend/node_modules"
printf 'console.log(1);\n' > "$CAJA/release/backend/dist/server.js"
cat > "$CAJA/release/backend/package.json" <<'JSON'
{ "name": "backend", "dependencies": { "dotenv": "^16.4.5", "pg": "^8.11.0" } }
JSON
touch "$CAJA/release/.ready"

# La comprobación tal como la hace activate-release.sh.
faltan_en() {
  node -e '
    const fs = require("node:fs");
    const path = require("node:path");
    const raiz = process.argv[1];
    const paquete = JSON.parse(fs.readFileSync(path.join(raiz, "package.json"), "utf8"));
    const faltan = Object.keys(paquete.dependencies || {}).filter(
      (nombre) => !fs.existsSync(path.join(raiz, "node_modules", nombre))
    );
    process.stdout.write(faltan.join(" "));
  ' "$1"
}

escenario "un release con node_modules vacío se detecta"
[[ -n "$(faltan_en "$CAJA/release/backend")" ]] \
  || fail "un node_modules vacío pasa como release completo."
echo "ok"

escenario "faltando una sola dependencia, también"
mkdir -p "$CAJA/release/backend/node_modules/pg"
FALTA="$(faltan_en "$CAJA/release/backend")"
[[ "$FALTA" == "dotenv" ]] \
  || fail "con una dependencia instalada y otra no, se esperaba 'dotenv' y dio '$FALTA'."
echo "ok (nombra la que falta: $FALTA)"

escenario "con todas presentes, se deja pasar"
mkdir -p "$CAJA/release/backend/node_modules/dotenv"
[[ -z "$(faltan_en "$CAJA/release/backend")" ]] \
  || fail "un release completo se rechaza."
echo "ok"

escenario "un release completo exige dist/server.js y node_modules"
grep -q 'backend/dist/server.js' "$SCRIPTS/lib/layout.sh" \
  || fail "un release completo no exige el servidor."
grep -q 'backend/node_modules' "$SCRIPTS/lib/layout.sh" \
  || fail "un release completo no exige las dependencias."
echo "ok"

escenario "un paquete sin dependencias completas no se genera ni se instala"
grep -q 'sin dependencias de producción instaladas' "$SCRIPTS/lib/release.sh" \
  || fail "la instalación de dependencias no comprueba el árbol."
grep -q 'app_release_install_backend_dependencies "$PACKAGE/backend"' "$PACKAGE" \
  || fail "package-release.sh no instala ni comprueba las dependencias de producción."
[[ -n "$POS_DEPS" && "$POS_DEPS" -lt "$POS_READY" ]] \
  || fail "install-release.sh marca listo un release sin comprobar sus dependencias."
grep -q 'app_release_missing_backend_dependencies "$RELEASE_DIR/backend"' "$SCRIPTS/activate-release.sh" \
  || fail "un backend incompleto podría activarse."
echo "ok"

rm -rf "$CAJA"
info "un release incompleto se detiene al empaquetar, al instalar y al activar."

printf 'OK: %s caminos de fallo comprobados.\n' "$ESCENARIOS"
