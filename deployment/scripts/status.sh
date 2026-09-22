#!/usr/bin/env bash
set -Eeuo pipefail

# La identidad de la instancia —nombre, rutas, usuario, base de datos— se
# resuelve en un solo sitio. Sin ella, cambiar el nombre de la aplicación
# obligaba a editar este archivo y una docena más.
# shellcheck source=lib/identity.sh
source "$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)/lib/identity.sh"
# shellcheck source=lib/install-state.sh
source "$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)/lib/install-state.sh"

APP_ROOT="${APP_ROOT:-$APP_OPT_DIR}"
APP_ENV="${APP_ENV:-$APP_ENV_FILE}"
DEPLOY_HISTORY="${DEPLOY_HISTORY:-$APP_LOG_DIR/deployments.jsonl}"
EXIT_CODE=0

ok() {
  printf 'OK    %s\n' "$1"
}

bad() {
  printf 'FALLO %s\n' "$1" >&2
  EXIT_CODE=1
}

[[ $EUID -eq 0 ]] || {
  echo "Ejecuta status.sh con sudo." >&2
  exit 77
}

echo "$APP_DISPLAY_NAME"
printf '%s\n' "$(printf '=%.0s' $(seq ${#APP_DISPLAY_NAME}))"
echo
echo "ESTADO DE INSTALACIÓN"
echo "---------------------"
if install_state_load; then
  echo "  estado:                 $INSTALL_STATE_VALUE"
  echo "  operación:              ${INSTALL_STATE_OPERATION:-no registrada}"
  echo "  release intentado:      ${INSTALL_STATE_RELEASE_INTENT:-no registrado}"
  echo "  inicio:                 ${INSTALL_STATE_STARTED_AT:-no registrado}"
  echo "  último cambio:          ${INSTALL_STATE_UPDATED_AT:-no registrado}"
  echo "  última etapa completa:  ${INSTALL_STATE_LAST_COMPLETED:-ninguna}"
  echo "  última etapa fallida:   ${INSTALL_STATE_LAST_FAILED:-ninguna}"
  echo "  esquema antes/después:  ${INSTALL_STATE_SCHEMA_BEFORE:-?}/${INSTALL_STATE_SCHEMA_AFTER:-?}"
  case "$INSTALL_STATE_VALUE" in
    INSTALLED) ok "Instalación final verificada" ;;
    FAILED_PARTIAL)
      bad "Instalación parcial: repite install.sh; no tratar como productiva terminada"
      ;;
    NEW|BOOTSTRAPPING|INSTALLING|UPGRADING)
      bad "Instalación o actualización interrumpida en estado $INSTALL_STATE_VALUE"
      ;;
  esac
elif [[ -r "$APP_ENV" ]]; then
  echo "  LEGACY_UNTRACKED: instalación anterior sin state file."
  echo "  Siguiente install.sh la verificará antes de adoptar como INSTALLED."
else
  bad "Sin state file ni entorno: instalación no terminada"
fi

if [[ ! -r "$APP_ENV" ]]; then
  bad "No se puede leer $APP_ENV"
  exit "$EXIT_CODE"
fi

set -a
# shellcheck disable=SC1090
source "$APP_ENV"
set +a
: "${PORT:=3000}"
: "${DATABASE_URL:?DATABASE_URL es obligatoria}"

# ---------------------------------------------------------------------------
# Lee un campo de .release.json sin depender de que exista ni de tener jq.
#
# `jq` no está instalado en toda instalación de Debian y este script se ejecuta
# cuando algo va mal, que es justo cuando no toca ponerse a instalar paquetes.
# ---------------------------------------------------------------------------
release_field() {
  local archivo="$1" campo="$2"
  [[ -r "$archivo" ]] || return 1
  node -p "
    const dato = require(process.argv[1]);
    const valor = dato[process.argv[2]];
    valor === undefined || valor === null ? '' : String(valor);
  " "$archivo" "$campo" 2>/dev/null
}

echo "ESTADO ACTUAL"
echo "-------------"
expected_node_major="$(cat $APP_ETC_DIR/node-major 2>/dev/null || printf '24')"
if command -v node >/dev/null 2>&1; then
  actual_node_major="$(node -p 'process.versions.node.split(".")[0]')"
  [[ "$actual_node_major" == "$expected_node_major" ]] \
    && ok "Node.js major $actual_node_major" \
    || bad "Node.js esperado $expected_node_major; encontrado $actual_node_major"
else
  actual_node_major=""
  bad "Node.js ausente"
fi
if [[ -L "$APP_ROOT/current" ]]; then
  current_target="$(readlink -f "$APP_ROOT/current")"
  echo "Release actual:   ${current_target##*/}"
  [[ -f "$current_target/.ready" ]] \
    && ok "Release actual completo" \
    || bad "Release actual incompleto"

  # La metadata que escribe el despliegue evita tener que ir a buscar estas
  # cosas por separado por todo el servidor.
  manifiesto="$current_target/.release.json"
  if [[ -r "$manifiesto" && -n "$actual_node_major" ]]; then
    paquete="$(release_field "$manifiesto" packageVersion)"
    frontend="$(release_field "$manifiesto" frontendVersion)"
    esquema="$(release_field "$manifiesto" schemaVersion)"
    construido="$(release_field "$manifiesto" builtAt)"
    desplegado_por="$(release_field "$manifiesto" deployedBy)"
    permisos="$(release_field "$manifiesto" permissionsCount)"
    [[ -n "$paquete" ]]  && echo "  versión backend:  $paquete"
    [[ -n "$frontend" && "$frontend" != "$paquete" ]] \
      && echo "  versión frontend: $frontend"
    [[ -n "$esquema" ]]  && echo "  esquema esperado: v$esquema"
    [[ -n "$permisos" ]] && echo "  permisos:         $permisos"
    [[ -n "$construido" ]] && echo "  construido:       $construido"
    [[ -n "$desplegado_por" ]] && echo "  desplegado por:   $desplegado_por"
  elif [[ ! -r "$manifiesto" ]]; then
    echo "  (sin .release.json: release anterior a la metadata)"
  else
    echo "  (metadata no leída: Node.js ausente)"
  fi
else
  current_target=""
  bad "Symlink current inexistente"
fi
if [[ -L "$APP_ROOT/previous" ]]; then
  previous_target="$(readlink -f "$APP_ROOT/previous")"
  echo "Release anterior: ${previous_target##*/}"
else
  echo "Release anterior: no disponible"
fi

for service in ${APP_SLUG}-api nginx clamav-daemon clamav-freshclam; do
  systemctl is-active --quiet "$service" \
    && ok "Servicio $service activo" \
    || bad "Servicio $service inactivo"
  systemctl is-enabled --quiet "$service" \
    && ok "Servicio $service habilitado al arrancar" \
    || bad "Servicio $service no habilitado"
done

nginx -t >/dev/null 2>&1 \
  && ok "Configuración Nginx válida" \
  || bad "Configuración Nginx inválida"

psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 -Atqc "SELECT 1" >/dev/null 2>&1 \
  && ok "PostgreSQL accesible" \
  || bad "PostgreSQL no accesible"

curl --silent --show-error --fail \
  "http://127.0.0.1:$PORT/api/health" >/dev/null 2>&1 \
  && ok "API saludable" \
  || bad "API no saludable"

if curl --silent --show-error --fail \
  "http://127.0.0.1:$PORT/api/health/scanner" |
  node -e '
    let raw = "";
    process.stdin.on("data", chunk => raw += chunk);
    process.stdin.on("end", () => {
      const value = JSON.parse(raw);
      if (value.status !== "ok" || value.scanner !== "available") process.exit(1);
    });
  ' >/dev/null 2>&1; then
  ok "ClamAV disponible"
else
  bad "ClamAV no disponible"
fi

# ---------------------------------------------------------------------------
# El historial de despliegues, separado del estado actual.
#
# Antes esto era `tail -n 1 historial | jq .` bajo el título «Último
# despliegue». Si el último intento había fallado, ahí salía FAILED, y quien lo
# leía concluía que la release en marcha estaba fallando. No tenía por qué: un
# despliegue fallido puede haber terminado restaurando la anterior, que corre
# perfectamente. Son dos preguntas distintas —qué está corriendo y cómo fue el
# último intento— y mezclarlas hacía sonar una alarma falsa justo cuando hay
# que pensar con claridad.
#
# Ahora van en dos apartados, y el último intento fallido se muestra al lado
# del último que sí funcionó.
# ---------------------------------------------------------------------------
ultimo_registro() {
  local filtro="$1"
  [[ -s "$DEPLOY_HISTORY" ]] || return 1
  command -v node >/dev/null 2>&1 || return 1
  node -e '
    const fs = require("node:fs");
    const lineas = fs.readFileSync(process.argv[1], "utf8")
      .split("\n").filter((linea) => linea.trim() !== "");
    const soloExitosos = process.argv[2] === "success";
    for (let i = lineas.length - 1; i >= 0; i -= 1) {
      let registro;
      try { registro = JSON.parse(lineas[i]); } catch { continue; }
      const correcto = registro.result === "SUCCESS" || registro.result === "NO_CHANGE";
      if (soloExitosos && !correcto) continue;
      const partes = [
        registro.result ?? "?",
        registro.finishedAt ?? registro.startedAt ?? "sin fecha",
        registro.targetRelease ? "release " + registro.targetRelease : "",
        registro.stage ? "etapa " + registro.stage : "",
        registro.rollback && registro.rollback !== "not_required"
          ? "rollback " + registro.rollback : ""
      ].filter(Boolean);
      console.log(partes.join(" | "));
      process.exit(0);
    }
    process.exit(1);
  ' "$DEPLOY_HISTORY" "$filtro" 2>/dev/null
}

echo
echo "ÚLTIMO INTENTO DE DESPLIEGUE"
echo "----------------------------"
if intento="$(ultimo_registro cualquiera)"; then
  echo "  $intento"
  case "$intento" in
    SUCCESS*|NO_CHANGE*) ;;
    *)
      echo
      echo "  Este intento no terminó bien. Eso NO significa que la release de"
      echo "  arriba esté fallando: mira el apartado ESTADO ACTUAL, que es el"
      echo "  que dice qué está corriendo ahora mismo."
      ;;
  esac
else
  echo "  Sin despliegues registrados por deploy.sh."
fi

echo
echo "ÚLTIMO DESPLIEGUE CORRECTO"
echo "--------------------------"
if exitoso="$(ultimo_registro success)"; then
  echo "  $exitoso"
else
  echo "  Ninguno registrado."
fi

# ---------------------------------------------------------------------------
# Respaldos. Se lee el valor, no la presencia de la clave: `backup.sh` escribe
# siempre `"restoreTestedAt": null`, y comprobar que la clave existiera daba
# por buena una prueba de restauración que nunca se hizo.
# ---------------------------------------------------------------------------
echo
echo "RESPALDOS"
echo "---------"
estado_respaldo="${BACKUP_STATUS_PATH:-$APP_BACKUP_STATUS_FILE}"
if [[ -r "$estado_respaldo" ]]; then
  ultima="$(release_field "$estado_respaldo" lastBackupAt)"
  resultado="$(release_field "$estado_respaldo" lastBackupOk)"
  probada="$(release_field "$estado_respaldo" restoreTestedAt)"
  echo "  última copia:      ${ultima:-nunca}"
  case "$resultado" in
    true)  echo "  resultado:         correcta" ;;
    false) echo "  resultado:         FALLÓ" ;;
    *)     echo "  resultado:         desconocido" ;;
  esac
  if [[ -n "$probada" ]]; then
    echo "  restauración probada: $probada"
  else
    echo "  restauración probada: NUNCA"
    echo "    Un respaldo sin restauración probada no es un respaldo."
    echo "    Pruébala: $APP_LIB_DIR/restore.sh --test <archivo.dump>"
  fi
else
  echo "  Sin $estado_respaldo: nada ha escrito el estado de los respaldos."
fi

if systemctl list-unit-files "$APP_BACKUP_TIMER" >/dev/null 2>&1 \
  && systemctl is-enabled --quiet "$APP_BACKUP_TIMER" 2>/dev/null; then
  echo "  temporizador:      habilitado"
else
  echo "  temporizador:      no habilitado (los respaldos pueden llevarse fuera)"
fi

unset DATABASE_URL
exit "$EXIT_CODE"
