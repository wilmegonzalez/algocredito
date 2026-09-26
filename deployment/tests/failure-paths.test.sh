#!/usr/bin/env bash
#
# Qué queda cuando el despliegue falla, escenario por escenario.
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
# Lo que no se puede simular aquí se comprueba estructuralmente y se dice cuál
# es: levantar systemd, Nginx y ClamAV de verdad necesita un Debian.
set -Eeuo pipefail

TEST_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd -- "$TEST_DIR/../.." && pwd)"
SCRIPTS="$REPO_ROOT/deployment/scripts"
DEPLOY_SCRIPT="$SCRIPTS/deploy.sh"
# deploy.sh orquesta y el trabajo de cada parte vive en components/, platform/
# y lib/release.sh. Las comprobaciones de contenido miran el conjunto, con
# deploy.sh primero para que las de orden sigan leyendo el orquestador.
DEPLOY="$(mktemp "${TMPDIR:-/tmp}/deploy-stack.XXXXXX")"
cat "$DEPLOY_SCRIPT" "$SCRIPTS/lib/release.sh" "$SCRIPTS"/components/*.sh "$SCRIPTS"/platform/*.sh > "$DEPLOY"
ROLLBACK="$SCRIPTS/rollback.sh"
BUILD="$SCRIPTS/build-release.sh"
MIGRATE="$SCRIPTS/migrate.sh"
MIGRATION_POLICY="$SCRIPTS/lib/migration-policy.sh"

fail() { printf 'FALLO caminos de fallo: %s\n' "$*" >&2; exit 1; }
info() { printf '[caos] %s\n' "$*"; }
ESCENARIOS=0
escenario() { ESCENARIOS=$((ESCENARIOS + 1)); printf '  %-46s ' "$1"; }

TRABAJO="$(mktemp -d)"
trap 'rm -rf "$TRABAJO" "$DEPLOY"' EXIT

# ===========================================================================
# A-D — un paso del build que falla no deja release activable.
#
# `build-release.sh` corre con `set -Eeuo pipefail`, así que npm ci, npm test y
# npm run build abortan el script. Lo que importa es que `.ready` se escribe al
# final: sin esa marca, activate-release.sh no toca el symlink. Un release a
# medias no se puede activar por accidente.
# ===========================================================================
POS_READY="$(grep -n 'touch "\$RELEASE_DIR/.ready"' "$BUILD" | cut -d: -f1)"
[[ -n "$POS_READY" ]] || fail "build-release.sh ya no escribe la marca .ready."

# npm ci, npm test y npm run build viven en build-artifact.sh (set -e), que
# build-release.sh invoca con pipefail antes de escribir .ready.
ARTIFACT_BUILD="$SCRIPTS/build-artifact.sh"
grep -q '^set -Eeuo pipefail' "$ARTIFACT_BUILD" || fail "build-artifact.sh no aborta ante un fallo."
grep -q '^set -Eeuo pipefail' "$BUILD" || fail "build-release.sh no aborta ante un fallo."
POS_ARTIFACT="$(grep -n '"$SCRIPTS/build-artifact.sh"' "$BUILD" | head -1 | cut -d: -f1)"
for paso in 'npm ci' 'npm test' 'npm run build'; do
  escenario "un fallo de '$paso' no marca el release listo"
  grep -q "$paso" "$ARTIFACT_BUILD" || fail "build-artifact.sh ya no ejecuta '$paso'."
  [[ -n "$POS_ARTIFACT" && "$POS_ARTIFACT" -lt "$POS_READY" ]] \
    || fail "la compilación corre después de .ready: un release roto quedaría activable."
  echo "ok"
done

escenario "activate-release exige la marca .ready"
grep -q '\.ready' "$SCRIPTS/activate-release.sh" \
  || fail "activate-release.sh no comprueba .ready."
echo "ok"

# ===========================================================================
# E — sin respaldo no se migra.
# ===========================================================================
escenario "el respaldo se valida antes de migrar"
# El respaldo y la migración viven en components/database.sh; deploy.sh llama
# a uno y después al otro.
DATABASE_MODULE="$SCRIPTS/components/database.sh"
POS_BACKUP="$(grep -n 'pg_restore --list' "$DATABASE_MODULE" | head -1 | cut -d: -f1)"
POS_MIGRA="$(grep -n '"\$SCRIPT_DIR/migrate.sh" "\${migration_mode_args\[@\]}" "\$database_dir"' "$DATABASE_MODULE" | head -1 | cut -d: -f1)"
[[ -n "$POS_BACKUP" && -n "$POS_MIGRA" && "$POS_BACKUP" -lt "$POS_MIGRA" ]] \
  || fail "el respaldo no se verifica antes de aplicar migraciones."
POS_LLAMA_BACKUP="$(grep -n '^  database_backup$' "$DEPLOY" | head -1 | cut -d: -f1)"
POS_LLAMA_MIGRA="$(grep -n '^  database_migrate "$directory"$' "$DEPLOY" | head -1 | cut -d: -f1)"
[[ -n "$POS_LLAMA_BACKUP" && -n "$POS_LLAMA_MIGRA" && "$POS_LLAMA_BACKUP" -lt "$POS_LLAMA_MIGRA" ]] \
  || fail "deploy.sh no respalda antes de migrar."
echo "ok"

# ===========================================================================
# F — la migración N falla con N-1 ya aplicada.
#
# Este es el escenario que más se malinterpreta: la base **no** vuelve atrás.
# Lo que se comprueba es que el mensaje lo diga y que no exista ninguna
# restauración automática.
# ===========================================================================
escenario "una migración a medias se anuncia como tal"
grep -q 'SCHEMA_VERSION_AFTER_FAILURE' "$DEPLOY" \
  || fail "no se consulta versión posterior al fallo."
grep -q 'Consulta el resumen root-only de migrate.sh' "$DEPLOY" \
  || fail "no se remite al resumen verificable de migrate.sh."
echo "ok"

escenario "no hay restauración automática de PostgreSQL"
if grep -vE '^\s*#' "$DEPLOY" | grep -q 'pg_restore --clean'; then
  fail "deploy.sh puede restaurar la base automáticamente: puede destruir datos."
fi
grep -q 'PostgreSQL no fue revertido' "$ROLLBACK" \
  || fail "rollback.sh no advierte de que PostgreSQL no se revierte."
echo "ok"

# Y de verdad, contra PostgreSQL: la 3 falla y la 1 y 2 siguen aplicadas.
if command -v initdb >/dev/null && command -v pg_ctl >/dev/null; then
  CLUSTER="$TRABAJO/pg"; SOCKET="$TRABAJO/s"; PORT="$((57300 + RANDOM % 90))"
  mkdir -p "$SOCKET"
  trap 'pg_ctl -D "$CLUSTER" -m immediate stop >/dev/null 2>&1 || true; rm -rf "$TRABAJO" "$DEPLOY"' EXIT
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
grep -q 'nginx -t' "$SCRIPTS/preflight.sh" \
  || fail "preflight no valida la configuración de Nginx."
echo "ok"

# ===========================================================================
# H-J — la API nueva no arranca; el rollback tampoco.
# ===========================================================================
escenario "un fallo tras activar dispara el rollback automático"
grep -q 'El backend nuevo no superó el health check. Volviendo al anterior' "$DEPLOY" \
  || fail "no hay rollback automático tras la activación."
grep -q 'El frontend nuevo no quedó servido. Volviendo al anterior' "$DEPLOY" \
  || fail "un frontend que no se sirve no vuelve al anterior."
echo "ok"

escenario "un rollback fallido se anuncia y no se da por bueno"
grep -q 'failed_manual_intervention' "$DEPLOY" \
  || fail "un rollback fallido no se distingue de uno correcto."
grep -q 'INDETERMINADO' "$DEPLOY" \
  || fail "no se dice que el estado de la aplicación quedó indeterminado."
echo "ok"

escenario "maintenance no restaura código viejo si la base avanzó"
grep -q 'database_advanced_fix_forward_required' "$DEPLOY" \
  || fail "maintenance no distingue que PostgreSQL avanzó."
grep -q 'DATABASE_ADVANCED.*!=.*true' "$DEPLOY" \
  || fail "el rollback anterior no queda bloqueado después de un cambio destructivo."
grep -q 'Corrige hacia' "$DEPLOY" \
  || fail "no se indica la estrategia segura de corrección hacia adelante."
echo "ok"

# ===========================================================================
# K-L — despliegue y rollback concurrentes.
# ===========================================================================
escenario "dos despliegues a la vez: el segundo se rechaza"
if command -v flock >/dev/null 2>&1; then
  CERROJO="$TRABAJO/deploy.lock"
  : > "$CERROJO"
  (
    exec 9>"$CERROJO"
    flock -n 9 || exit 1
    sleep 3
  ) &
  PRIMERO=$!
  sleep 0.4
  if ( exec 9>"$CERROJO"; flock -n 9 ) 2>/dev/null; then
    kill "$PRIMERO" 2>/dev/null || true
    fail "dos procesos tomaron el mismo cerrojo: dos despliegues podrían solaparse."
  fi
  wait "$PRIMERO" 2>/dev/null || true
  echo "ok"
  CONCURRENCIA_PROBADA=si
else
  # macOS no trae flock. Decirlo importa: sin esto la prueba imprimía «ok»
  # habiendo fallado el comando, que es peor que no probar nada.
  echo "OMITIDA (falta flock; se prueba en Debian)"
  CONCURRENCIA_PROBADA=no
  ESCENARIOS=$((ESCENARIOS - 1))
fi

escenario "deploy.sh exige flock entre sus dependencias"
grep -qE '^\s*curl df du flock' "$DEPLOY" \
  || fail "deploy.sh no comprueba que flock exista: el cerrojo fallaría en silencio."
echo "ok"

escenario "deploy y rollback comparten el mismo cerrojo"
CERROJO_DEPLOY="$(grep -oE 'DEPLOY_LOCK="\$\{DEPLOY_LOCK:-[^}]+\}"' "$DEPLOY" | head -1)"
CERROJO_ROLLBACK="$(grep -oE 'DEPLOY_LOCK="\$\{DEPLOY_LOCK:-[^}]+\}"' "$ROLLBACK" | head -1)"
[[ -n "$CERROJO_DEPLOY" && "$CERROJO_DEPLOY" == "$CERROJO_ROLLBACK" ]] \
  || fail "deploy y rollback usan cerrojos distintos: podrían correr a la vez."
echo "ok"

escenario "el rollback que dispara deploy no se bloquea a sí mismo"
grep -q 'APP_DEPLOY_LOCK_HELD' "$ROLLBACK" \
  || fail "el rollback automático se bloquearía con el cerrojo del propio deploy."
echo "ok"

# ===========================================================================
# M — disco insuficiente.
# ===========================================================================
escenario "el espacio en disco se comprueba antes de empezar"
grep -q 'df ' "$SCRIPTS/preflight.sh" \
  || fail "preflight no comprueba el espacio libre."
grep -qi 'no caben\|espacio' "$SCRIPTS/preflight.sh" \
  || fail "preflight no avisa por falta de espacio."
echo "ok"

# ===========================================================================
# N-O — base remota caída y ClamAV no disponible.
# ===========================================================================
escenario "una base que no responde detiene el despliegue"
grep -q 'PostgreSQL de migraciones no responde' "$DEPLOY" \
  || fail "no se comprueba que PostgreSQL responda antes de migrar."
echo "ok"

escenario "ClamAV caído se detecta antes de migrar"
POS_CLAM="$(grep -n 'platform_clamav_require_scanner_health$' "$DEPLOY_SCRIPT" | head -1 | cut -d: -f1)"
POS_MIGRA="$(grep -n '^  database_migrate "$directory"$' "$DEPLOY_SCRIPT" | head -1 | cut -d: -f1)"
[[ -n "$POS_CLAM" && -n "$POS_MIGRA" && "$POS_CLAM" -lt "$POS_MIGRA" ]] \
  || fail "el estado de ClamAV se comprueba después de migrar."
echo "ok"

# ===========================================================================
# P-Q — reutilización de frontend y base.
# ===========================================================================
escenario "el backend se prueba con el src del frontend y las migraciones"
grep -q '"$SOURCE_ROOT/frontend/src/" "$WORK_DIR/src/frontend/src/"' "$SCRIPTS/build-artifact.sh" \
  || fail "las pruebas del backend se quedan sin el src del frontend."
grep -q '"$SOURCE_ROOT/database/" "$WORK_DIR/src/database/"' "$SCRIPTS/build-artifact.sh" \
  || fail "las pruebas del backend se quedan sin las migraciones."
echo "ok"

escenario "desplegar un componente no reconstruye el otro"
grep -q 'deploy_component "$TARGET" "$ARTIFACT"' "$DEPLOY_SCRIPT" \
  || fail "un artifact no se despliega solo."
echo "ok"

# ===========================================================================
# R — APP_SLUG alternativo.
# ===========================================================================
escenario "con APP_SLUG alternativo el cerrojo también cambia"
ALT="$(APP_SLUG=algocredito bash -c '
  source "'"$SCRIPTS"'/lib/identity.sh"; printf "%s" "/run/lock/$APP_SLUG-deploy.lock"')"
[[ "$ALT" == "/run/lock/algocredito-deploy.lock" ]] \
  || fail "el cerrojo no sigue al slug: dos instancias se bloquearían entre sí."
echo "ok"

# ===========================================================================
# Lo que aquí no se puede probar. Se dice, no se calla.
# ===========================================================================
info "$ESCENARIOS escenarios comprobados."
info "Necesitan un Debian con systemd, Nginx y ClamAV, y NO se probaron aquí:"
info "  - que la API nueva no arranque de verdad (H)"
info "  - que el rollback objetivo tampoco arranque (J)"
info "  - disco lleno de verdad (M)"
[[ "${CONCURRENCIA_PROBADA:-no}" == "si" ]] \
  || info "  - dos despliegues simultáneos de verdad (K): falta flock en esta máquina"
info "  Los comandos para ejercitarlos están en deployment/README.md."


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

escenario "activate-release exige dist/server.js y node_modules"
grep -q 'backend/dist/server.js' "$SCRIPTS/activate-release.sh" \
  || fail "activate-release no comprueba que exista el servidor."
grep -q 'backend/node_modules' "$SCRIPTS/activate-release.sh" \
  || fail "activate-release no comprueba las dependencias."
echo "ok"

escenario "build-release se niega a marcar listo un release incompleto"
grep -q 'sin dependencias de producción instaladas' "$SCRIPTS/lib/release.sh" \
  || fail "la instalación de dependencias no comprueba el árbol."
POS_GUARDIA="$(grep -n 'app_release_install_backend_dependencies' "$BUILD" | head -1 | cut -d: -f1)"
POS_LISTO="$(grep -n 'touch "\$RELEASE_DIR/.ready"' "$BUILD" | cut -d: -f1)"
[[ -n "$POS_GUARDIA" && -n "$POS_LISTO" && "$POS_GUARDIA" -lt "$POS_LISTO" ]] \
  || fail "la comprobación de dependencias no ocurre antes de marcar el release listo."
# Y en el despliegue de backend, antes de mover backend/current.
grep -q 'backend_require_complete "$release"' "$SCRIPTS/components/backend.sh" \
  || fail "un backend incompleto podría activarse."
echo "ok"

rm -rf "$CAJA"
info "un release incompleto se detiene en la compilación y otra vez al activar."

printf 'OK: %s caminos de fallo comprobados.\n' "$ESCENARIOS"
