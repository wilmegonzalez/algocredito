#!/usr/bin/env bash
#
# Robustez operacional del ciclo de vida del release.
#
#   P1.3  preflight permitía continuar por cosas que verify-installation.sh
#         trata como fatales. El orden resultante era el peor: migrar, activar
#         y entonces fallar por un servicio deshabilitado que se podía haber
#         mirado antes. El rollback devuelve la aplicación; la base ya no.
#   P1.4  El mensaje de fallo no distinguía qué había quedado tocado.
#   P1.5  El build corría en el servidor, con npm ejecutando código de terceros
#         cerca del entorno con la credencial de PostgreSQL y los documentos
#         privados. Hoy no se compila en el servidor: el paquete llega hecho.
#   P1.6  Un chmod recursivo entraba en node_modules y quitaba el bit de
#         ejecución que npm había puesto a propósito.
#   P1.7  install.sh escribía la versión 1.0.0 fija.
#   P1.8  El nombre de un release podía no corresponder a lo que llevaba dentro.
#         Hoy su id es la versión de package.json más la huella del contenido.
#   P1.9  Las pruebas del backend deben llevar siempre el contenido de database.
#   P1.10 package-lock.json declaraba una versión distinta de package.json.
set -Eeuo pipefail

TEST_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd -- "$TEST_DIR/../.." && pwd)"
SCRIPTS="$REPO_ROOT/deployment/scripts"
UPDATE_SCRIPT="$SCRIPTS/update.sh"
# update.sh orquesta y el trabajo de cada parte vive en install-release.sh,
# components/, platform/ y lib/. Las comprobaciones de contenido miran el
# conjunto, con update.sh primero.
DEPLOY="$(mktemp "${TMPDIR:-/tmp}/update-stack.XXXXXX")"
cat "$UPDATE_SCRIPT" "$SCRIPTS/install-release.sh" "$SCRIPTS/lib/release.sh" "$SCRIPTS/lib/package.sh" \
  "$SCRIPTS"/components/*.sh "$SCRIPTS"/platform/*.sh > "$DEPLOY"
INSTALL="$SCRIPTS/install.sh"
PACKAGE="$SCRIPTS/package-release.sh"
PREFLIGHT="$SCRIPTS/preflight.sh"
VERIFY="$SCRIPTS/verify-installation.sh"
ROL="$REPO_ROOT/deployment/ansible/roles/algocredito/tasks/main.yml"
COMUN="$REPO_ROOT/deployment/ansible/roles/common/tasks/main.yml"

fail() { printf 'FALLO integridad del release: %s\n' "$*" >&2; exit 1; }
info() { printf '[release] %s\n' "$*"; }

# ===========================================================================
# P1.3 — preflight y verify exigen lo mismo.
# ===========================================================================
# Toda unidad que verify trate como fatal tiene que aparecer en preflight.
for unidad in nginx clamav-daemon clamav-freshclam; do
  grep -q "$unidad" "$VERIFY" || continue
  grep -q "$unidad" "$PREFLIGHT" \
    || fail "verify exige $unidad y preflight no lo mira: se descubriría tras migrar."
done

# Y con la misma política. El temporizador de respaldo era aviso en preflight y
# fatal en verify: exactamente el desajuste que producía el orden malo.
# El respaldo automático es decisión de quien opera: aviso en los dos sitios.
# Lo que no puede volver es que uno avise y el otro aborte, porque verify corre
# después de migrar y activar.
# Solo las líneas que hablan del respaldo: el resto de servicios sí bloquea.
LINEAS_RESPALDO="$(grep -F 'backup.timer' "$PREFLIGHT" | grep -E 'warn |blocker ' || true)"
[[ -n "$LINEAS_RESPALDO" ]] \
  || fail "preflight ya no comprueba el temporizador de respaldo."
[[ "$(grep -c . <<< "$LINEAS_RESPALDO")" -ge 2 ]] \
  || fail "preflight solo cubre una de las dos ramas del temporizador de respaldo."
if grep -q 'blocker ' <<< "$LINEAS_RESPALDO"; then
  fail "preflight bloquea por el respaldo; se decidió que fuera elección de quien opera."
fi

# Y verify no puede abortar por lo mismo que preflight solo avisa.
#
# «Lo mismo» son dos estados concretos, y solo esos: que el temporizador no
# exista, y que exista sin estar habilitado. Ambos son decisión de quien
# opera, y verify corre después de migrar y activar: abortar ahí deja una
# instalación buena marcada como fallida.
#
# Habilitado pero inactivo NO entra: no es una elección, es un temporizador
# que alguien encendió y no está corriendo. Verify aborta y hace bien.
#
# Antes esto se comprobaba con un `grep` de todas las líneas que mencionaran
# `backup.timer`, y esa línea legítima las contaminaba: el test fallaba
# señalando un desajuste que no existía.
BLOQUE_VERIFY="$(grep -F 'backup.timer' "$VERIFY" || true)"
[[ -n "$BLOQUE_VERIFY" ]] \
  || fail "verify dejó de mirar el temporizador de respaldo."
ABORTOS_ELECCION="$(
  grep -F 'backup.timer' "$VERIFY" \
    | grep -E 'fail "' \
    | grep -Ev 'habilitado pero no activo' || true
)"
[[ -z "$ABORTOS_ELECCION" ]] \
  || fail "verify aborta por el respaldo mientras preflight solo avisa: $ABORTOS_ELECCION"
grep -Eq 'no está habilitado' <<< "$BLOQUE_VERIFY" \
  || fail "verify dejó de contemplar el temporizador deshabilitado."
grep -q 'warn ' <<< "$BLOQUE_VERIFY" \
  || fail "verify no avisa del respaldo; quedaría en silencio."

# verify necesita un nivel de aviso, o cualquier requisito no fatal vuelve a
# convertirse en instalación rota.
grep -q '^warn()' "$VERIFY" \
  || fail "verify-installation.sh no tiene nivel de aviso: todo vuelve a ser fatal."

# `is-enabled` importa tanto como `is-active`: verify comprueba las dos.
grep -q 'is-enabled' "$PREFLIGHT" \
  || fail "preflight no comprueba que los servicios estén habilitados; verify sí."

# Y la configuración de Nginx, que solo falla al recargar.
grep -q 'nginx -t' "$PREFLIGHT" \
  || fail "preflight no valida la configuración de Nginx; verify sí."

# ===========================================================================
# P1.4 — el mensaje de fallo dice qué quedó tocado.
# ===========================================================================
grep -q 'SCHEMA_VERSION_AFTER' "$UPDATE_SCRIPT" \
  || fail "el mensaje de fallo no determina la versión posterior de la base."
grep -q 'restore.sh --test' "$UPDATE_SCRIPT" \
  || fail "el mensaje de fallo no dice cómo comprobar el respaldo."
grep -q 'sin cambios, sigue en servicio' "$UPDATE_SCRIPT" \
  || fail "el mensaje de fallo no distingue si el release llegó a activarse."

# Y no puede recomendar comandos que no existen.
while read -r invocado; do
  [[ -f "$SCRIPTS/$invocado" ]] \
    || fail "el mensaje de fallo recomienda $invocado, que no existe."
done < <(grep -oE '\$(SCRIPT_DIR|APP_LIB_DIR)/[a-z-]+\.sh' "$DEPLOY" | sed 's#.*/##' | sort -u)

# ===========================================================================
# P1.5 — el servidor no ejecuta npm ni código de terceros al instalar.
# ===========================================================================
# Las dependencias de producción se resuelven al empaquetar, sin scripts de
# ciclo de vida, y el empaquetado se detiene si alguna los necesita.
grep -q 'npm ci --omit=dev --ignore-scripts' "$SCRIPTS/lib/release.sh" \
  || fail "las dependencias de producción se instalan ejecutando sus scripts."
grep -q 'hasInstallScript' "$PACKAGE" \
  || fail "package-release.sh no rechaza dependencias con scripts de instalación."
for servidor in "$UPDATE_SCRIPT" "$SCRIPTS/install-release.sh" "$SCRIPTS/activate-release.sh" "$ROL"; do
  if grep -vE '^\s*#' "$servidor" | grep -qE '\bnpm (ci|install|run|test)\b'; then
    fail "$(basename "$servidor") ejecuta npm en el servidor."
  fi
done
grep -q 'APP_BUILD_USER' "$SCRIPTS/lib/identity.sh" \
  && fail "vuelve a existir una identidad de compilación en el servidor."

# El entorno sigue cerrado: si alguien lo abriera, la separación no serviría.
grep -qE 'mode:\s*"0640"' <<< "$(awk '/dest: "\{\{ app_env_file \}\}"/,/notify/' "$ROL")" \
  || fail "el archivo de entorno de la aplicación ya no es 0640."

# ===========================================================================
# P1.6 — node_modules conserva los modos de npm.
# ===========================================================================
for archivo in "$DEPLOY" "$ROL"; do
  while read -r linea; do
    grep -q 'node_modules -prune' <<< "$linea" \
      || fail "chmod recursivo sin excluir node_modules en $(basename "$archivo"): $linea"
    # Solo las invocaciones reales, no los comentarios que las explican.
  done < <(grep -E '^\s*(find|.*find) .*backend.*-exec chmod' "$archivo" \
             | grep -v '^\s*#' || true)
done

# Demostración: el prune conserva el bit de ejecución y endurece lo demás.
TRABAJO="$(mktemp -d)"
trap 'rm -rf "$TRABAJO" "$DEPLOY"' EXIT
mkdir -p "$TRABAJO/backend/node_modules/.bin" "$TRABAJO/backend/dist"
printf '#!/bin/sh\n' > "$TRABAJO/backend/node_modules/.bin/herramienta"
chmod 0755 "$TRABAJO/backend/node_modules/.bin/herramienta"
printf 'x' > "$TRABAJO/backend/dist/app.js"; chmod 0777 "$TRABAJO/backend/dist/app.js"

find "$TRABAJO/backend" -name node_modules -prune -o -type f -exec chmod 0640 {} +

[[ -x "$TRABAJO/backend/node_modules/.bin/herramienta" ]] \
  || fail "el endurecimiento quitó el bit de ejecución dentro de node_modules."
# GNU stat -f prints filesystem data for the valid path even when the other
# operand fails. Try GNU's explicit format first, as in install-state-machine.
MODO_DIST="$(stat -c '%a' "$TRABAJO/backend/dist/app.js" 2>/dev/null \
  || stat -f '%Lp' "$TRABAJO/backend/dist/app.js")"
[[ "$MODO_DIST" == "640" ]] \
  || fail "dist/ no quedó endurecido: modo $MODO_DIST."

# ===========================================================================
# P1.7 / P1.8 / P1.10 — la versión dice la verdad en todas partes.
# ===========================================================================
if grep -q 'RELEASE_ID="1\.0\.0-' "$INSTALL"; then
  fail "install.sh sigue escribiendo la versión 1.0.0 fija."
fi
grep -q 'app_package_field "$PROJECT_ROOT" version' "$INSTALL" \
  || fail "install.sh no lee la versión del paquete."
grep -q 'app_require_consistent_version' "$PACKAGE" \
  || fail "package-release.sh no valida que la versión sea consistente."
grep -q 'app_require_consistent_version' "$SCRIPTS/build-artifact.sh" \
  || fail "build-artifact.sh no valida que la versión sea consistente."
# El id del release es la versión más la huella del contenido, y se comprueba
# al instalar: no se puede poner un nombre que no corresponda.
grep -q 'no corresponde al contenido' "$SCRIPTS/lib/package.sh" \
  || fail "un releaseId que no corresponde al contenido no se detecta."
# Ninguna etiqueta de Git decide qué se instala.
if grep -vE '^\s*#' "$PACKAGE" "$INSTALL" "$UPDATE_SCRIPT" | grep -qE 'git (tag|describe|ls-remote|fetch)|refs/tags'; then
  fail "el empaquetado o la instalación dependen de etiquetas de Git."
fi

# `.release.json` conserva lo necesario para saber qué hay desplegado.
METADATA="$(awk '/^keys = \(/,/^PY$/' "$SCRIPTS/install-release.sh")"
for campo in version releaseId schemaVersion minimumSchemaVersion maximumSchemaVersion gitCommit builtAt \
             packageVersion deployedAt origin; do
  grep -q "\"$campo\"" <<< "$METADATA" \
    || fail ".release.json no registra $campo."
done
grep -q 'install-release.sh' "$ROL" \
  || fail "una instalación limpia no escribe .release.json; el backend informaría 1.0.0."

# La librería de versiones, ejercitada de verdad sobre el repositorio.
# shellcheck source=../scripts/lib/version.sh
source "$SCRIPTS/lib/version.sh"

VERSION="$(app_require_consistent_version "$REPO_ROOT")" \
  || fail "las versiones declaradas en el repositorio no coinciden entre sí."
info "versión del producto: $VERSION"

# ---------------------------------------------------------------------------
# Backend y frontend se versionan por separado.
#
# Llevan ritmos distintos y habrá momentos en que uno vaya por delante. Exigir
# que coincidan obligaría a subir versiones falsas solo para poder desplegar.
# Lo que sí tiene que cuadrar es cada componente consigo mismo: `npm ci` lee el
# package-lock, y un lock desincronizado instala un árbol que declara otra cosa.
# ---------------------------------------------------------------------------
ENSAYO="$(mktemp -d)"
trap 'rm -rf "$TRABAJO" "$ENSAYO" "$DEPLOY"' EXIT
for componente in backend frontend; do
  mkdir -p "$ENSAYO/$componente"
  cp "$REPO_ROOT/$componente/package.json" \
     "$REPO_ROOT/$componente/package-lock.json" \
     "$ENSAYO/$componente/"
done

# El frontend adelantado respecto al backend: tiene que seguir funcionando.
node -e "
  const fs=require('fs');
  for (const archivo of ['package.json','package-lock.json']) {
    const ruta='$ENSAYO/frontend/'+archivo;
    const dato=JSON.parse(fs.readFileSync(ruta,'utf8'));
    dato.version='2.5.0';
    if (dato.packages && dato.packages['']) dato.packages[''].version='2.5.0';
    fs.writeFileSync(ruta, JSON.stringify(dato,null,2)+'\n');
  }
"
DESPAREJO="$(app_require_consistent_version "$ENSAYO" 2>"$ENSAYO/error.txt")" \
  || fail "se bloquea con backend y frontend en versiones distintas: $(cat "$ENSAYO/error.txt")"
[[ "$DESPAREJO" == "$VERSION" ]] \
  || fail "con versiones distintas, la del producto debe ser la del backend; dio '$DESPAREJO'."
info "backend $VERSION y frontend 2.5.0 conviven sin bloquear."

# Pero un lock desincronizado dentro del MISMO componente sí se detiene.
node -e "
  const fs=require('fs');
  const ruta='$ENSAYO/frontend/package-lock.json';
  const dato=JSON.parse(fs.readFileSync(ruta,'utf8'));
  dato.version='2.4.0';
  fs.writeFileSync(ruta, JSON.stringify(dato,null,2)+'\n');
"
if app_require_consistent_version "$ENSAYO" >/dev/null 2>&1; then
  fail "un package-lock desincronizado con su propio package.json no se detecta."
fi
info "un lock desincronizado consigo mismo sí se detiene."

# Cada componente contra su propio package.json, no contra el del otro.
for componente in backend frontend; do
  base="$REPO_ROOT/$componente"
  [[ -f "$base/package.json" ]] || continue
  suya="$(node -p "require('$base/package.json').version")"
  [[ -f "$base/package-lock.json" ]] || continue
  lock="$(node -p "String(require('$base/package-lock.json').version ?? '')")"
  raiz="$(node -p "String(require('$base/package-lock.json').packages[''].version ?? '')")"
  [[ "$lock" == "$suya" ]] \
    || fail "$componente: package-lock dice '$lock' y package.json '$suya'."
  [[ "$raiz" == "$suya" ]] \
    || fail "$componente: packages[\"\"] dice '$raiz' y package.json '$suya'."
  info "$componente coherente en $suya."
done

# La etiqueta no bloquea, pero una que no corresponde tiene que decirlo.
[[ -z "$(app_warn_release_label "$VERSION" "$VERSION" 2>&1)" ]] \
  || fail "avisa de una etiqueta que sí coincide con la versión."
[[ -z "$(app_warn_release_label "$VERSION-hotfix2" "$VERSION" 2>&1)" ]] \
  || fail "avisa de un sufijo legítimo sobre la versión correcta."
[[ -n "$(app_warn_release_label "9.9.9" "$VERSION" 2>&1)" ]] \
  || fail "no avisa de una etiqueta que no corresponde al código."
app_warn_release_label "9.9.9" "$VERSION" >/dev/null 2>&1 \
  || fail "una etiqueta distinta detiene el despliegue; se decidió que solo avisara."

# ===========================================================================
# P1.9 — el staging de pruebas siempre lleva database.
# ===========================================================================
# Las pruebas del backend leen ../../database. Si esa copia
# dependiera de REUSE_DATABASE, un despliegue que solo cambia backend haría
# fallar 27 pruebas con ENOENT sin que nada estuviera mal.
# build-artifact.sh copia siempre migraciones, código Angular y deployment
# junto al backend que compila, sea cual sea el componente que se despliega.
ARTIFACT_BUILD="$SCRIPTS/build-artifact.sh"
COPIA_BACKEND="$(awk '/^build_backend\(\) \{/,/^\}/' "$ARTIFACT_BUILD")"
for vecino in '"$SOURCE_ROOT/database/" "$WORK_DIR/src/database/"' \
    '"$SOURCE_ROOT/frontend/src/" "$WORK_DIR/src/frontend/src/"' \
    '"$SOURCE_ROOT/deployment/" "$WORK_DIR/src/deployment/"'; do
  grep -qF "$vecino" <<< "$COPIA_BACKEND" \
    || fail "las pruebas del backend se compilarían sin $vecino."
done
# Y un release nuevo se compone solo del paquete: install-release.sh no copia
# nada del release anterior.
if grep -vE '^\s*#' "$SCRIPTS/install-release.sh" | grep -qE 'current|previous|PREVIOUS'; then
  fail "install-release.sh mezcla el release nuevo con el anterior."
fi

# ===========================================================================
# P2.2 — el catálogo de permisos viaja con la release.
#
# El despliegue comparaba `backend/src/core/security/permissions.ts` entre release
# nuevo y anterior. La release **no lleva src/**, así que las dos lecturas
# fallaban siempre y el aviso no se imprimió nunca: código muerto con forma de
# función.
# ===========================================================================
EXTRACTOR="$SCRIPTS/lib/extract-permissions.js"
[[ -f "$EXTRACTOR" ]] || fail "no existe el extractor del catálogo de permisos."

grep -q 'extract-permissions.js' "$SCRIPTS/build-artifact.sh" \
  || fail "build-artifact.sh no extrae el catálogo de permisos."
grep -q '\.permissions\.json' "$DEPLOY" \
  || fail "update.sh no lee el catálogo de permisos de la release."
if grep -q 'permissions\.ts' <<< "$(grep -vE '^\s*#' "$DEPLOY")"; then
  fail "update.sh sigue leyendo permissions.ts, que no viaja con la release."
fi

# Una actualización no puede repartir permisos por su cuenta.
if grep -vE '^\s*#' "$DEPLOY" | grep -qiE 'INSERT INTO role_permissions|GRANT.*permission'; then
  fail "update.sh asigna permisos automáticamente; debe limitarse a avisar."
fi

# El extractor, ejercitado de verdad sobre los cuatro casos.
PERM="$(mktemp -d)"
node "$EXTRACTOR" \
  "$REPO_ROOT/backend/src/core/security/permissions.ts" \
  "$PERM/nuevo.json" \
  || fail "el extractor falla sobre el catálogo real."
TOTAL="$(node -p "require('$PERM/nuevo.json').count")"
[[ "$TOTAL" -gt 100 ]] \
  || fail "solo se extrajeron $TOTAL permisos: el formato cambió y no se avisó."

# Determinista: dos extracciones del mismo archivo dan lo mismo.
node "$EXTRACTOR" \
  "$REPO_ROOT/backend/src/core/security/permissions.ts" \
  "$PERM/otra.json"
cmp -s "$PERM/nuevo.json" "$PERM/otra.json" \
  || fail "el extractor no es determinista: la comparación mostraría cambios falsos."

# Permiso añadido, retirado y sin cambios.
node -e "
  const fs = require('fs');
  const base = require('$PERM/nuevo.json');
  fs.writeFileSync('$PERM/anterior.json', JSON.stringify({
    permissions: base.permissions.slice(0, -1),
    count: base.count - 1
  }));
  fs.writeFileSync('$PERM/con_extra.json', JSON.stringify({
    permissions: [...base.permissions, 'zzz.inventado'].sort(),
    count: base.count + 1
  }));
"
AGREGADO="$(comm -23 \
  <(node -p "require('$PERM/nuevo.json').permissions.join(String.fromCharCode(10))" | sort) \
  <(node -p "require('$PERM/anterior.json').permissions.join(String.fromCharCode(10))" | sort))"
[[ -n "$AGREGADO" ]] || fail "un permiso añadido no se detecta."
RETIRADO="$(comm -13 \
  <(node -p "require('$PERM/anterior.json').permissions.join(String.fromCharCode(10))" | sort) \
  <(node -p "require('$PERM/con_extra.json').permissions.join(String.fromCharCode(10))" | sort))"
[[ -n "$RETIRADO" ]] || fail "un permiso retirado no se detecta."
SIN_CAMBIOS="$(comm -3 \
  <(node -p "require('$PERM/nuevo.json').permissions.join(String.fromCharCode(10))" | sort) \
  <(node -p "require('$PERM/nuevo.json').permissions.join(String.fromCharCode(10))" | sort))"
[[ -z "$SIN_CAMBIOS" ]] || fail "sin cambios se reporta como si los hubiera."

# Primera instalación: sin release anterior, se informa y no se rompe.
grep -q 'No hay release anterior con catálogo' "$DEPLOY" \
  || fail "la primera instalación no se distingue de una comparación fallida."
rm -rf "$PERM"
info "catálogo de permisos: $TOTAL permisos, extracción determinista, cuatro casos cubiertos."

# ===========================================================================
# --answers se basta solo.
#
# install.sh exigía `deployment/env/install.conf` incluso con `--answers`, y
# los dos archivos llevan exactamente los mismos campos. Reinstalar obligaba a
# mantener la misma información en dos sitios —uno de ellos dentro del árbol de
# fuentes, que cambia de ruta con cada paquete de actualización— y a que
# ninguno se quedara atrás. Es justo lo que `--answers` existe para evitar.
# ===========================================================================
LOGICA="$(mktemp -d)"
if ! python3 - "$INSTALL" "$LOGICA/logica.sh" 2>/dev/null <<'PY'
import io, sys
texto = io.open(sys.argv[1], encoding='utf8').read()
salto = chr(10)
inicio = texto.index('if [[ -n "$ANSWERS_FILE" && "$CONFIG_EXPLICITO" != "true" ]]; then')
fin = texto.index(salto + 'fi' + salto, inicio) + 4
func = texto.index('config_value() {')
func_fin = texto.index(salto + '}' + salto, func) + 3
io.open(sys.argv[2], 'w', encoding='utf8').write(texto[inicio:fin] + texto[func:func_fin])
PY
then
  fail "install.sh ya no decide si install.conf hace falta: se quitó la condición sobre ANSWERS_FILE."
fi
[[ -s "$LOGICA/logica.sh" ]] \
  || fail "no se pudo aislar la decisión sobre install.conf; la estructura cambió."

decidir() {
  ANSWERS_FILE="$1" CONFIG_EXPLICITO="$2" CONFIG_FILE="$3"     bash -c "source '$LOGICA/logica.sh'; printf 'sigue'" 2>/dev/null
}

printf 'DOMAIN=ejemplo.com
' > "$LOGICA/hay.conf"

# Con --answers y sin install.conf: tiene que continuar.
[[ "$(decidir "$LOGICA/respuestas" false "$LOGICA/no-existe.conf")" == "sigue" ]]   || fail "--answers sigue exigiendo install.conf: los dos archivos llevan lo mismo."

# Sin ninguno de los dos: tiene que detenerse.
[[ "$(decidir "" false "$LOGICA/no-existe.conf")" != "sigue" ]]   || fail "sin respuestas ni configuración, install.sh continuaría sin saber nada."

# Con install.conf y sin --answers: el comportamiento de siempre.
[[ "$(decidir "" false "$LOGICA/hay.conf")" == "sigue" ]]   || fail "install.conf dejó de servir por su cuenta."

# Un --config explícito que no existe es un error del operador, no algo que
# se pueda ignorar en silencio.
[[ "$(decidir "$LOGICA/respuestas" true "$LOGICA/no-existe.conf")" != "sigue" ]]   || fail "un --config inexistente se ignora en silencio."

# Y el mensaje tiene que decir la alternativa, no solo lo que falta.
grep -q 'pasa las respuestas con --answers' "$INSTALL"   || fail "el error por falta de install.conf no menciona --answers."
rm -rf "$LOGICA"
info "--answers funciona sin install.conf; sin ninguno de los dos, se detiene."
# Y el archivo de respuestas tiene que ser fuente real de valores, no solo
# existir. Varias claves se consultan bajo otro nombre —DEPLOYMENT_MODE del
# archivo acaba en la variable MODE—, y mientras install.conf era obligatorio
# el valor venía igualmente de ahí. Al dejar de exigirlo, esas claves se
# quedaron sin fuente: una instalación CLOUD se preparaba como ON_PREMISES.
CV="$(mktemp -d)"
if ! python3 - "$INSTALL" "$CV/cv.sh" 2>/dev/null <<'PY'
import io, sys
texto = io.open(sys.argv[1], encoding='utf8').read()
salto = chr(10)
inicio = texto.index('config_value() {')
fin = texto.index(salto + '}' + salto, inicio) + 3
io.open(sys.argv[2], 'w', encoding='utf8').write(texto[inicio:fin])
PY
then
  fail "no se pudo aislar config_value; la estructura cambió."
fi

resolver() {
  env ANSWERS_FILE="$1" CONFIG_FILE="$2" DEPLOYMENT_MODE="$3" \
    bash -c "source '$CV/cv.sh'; printf '%s' \"\$(config_value DEPLOYMENT_MODE VACIO)\""
}
printf 'DEPLOYMENT_MODE=ON_PREMISES\n' > "$CV/conf"

[[ "$(resolver /x "" CLOUD)" == "CLOUD" ]] \
  || fail "con --answers y sin install.conf, el valor del archivo de respuestas se ignora."
[[ "$(resolver /x "$CV/conf" CLOUD)" == "CLOUD" ]] \
  || fail "install.conf gana sobre el archivo de respuestas; debe ser al revés."
[[ "$(resolver "" "$CV/conf" "")" == "ON_PREMISES" ]] \
  || fail "sin --answers, install.conf dejó de aportar valores."
[[ "$(resolver "" "" "")" == "VACIO" ]] \
  || fail "sin ninguna fuente debería devolverse el valor por defecto."
rm -rf "$CV"
info "el archivo de respuestas aporta valores y tiene prioridad sobre install.conf."


# ===========================================================================
# node_modules: legible por el grupo Y con sus ejecutables intactos.
#
# Las dos cosas a la vez, porque arreglar una rompió la otra.
#
# Primero, un `chmod 0640` recursivo quitaba el bit de ejecución a los binarios
# de npm. Al excluir node_modules del chmod para arreglarlo, los directorios de
# cada paquete se quedaron con el 0700 que les pone npm, y el usuario de la
# aplicación —que no está en el grupo de quien compila— dejó de poder leerlos.
# El API arrancaba y moría con «Cannot find module .../dotenv/config», que es
# lo que Node dice cuando no puede leer, no solo cuando no existe.
# ===========================================================================
# La instalación y la actualización comparten la implementación: las dos
# pasan por install-release.sh, que llama a finalize-release.sh (lib/release.sh).
grep -q 'install-release.sh' "$ROL" \
  || fail "el rol no instala con install-release.sh: su node_modules quedaría sin lectura de grupo."
grep -q '"$SCRIPT_DIR/finalize-release.sh" "$PARTIAL"' "$SCRIPTS/install-release.sh" \
  || fail "install-release.sh no usa finalize-release.sh: node_modules quedaría sin lectura de grupo."
grep -q 'lib/release.sh' "$SCRIPTS/finalize-release.sh" \
  || fail "finalize-release.sh no carga lib/release.sh."
for archivo in "$DEPLOY" "$SCRIPTS/lib/release.sh"; do
  # Solo las órdenes reales: el comentario que explica esto también contiene
  # «g+rX», y buscarlo a secas daba por bueno un script que ya no lo ejecuta.
  #
  # Sin `grep -q` al final de la tubería: con `pipefail`, el segundo grep sale
  # en cuanto encuentra algo, el primero muere con SIGPIPE y la tubería entera
  # devuelve error habiendo encontrado lo que buscaba.
  ORDENES="$(grep -vE '^[[:space:]]*#' "$archivo" || true)"
  [[ "$(grep -cE 'chmod -R g\+rX' <<< "$ORDENES")" -ge 1 ]] \
    || fail "$(basename "$archivo") no da lectura de grupo a node_modules: el API no arrancaría."
  # Con X minúscula se le daría ejecución a todos los archivos, incluidos los
  # de datos. La mayúscula es la que respeta lo que ya había.
  if grep -qE 'chmod -R g\+rx' "$archivo"; then
    fail "$(basename "$archivo") usa g+rx en minúscula: daría ejecución a archivos que no la tenían."
  fi
done

# Demostrado, no supuesto: se reproduce lo que deja npm y se comprueba el
# resultado.
NM="$(mktemp -d)"
mkdir -p "$NM/node_modules/dotenv" "$NM/node_modules/.bin"
printf '{}' > "$NM/node_modules/dotenv/package.json"
printf '#!/bin/sh\n' > "$NM/node_modules/.bin/herramienta"
chmod 0700 "$NM/node_modules/dotenv"
chmod 0600 "$NM/node_modules/dotenv/package.json"
chmod 0755 "$NM/node_modules/.bin/herramienta"

chmod 0750 "$NM/node_modules"
chmod -R g+rX,o-rwx "$NM/node_modules"

modo() { stat -c '%a' "$1" 2>/dev/null || stat -f '%Lp' "$1"; }

[[ "$(modo "$NM/node_modules/dotenv")" == "750" ]] \
  || fail "el grupo no puede entrar en un paquete: modo $(modo "$NM/node_modules/dotenv")."
[[ "$(modo "$NM/node_modules/dotenv/package.json")" == "640" ]] \
  || fail "el grupo no puede leer un archivo del paquete: modo $(modo "$NM/node_modules/dotenv/package.json")."
[[ -x "$NM/node_modules/.bin/herramienta" ]] \
  || fail "se perdió el bit de ejecución de un binario de npm."
[[ "$(modo "$NM/node_modules/dotenv/package.json")" != *[13579]* ]] \
  || fail "un archivo de datos ganó bit de ejecución: se usó g+rx en vez de g+rX."
rm -rf "$NM"
info "node_modules: el grupo lee, los binarios conservan ejecución, los datos no la ganan."

printf 'OK: preflight alineado, sin compilar en el servidor, node_modules intacto y versión coherente.\n'
