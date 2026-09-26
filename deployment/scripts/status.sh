#!/usr/bin/env bash
set -Eeuo pipefail

# La identidad de la instancia —nombre, rutas, usuario, base de datos— se
# resuelve en un solo sitio. Sin ella, cambiar el nombre de la aplicación
# obligaba a editar este archivo y una docena más.
# shellcheck source=lib/identity.sh
source "$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)/lib/identity.sh"
# shellcheck source=lib/install-state.sh
source "$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)/lib/install-state.sh"
# shellcheck source=lib/layout.sh
source "$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)/lib/layout.sh"
# shellcheck source=lib/compatibility.sh
source "$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)/lib/compatibility.sh"
# shellcheck source=platform/certificates.sh
source "$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)/platform/certificates.sh"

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

[[ $EUID -eq 0 || "${APP_DEPLOY_SELFTEST:-}" == "1" ]] || {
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

seccion() {
  echo
  echo "$1"
  printf '%s\n' "$(printf -- '-%.0s' $(seq ${#1}))"
}
campo() { printf '  %-22s %s\n' "$1:" "${2:-—}"; }
commit_corto() {
  local commit="$1" dirty="$2"
  [[ -n "$commit" ]] || { printf 'desconocido (compilado fuera de Git)'; return; }
  printf '%s' "${commit:0:12}"
  [[ "$dirty" == "true" ]] && printf ' (con cambios sin commit)'
}

expected_node_major="$(cat "$APP_ETC_DIR/node-major" 2>/dev/null || printf '24')"
actual_node_major="$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || true)"
estado_layout="$(app_layout_state)"
esquema_aplicado="$(psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 -Atqc \
  'SELECT coalesce(max(version),0) FROM schema_migrations' 2>/dev/null || true)"

# Frontend y backend: qué release está activo de cada uno, de qué commit y
# cuándo se desplegó. Van por separado porque se despliegan por separado.
for componente in frontend backend; do
  seccion "${componente^^}"
  case "$estado_layout" in
    component)
      activo="$(app_layout_current "$componente")"
      anterior="$(app_layout_previous "$componente")"
      manifiesto="$(app_layout_metadata_path "$componente" "$activo")"
      ;;
    legacy)
      activo="$(app_layout_legacy_release)"
      anterior="$(readlink -f "$APP_ROOT/previous" 2>/dev/null || true)"
      manifiesto="$activo/.release.json"
      campo "layout" "anterior (release compuesta); el próximo deploy o rollback lo adopta"
      ;;
    *) activo=""; anterior=""; manifiesto="" ;;
  esac
  if [[ -z "$activo" ]]; then
    bad "${componente^} sin release activo"
    continue
  fi
  campo "release" "${activo##*/}"
  if [[ -r "$manifiesto" && -n "$actual_node_major" ]]; then
    version="$(release_field "$manifiesto" packageVersion)"
    [[ "$componente" == frontend && -n "$(release_field "$manifiesto" frontendVersion)" ]] \
      && version="$(release_field "$manifiesto" frontendVersion)"
    campo "versión" "$version"
    campo "commit" "$(commit_corto "$(release_field "$manifiesto" gitCommit)" "$(release_field "$manifiesto" gitDirty)")"
    campo "construido" "$(release_field "$manifiesto" builtAt)"
    desplegado="$(release_field "$manifiesto" deployedAt)"
    [[ -n "$desplegado" ]] || desplegado="$(release_field "$manifiesto" adoptedAt)"
    por="$(release_field "$manifiesto" deployedBy)"
    campo "desplegado" "${desplegado:-no registrado}${por:+ por $por}"
    artifact="$(release_field "$manifiesto" artifact)"
    [[ -z "$artifact" ]] || campo "artifact" "$artifact"
  else
    campo "manifest" "no disponible (release anterior a la metadata)"
  fi
  if [[ "$estado_layout" == component ]]; then
    app_layout_release_ready "$componente" "$activo" \
      && ok "${componente^} activo completo" \
      || bad "${componente^} activo incompleto"
  fi
  campo "anterior (rollback)" "${anterior:+${anterior##*/}}"
  if [[ "$componente" == backend ]]; then
    IFS='|' read -r minimo maximo <<< "$(app_schema_range_of "$manifiesto")"
    if [[ -n "$minimo" ]]; then
      [[ "$minimo" == "$maximo" ]] && campo "esquema admitido" "$minimo" \
        || campo "esquema admitido" "${minimo}–${maximo}"
    fi
    systemctl is-active --quiet ${APP_SLUG}-api \
      && ok "Servicio ${APP_SLUG}-api activo" || bad "Servicio ${APP_SLUG}-api inactivo"
    systemctl is-enabled --quiet ${APP_SLUG}-api \
      && ok "Servicio ${APP_SLUG}-api habilitado al arrancar" || bad "Servicio ${APP_SLUG}-api no habilitado"
    curl --silent --show-error --fail "http://127.0.0.1:$PORT/api/health" >/dev/null 2>&1 \
      && ok "API saludable (health)" || bad "API no saludable (health)"
    veredicto="$(app_schema_verdict "$minimo" "$maximo" "$esquema_aplicado")"
    case "$veredicto" in
      COMPATIBLE) ok "Backend compatible con el esquema aplicado ($esquema_aplicado)" ;;
      UNKNOWN) campo "compatibilidad" "$(app_schema_explain "$veredicto" "$minimo" "$maximo" "$esquema_aplicado")" ;;
      *) bad "Backend INCOMPATIBLE: $(app_schema_explain "$veredicto" "$minimo" "$maximo" "$esquema_aplicado")" ;;
    esac
  fi
done

seccion "DATABASE"
if [[ "$esquema_aplicado" =~ ^[0-9]+$ ]]; then
  ok "PostgreSQL accesible"
  campo "esquema" "$esquema_aplicado"
  ultima="$(psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 -Atqc \
    "SELECT version || ' ' || name || ' (' || to_char(applied_at AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') || ' UTC)'
       FROM schema_migrations ORDER BY version DESC LIMIT 1" 2>/dev/null || true)"
  campo "última migración" "$ultima"
else
  bad "PostgreSQL no accesible"
fi
aplicada="$(app_layout_active_database)"
campo "migrada con" "${aplicada:+${aplicada##*/}}"
campo "historial" "$APP_ROOT/database/history.jsonl"

seccion "PLATFORM"
if [[ -n "$actual_node_major" ]]; then
  [[ "$actual_node_major" == "$expected_node_major" ]] \
    && ok "Node.js $(node -v) (major esperado $expected_node_major)" \
    || bad "Node.js $(node -v); esperado major $expected_node_major"
else
  bad "Node.js ausente"
fi
postgres_version="$(psql "$DATABASE_URL" -X -Atqc 'SHOW server_version' 2>/dev/null || true)"
campo "PostgreSQL" "${postgres_version:-no consultable}"
nginx_version="$(nginx -v 2>&1 | sed -n 's#.*nginx/##p' | head -1)"
campo "Nginx" "${nginx_version:-desconocido}"
nginx -t >/dev/null 2>&1 && ok "Configuración Nginx válida" || bad "Configuración Nginx inválida"
for service in nginx clamav-daemon clamav-freshclam; do
  systemctl is-active --quiet "$service" \
    && ok "Servicio $service activo" || bad "Servicio $service inactivo"
  systemctl is-enabled --quiet "$service" \
    && ok "Servicio $service habilitado al arrancar" || bad "Servicio $service no habilitado"
done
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
certificado="$(platform_certificates_served_path 2>/dev/null || true)"
if [[ -n "$certificado" && -r "$certificado" ]] && command -v openssl >/dev/null 2>&1; then
  vence="$(openssl x509 -enddate -noout -in "$certificado" 2>/dev/null | cut -d= -f2)"
  campo "certificado" "$certificado, vence $vence"
  openssl x509 -checkend $((14 * 86400)) -noout -in "$certificado" >/dev/null 2>&1 \
    || bad "El certificado TLS vence en menos de 14 días"
else
  campo "certificado" "no legible desde aquí"
fi
plataforma="$(release_field "$APP_ROOT/shared/platform.json" appliedAt 2>/dev/null || true)"
campo "plataforma aplicada" "${plataforma:-sin registro (se registra al terminar install.sh)}"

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
        registro.operation === "ROLLBACK" ? "rollback de " + (registro.component ?? "?") : "",
        registro.target ? "objetivo " + registro.target : "",
        registro.releases && Object.keys(registro.releases).length
          ? Object.entries(registro.releases).map(([c, r]) => c + " " + r).join(", ")
          : (registro.release ? "release " + registro.release : ""),
        registro.failedStage ? "etapa " + registro.failedStage : "",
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
      echo "  arriba esté fallando: mira FRONTEND y BACKEND, que dicen qué está"
      echo "  corriendo ahora mismo."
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
echo "BACKUPS"
echo "-------"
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
