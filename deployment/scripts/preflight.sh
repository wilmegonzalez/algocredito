#!/usr/bin/env bash
#
# Comprobación del anfitrión antes de instalar o actualizar.
#
# Cada comprobación de este archivo corresponde a un fallo que ocurrió de
# verdad en un despliegue y costó tiempo diagnosticar. Están recogidas de las
# guías de instalación manual, donde vivían como prosa que había que recordar
# leer. Aquí se ejecutan.
#
# Distingue dos niveles a propósito:
#
#   BLOQUEO — el despliegue fallaría o dejaría el sistema en mal estado.
#   AVISO   — funcionará, pero alguien va a perder una tarde. Sale en el
#             informe y no detiene nada.
#
# Tratar todo como bloqueo obligaría a desactivar el guardián entero para
# seguir adelante con una advertencia menor, y entonces deja de guardar nada.
#
# Uso:
#   preflight.sh --update     comprueba lo necesario para actualizar
#   preflight.sh --install    comprueba lo necesario para una instalación nueva
#   preflight.sh --quiet      solo informa de problemas
set -Eeuo pipefail

# La identidad de la instancia —nombre, rutas, usuario, base de datos— se
# resuelve en un solo sitio. Sin ella, cambiar el nombre de la aplicación
# obligaba a editar este archivo y una docena más.
# shellcheck source=lib/locale.sh
source "$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)/lib/locale.sh"
# shellcheck source=lib/identity.sh
source "$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)/lib/identity.sh"
# shellcheck source=lib/layout.sh
source "$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)/lib/layout.sh"
# shellcheck source=lib/version-floors.sh
source "$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)/lib/version-floors.sh"

MODE=update
QUIET=false
RESUME_MAINTENANCE=false
for argument in "$@"; do
  case "$argument" in
    --install) MODE=install ;;
    --update)  MODE=update ;;
    --resume-maintenance) RESUME_MAINTENANCE=true ;;
    --quiet)   QUIET=true ;;
    -h|--help)
      sed -n '2,24p' "$0" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *) echo "Argumento desconocido: $argument" >&2; exit 2 ;;
  esac
done
[[ "$RESUME_MAINTENANCE" == "false" || "$MODE" == update ]] || exit 2

PREFLIGHT_SELFTEST=false
if [[ "$MODE" == "install" && "${APP_PREFLIGHT_SELFTEST:-${APP_PREFLIGHT_SELFTEST:-}}" == "1" ]]; then
  PREFLIGHT_SELFTEST=true
fi
PREFLIGHT_MANAGE_SWAP="${PREFLIGHT_MANAGE_SWAP:-true}"
[[ "$PREFLIGHT_MANAGE_SWAP" == "true" || "$PREFLIGHT_MANAGE_SWAP" == "false" ]] || {
  echo "PREFLIGHT_MANAGE_SWAP debe ser true o false." >&2
  exit 64
}

BLOCKERS=0
WARNINGS=0

ok()      { [[ "$QUIET" == "true" ]] || printf '  OK      %s\n' "$*"; }
warn()    { printf '  AVISO   %s\n' "$*"; WARNINGS=$((WARNINGS + 1)); }
blocker() { printf '  BLOQUEO %s\n' "$*" >&2; BLOCKERS=$((BLOCKERS + 1)); }
section() { [[ "$QUIET" == "true" ]] || printf '\n%s\n' "$*"; }

# ---------------------------------------------------------------------------
# Sistema operativo
# ---------------------------------------------------------------------------
section "Sistema"

os_release="${APP_OS_RELEASE_FILE:-${APP_OS_RELEASE_FILE:-/etc/os-release}}"
if [[ "$PREFLIGHT_SELFTEST" == "true" ]]; then
  ok "Debian ${APP_TEST_DEBIAN_VERSION:-12} simulado para prueba en seco."
elif [[ -r "$os_release" ]]; then
  # shellcheck disable=SC1091
  source "$os_release"
  if [[ "${ID:-}" != "debian" ]]; then
    blocker "Solo Debian está soportado; este es ${ID:-desconocido}."
  else
    case "${VERSION_ID%%.*}" in
      13) ok "Debian ${VERSION_ID}." ;;
      12)
        # Debian 12 trae PostgreSQL 15 en sus repositorios y el producto exige
        # el 17. Se puede instalar igual, pero hay que decir de dónde saldrá el
        # 17 antes de que apt falle buscando un paquete que ahí no existe.
        ok "Debian ${VERSION_ID}."
        warn "Debian 12 no trae PostgreSQL $APP_POSTGRES_MAJOR_FLOOR: añade el repositorio PGDG o usa una base remota que ya lo tenga."
        ;;
      *) blocker "Debian ${VERSION_ID:-desconocido} no soportado; usa 12 o 13." ;;
    esac
  fi
else
  blocker "No se encontró /etc/os-release."
fi

# identity.sh conservó el entorno recibido y luego activó C.UTF-8. Así se
# detecta el defecto original sin permitir que sus warnings contaminen las
# comprobaciones siguientes.
section "Locale"
locale_session_issues="$(app_locale_environment_issues original)"
if [[ -n "$locale_session_issues" ]]; then
  warn "Locale inconsistente recibido; esta ejecución fue normalizada a $LANG: ${locale_session_issues//$'\n'/, }."
else
  ok "Locale recibido consistente."
fi

if app_locale_available "$APP_SYSTEM_LOCALE"; then
  ok "$APP_SYSTEM_LOCALE disponible."
else
  blocker "$APP_SYSTEM_LOCALE no está disponible en el servidor."
fi

locale_config_file="${APP_LOCALE_CONFIG_FILE:-/etc/default/locale}"
locale_config_issues="$(app_locale_file_issues "$locale_config_file")"
if [[ -z "$locale_config_issues" ]]; then
  ok "$locale_config_file consistente."
elif [[ "$MODE" == "install" ]]; then
  ok "$locale_config_file será normalizado por Ansible: ${locale_config_issues//$'\n'/, }."
else
  blocker "$locale_config_file contiene locale inválido: ${locale_config_issues//$'\n'/, }."
fi

# La fecha operativa de cada empresa sale de su zona horaria, no de la del
# servidor. Pero un servidor fuera de UTC desplaza los registros de auditoría
# y las comparaciones entre nodos, y eso solo se nota al investigar un
# incidente, que es el peor momento.
timezone="$(timedatectl show --property=Timezone --value 2>/dev/null || echo desconocida)"
if [[ "$timezone" == "UTC" || "$timezone" == "Etc/UTC" ]]; then
  ok "Zona horaria del servidor en UTC."
else
  warn "El servidor está en $timezone; se recomienda UTC."
fi

reloj_sincronizado="$(timedatectl show --property=NTPSynchronized --value 2>/dev/null || true)"
if grep -q yes <<< "$reloj_sincronizado"; then
  ok "Reloj sincronizado."
else
  # Un reloj desviado rompe la validación de tokens y las firmas M2M, que
  # llevan marca de tiempo y ventana de expiración.
  warn "El reloj no está sincronizado; instala y habilita systemd-timesyncd."
fi

# ---------------------------------------------------------------------------
# Memoria y disco
# ---------------------------------------------------------------------------
section "Recursos"

meminfo="${APP_MEMINFO_FILE:-/proc/meminfo}"
memory_kb="$(awk '/MemTotal/ {print $2; exit}' "$meminfo" 2>/dev/null || true)"
swap_kb="$(awk '/SwapTotal/ {print $2; exit}' "$meminfo" 2>/dev/null || true)"
memory_mb=$(( ${memory_kb:-0} / 1024 ))
swap_mb=$(( ${swap_kb:-0} / 1024 ))

if (( memory_mb == 0 )); then
  warn "No se pudo leer la memoria del sistema."
elif (( memory_mb >= 8192 )); then
  ok "Memoria: ${memory_mb} MB."
elif (( swap_mb >= 3584 )); then
  ok "Memoria: ${memory_mb} MB con ${swap_mb} MB de swap."
elif [[ "$MODE" == "install" && "$PREFLIGHT_MANAGE_SWAP" == "true" ]]; then
  swap_file="${APP_SWAP_FILE:-/swapfile}"
  if [[ "$PREFLIGHT_SELFTEST" != "true" && -e "$swap_file" ]]; then
    swap_state=inactivo
    if awk -v target="$swap_file" 'NR > 1 && $1 == target { found=1 } END { exit !found }' /proc/swaps; then
      swap_state=activo
    fi
    blocker "$swap_file ya existe ($swap_state), pero el swap total es insuficiente. No se sobrescribirá; corrígelo antes de instalar."
  else
    ok "Memoria: ${memory_mb} MB; Ansible creará 4 GB de swap durante la instalación."
  fi
else
  blocker "Memoria ${memory_mb} MB y swap ${swap_mb} MB. Activa MANAGE_SWAP=true o prepara al menos 3.5 GB de swap."
fi

for path in $APP_OPT_DIR $APP_STATE_DIR $APP_BACKUP_DIR; do
  [[ -d "$path" ]] || continue
  free_mb=$(( $(df -Pk "$path" | awk 'NR==2 {print $4}') / 1024 ))
  if (( free_mb < 2048 )); then
    blocker "Solo quedan ${free_mb} MB libres en $path; el release y el respaldo no caben."
  elif (( free_mb < 5120 )); then
    warn "Quedan ${free_mb} MB libres en $path; justo para varias versiones."
  else
    ok "Espacio en $path: ${free_mb} MB libres."
  fi
done

# ---------------------------------------------------------------------------
# Herramientas
# ---------------------------------------------------------------------------
section "Herramientas"

if [[ "$MODE" == "install" ]]; then
  # Requisitos externos reales del bootstrap. Node.js, npm, clientes de
  # PostgreSQL, rsync, curl y servicios los instala el propio proceso.
  required_commands=(bash awk grep sed sort find xargs sha256sum locale)
  [[ "$PREFLIGHT_SELFTEST" == "true" ]] || required_commands+=(apt-get dpkg flock)
else
  # Una actualización opera sobre una instalación existente: aquí sí deben
  # estar presentes todas las herramientas administradas previamente.
  required_commands=(curl node npm psql pg_dump pg_restore rsync sha256sum systemctl tar unzip locale)
fi

for command_name in "${required_commands[@]}"; do
  if command -v "$command_name" >/dev/null 2>&1; then
    ok "$command_name disponible."
  else
    blocker "Falta $command_name."
  fi
done

# ---------------------------------------------------------------------------
# Versiones base
#
# Se comprueban antes de tocar nada. PostgreSQL es el que rompe más tarde y
# peor: el baseline se publica con pg_dump 17 y `pg_restore` 16 o anterior no
# sabe leer su cabecera, de modo que la instalación no falla al empezar sino a
# mitad de la restauración y con un error que no dice qué hacer.
# ---------------------------------------------------------------------------
for pg_tool in psql pg_dump pg_restore; do
  if command -v "$pg_tool" >/dev/null 2>&1; then
    pg_tool_major="$(app_pg_tool_major "$pg_tool" || true)"
    if app_version_meets "$pg_tool_major" "$APP_POSTGRES_MAJOR_FLOOR"; then
      ok "$pg_tool $pg_tool_major."
    else
      blocker "$pg_tool ${pg_tool_major:-desconocido}; se exige PostgreSQL $APP_POSTGRES_MAJOR_FLOOR o superior."
    fi
  fi
done

if [[ "$MODE" == "update" ]] && command -v node >/dev/null 2>&1; then
  node_major="$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)"
  expected_major="$(cat $APP_ETC_DIR/node-major 2>/dev/null || echo 24)"
  if [[ "$node_major" == "$expected_major" ]]; then
    ok "Node.js $node_major."
  else
    # Una versión mayor distinta reconstruye módulos nativos de otra forma y
    # el backend puede arrancar y fallar más tarde, no al instalar.
    blocker "Node.js mayor $node_major; se espera $expected_major."
  fi
fi

# ---------------------------------------------------------------------------
# Puertos y red
# ---------------------------------------------------------------------------
section "Red"

if command -v ss >/dev/null 2>&1; then
  # 3000 y 5432 nunca deben escuchar fuera de loopback: Nginx es el único
  # punto público.
  for port in 3000 5432; do
    exposed="$(ss -lntH "sport = :$port" 2>/dev/null \
      | awk '{print $4}' | grep -vE '^(127\.0\.0\.1|\[::1\]|localhost)' || true)"
    if [[ -n "$exposed" ]]; then
      blocker "El puerto $port escucha fuera de loopback: $exposed"
    else
      ok "El puerto $port no está expuesto."
    fi
  done
else
  warn "Sin 'ss' no se puede comprobar la exposición de puertos."
fi

if [[ "$MODE" == "install" ]] && command -v ss >/dev/null 2>&1; then
  for port in 80 443; do
    # En una adopción o actualización heredada es normal que el Nginx ya
    # instalado atienda ambos puertos. Antes se informaba falsamente que no
    # podría tomarlos, aunque fuera exactamente el servicio esperado.
    puerto_en_escucha="$(ss -lntpH "sport = :$port" 2>/dev/null || true)"
    if grep -q . <<< "$puerto_en_escucha"; then
      if grep -Fqi '"nginx"' <<< "$puerto_en_escucha"; then
        ok "El puerto $port ya lo atiende Nginx; se reutilizará durante la actualización."
      else
        proceso="$(sed -nE 's/.*users:\(\(\"([^\"]+)\".*/\1/p' \
          <<< "$puerto_en_escucha" | head -1)"
        warn "El puerto $port está ocupado por ${proceso:-otro proceso}; verifica que no compita con Nginx."
      fi
    else
      ok "El puerto $port está libre."
    fi
  done
fi

# ---------------------------------------------------------------------------
# Servicios en marcha (solo al actualizar)
# ---------------------------------------------------------------------------
if [[ "$MODE" == "update" ]]; then
  section "Servicios"

  # -------------------------------------------------------------------------
  # La misma lista, y la misma política, que verify-installation.sh.
  #
  # Aquí faltaban `clamav-freshclam` y las comprobaciones de `is-enabled`.
  # `verify-installation.sh` las exige y aborta si no se cumplen, pero corre
  # **después** de migrar la base y activar el release. El resultado era el
  # peor orden posible: preflight daba paso, las migraciones se aplicaban, el
  # symlink cambiaba, y entonces verify fallaba por un servicio deshabilitado
  # que se podía haber mirado media hora antes. El rollback devuelve la
  # aplicación anterior, pero la base ya está migrada.
  #
  # Todo lo que verify trata como fatal se trata aquí como bloqueo. Que un
  # mismo requisito sea aviso antes y fatal después es lo que producía ese
  # orden.
  # -------------------------------------------------------------------------
  for unit in postgresql nginx clamav-daemon clamav-freshclam ${APP_SLUG}-api; do
    if [[ "$unit" == "${APP_SLUG}-api" && "$RESUME_MAINTENANCE" == "true" ]]; then
      if [[ "$(systemctl show "$unit" -p LoadState --value)" == loaded &&
            "$(systemctl show "$unit" -p ActiveState --value)" == inactive ]]; then
        ok "$unit detenido para reanudar el mantenimiento."
      else
        blocker "$unit debe estar instalado y detenido para reanudar."
      fi
      continue
    fi
    if systemctl is-active --quiet "$unit" 2>/dev/null; then
      ok "$unit activo."
    else
      blocker "$unit no está activo (verify-installation.sh también lo exige)."
    fi
  done

  # Activo ahora no es lo mismo que activo tras el próximo reinicio, y verify
  # comprueba las dos cosas.
  for unit in nginx clamav-daemon clamav-freshclam; do
    if systemctl is-enabled --quiet "$unit" 2>/dev/null; then
      ok "$unit habilitado."
    else
      blocker "$unit no está habilitado; no arrancaría tras un reinicio."
    fi
  done

  # Una configuración de Nginx inválida no impide que el servicio siga
  # corriendo con la anterior en memoria: el fallo aparece al recargar, que es
  # justo lo que hace el despliegue.
  if command -v nginx >/dev/null 2>&1; then
    if nginx -t >/dev/null 2>&1; then
      ok "La configuración de Nginx es válida."
    else
      blocker "La configuración de Nginx es inválida; la recarga fallará."
    fi
  fi

  # ClamAV rechaza los archivos si sus firmas no se cargaron: el síntoma en la
  # aplicación es que toda subida falla, sin decir que el motivo es el
  # antivirus.
  if command -v clamdscan >/dev/null 2>&1; then
    if clamdscan --version >/dev/null 2>&1; then
      ok "clamdscan responde."
    else
      blocker "clamdscan no responde; las subidas de archivos fallarán."
    fi
  fi

  section "Instalación existente"

  if [[ "$(app_layout_state)" != empty ]]; then
    if app_layout_active_ready; then
      if [[ "$(app_layout_state)" == unified ]]; then
        ok "Release activo: $(basename "$(app_layout_current_release)")."
      else
        ok "Activo con el layout anterior; update.sh lo convertirá."
      fi
    else
      blocker "El backend o el frontend activos están incompletos."
    fi
  else
    blocker "No hay aplicación activa en $APP_OPT_DIR. Esto no es una actualización."
  fi

  for env_file in $APP_ENV_FILE $APP_MIGRATION_ENV_FILE; do
    if [[ -r "$env_file" ]]; then
      permission="$(stat -c '%a' "$env_file")"
      case "$env_file:$permission" in
        */migration.env:600) ok "$env_file con permisos $permission." ;;
        */migration.env:*)   blocker "$env_file debe ser 600; es $permission." ;;
        *:600|*:640)         ok "$env_file con permisos $permission." ;;
        *)                   blocker "$env_file tiene permisos inseguros: $permission." ;;
      esac
    else
      blocker "No se puede leer $env_file."
    fi
  done

  # ---------------------------------------------------------------------------
  # Base de datos
  # ---------------------------------------------------------------------------
  section "Base de datos"

  if [[ -r $APP_ENV_FILE ]]; then
    # Se lee en un subshell para no dejar la contraseña en el entorno de este
    # proceso más tiempo del necesario.
    database_state="$(
      set -a
      # shellcheck disable=SC1091
      source $APP_ENV_FILE
      set +a
      psql "${DATABASE_URL:-}" -X -v ON_ERROR_STOP=1 -Atqc \
        "WITH state AS (
           SELECT coalesce(max(version),0)::int current_version,
                  count(*) FILTER (WHERE name ~ '^baseline_v[0-9]{3,}$')::int baseline_count,
                  max(version) FILTER (WHERE name ~ '^baseline_v[0-9]{3,}$')::int baseline_version,
                  max(substring(name FROM 'baseline_v([0-9]+)')::int)
                    FILTER (WHERE name ~ '^baseline_v[0-9]{3,}$')::int baseline_name_version,
                  min(version)::int minimum_version
             FROM schema_migrations
         )
         SELECT current_version::text || '|' || (
           SELECT count(*)::text FROM generate_series(
             CASE WHEN baseline_count = 1 THEN baseline_version ELSE 1 END,
             current_version
           ) AS expected
           WHERE NOT EXISTS (
             SELECT 1 FROM schema_migrations WHERE version = expected
           )
         ) || '|' || (
           baseline_count > 1 OR (
             baseline_count = 1 AND (
               baseline_version <> baseline_name_version
               OR minimum_version < baseline_version
             )
           )
         )::text FROM state" 2>/dev/null || echo 'error'
    )"
    if [[ "$database_state" == "error" || -z "$database_state" ]]; then
      blocker "No se pudo consultar schema_migrations con la URL de runtime."
    else
      schema_version="${database_state%%|*}"
      remaining_state="${database_state#*|}"
      schema_gaps="${remaining_state%%|*}"
      baseline_invalid="${remaining_state##*|}"
      ok "Esquema en la versión $schema_version."
      if [[ "$baseline_invalid" == "true" ]]; then
        blocker "El ledger de migraciones contiene un baseline inválido."
      elif [[ "$schema_gaps" != "0" ]]; then
        blocker "Faltan $schema_gaps migraciones intermedias; el backend no arrancará."
      else
        ok "La secuencia de migraciones no tiene huecos."
      fi
    fi
  fi

  # ---------------------------------------------------------------------------
  # Respaldos
  # ---------------------------------------------------------------------------
  section "Respaldos"

  status_path="${BACKUP_STATUS_PATH:-$APP_BACKUP_STATUS_FILE}"
  # El temporizador se comprueba antes que el archivo de estado. Sin unidad no
  # hay respaldo, y el archivo tampoco existe: mirar solo el archivo hacía
  # parecer que faltaba un respaldo puntual cuando lo que faltaba era todo el
  # mecanismo. Esta instalación estuvo meses así sin que nadie lo viera.
  # Ver la nota de verify-installation.sh: `grep -q` tras una tubería con
  # `pipefail` informa de que no existe algo que sí está instalado.
  unidades_respaldo="$(systemctl list-unit-files "${APP_SLUG}-backup.timer" 2>/dev/null || true)"
  if grep -q "${APP_SLUG}-backup.timer" <<< "$unidades_respaldo"; then
    if systemctl is-enabled --quiet "${APP_SLUG}-backup.timer" 2>/dev/null; then
      ok "El temporizador de respaldo está habilitado."
    else
      # Aviso, no bloqueo: desplegar sin respaldo automático es una decisión
      # legítima —los respaldos pueden llevarse a nivel de máquina virtual con
      # otra herramienta— y no le corresponde a este script tomarla.
      #
      # Lo que sí importa es que la política sea **la misma** aquí y en
      # verify-installation.sh. Antes era aviso aquí y fatal allí, y allí corre
      # después de migrar y activar: el despliegue avanzaba, tocaba la base y
      # entonces se declaraba fallido por algo que ya se sabía media hora
      # antes. El problema nunca fue la clasificación, sino que hubiera dos.
      warn "${APP_SLUG}-backup.timer existe pero no está habilitado: no correrá."
      warn "  Nada respaldará esta instalación de forma automática."
    fi
  else
    warn "No existe ${APP_SLUG}-backup.timer: nada respalda esta instalación."
    warn "  Si los respaldos se llevan fuera de esta máquina, es lo esperado."
  fi

  # El servicio, aparte del temporizador: el temporizador puede existir y
  # apuntar a una unidad que no se instaló.
  unidad_respaldo="$(systemctl list-unit-files "${APP_SLUG}-backup.service" 2>/dev/null || true)"
  if grep -q "${APP_SLUG}-backup.service" <<< "$unidad_respaldo"; then
    ok "La unidad de respaldo está instalada."
  else
    warn "No existe ${APP_SLUG}-backup.service; el temporizador no tiene qué lanzar."
  fi

  if [[ -r "$status_path" ]]; then
    # Se lee el valor, no la presencia de la clave. `backup.sh` siempre escribe
    # `"restoreTestedAt": null`, así que comprobar que la clave existiera daba
    # por buena una prueba de restauración que nunca se hizo.
    restore_tested="$(
      sed -nE 's/.*"restoreTestedAt"[[:space:]]*:[[:space:]]*"([^"]+)".*/\1/p' \
        "$status_path" | head -1
    )"
    if [[ -n "$restore_tested" ]]; then
      ok "Restauración probada el $restore_tested."
    else
      # Un respaldo que nadie ha restaurado nunca es una suposición, no un
      # respaldo. Es aviso y no bloqueo porque probarlo exige una ventana.
      warn "Ningún respaldo se ha restaurado nunca. Ejecuta restore.sh --test antes de seguir."
    fi

    # La clave es `lastBackupAt`, que es la que escribe `backup.sh`. Antes se
    # buscaba `completedAt`, que no existe, así que esta línea no salía nunca.
    last_backup="$(
      sed -nE 's/.*"lastBackupAt"[[:space:]]*:[[:space:]]*"([^"]+)".*/\1/p' \
        "$status_path" | head -1
    )"
    # Y su resultado: un respaldo que falla cada noche deja archivo de estado
    # igual, con la fecha puesta y `lastBackupOk` en false.
    if grep -q '"lastBackupOk"[[:space:]]*:[[:space:]]*true' "$status_path"; then
      ok "Último respaldo correcto${last_backup:+: $last_backup}."
    else
      backup_error="$(
        sed -nE 's/.*"lastBackupError"[[:space:]]*:[[:space:]]*"([^"]{0,120}).*/\1/p' \
          "$status_path" | head -1
      )"
      warn "El último respaldo falló${last_backup:+ ($last_backup)}. ${backup_error}"
    fi
  else
    warn "No existe $status_path; no consta ningún respaldo."
  fi
fi

# ---------------------------------------------------------------------------
# Resultado
# ---------------------------------------------------------------------------
printf '\n'
if (( BLOCKERS > 0 )); then
  printf 'Preflight: %d bloqueo(s) y %d aviso(s). No continúes.\n' "$BLOCKERS" "$WARNINGS" >&2
  exit 1
fi
if (( WARNINGS > 0 )); then
  printf 'Preflight: sin bloqueos, %d aviso(s). Revísalos antes de seguir.\n' "$WARNINGS"
else
  printf 'Preflight: todo correcto.\n'
fi
