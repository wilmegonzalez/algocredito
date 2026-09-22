#!/usr/bin/env bash
#
# Respaldo de la aplicación: base de datos y documentos privados.
#
# Lo ejecuta `${APP_SLUG}-backup.timer` una vez al día. Escribe su resultado
# en BACKUP_STATUS_PATH, que el checklist de producción de la aplicación lee
# para saber si existe una copia reciente y si la restauración se probó.
#
# Uso:
#   backup.sh                 respaldo completo (base + documentos)
#   backup.sh --database      solo la base de datos
#   backup.sh --files         solo los documentos privados
#
# Requiere: pg_dump, tar, gzip, sha256sum.
set -Eeuo pipefail

# La identidad de la instancia —nombre, rutas, usuario, base de datos— se
# resuelve en un solo sitio. Sin ella, cambiar el nombre de la aplicación
# obligaba a editar este archivo y una docena más.
# shellcheck source=lib/identity.sh
source "$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)/lib/identity.sh"
# shellcheck source=lib/command.sh
source "$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)/lib/command.sh"

# ---------------------------------------------------------------------------
# El respaldo usa su propio entorno, lo lance quien lo lance.
#
# El temporizador le pasa APP_BACKUP_ENV_FILE apuntando a backup.env. El nombre
# APP_ENV_FILE continúa aceptado durante la transición.
# En ese archivo está el rol con BYPASSRLS. Ejecutado a mano esa variable no existe, así que
# caía al entorno de la aplicación —cuyo rol no puede saltarse la seguridad por
# fila— y fallaba con «El rol de la conexión no puede evitar RLS», pidiendo
# crear un rol que ya existía.
#
# Ahora se prefiere backup.env cuando está: es el archivo hecho para esto. El
# de la aplicación queda solo como último recurso, para instalaciones
# anteriores a que backup.env existiera.
# ---------------------------------------------------------------------------
if [[ -n "${APP_BACKUP_ENV_FILE:-${APP_ENV_FILE:-}}" ]]; then
  ENVIRONMENT_FILE="${APP_BACKUP_ENV_FILE:-$APP_ENV_FILE}"
elif [[ -r "$APP_ETC_DIR/backup.env" ]]; then
  ENVIRONMENT_FILE="$APP_ETC_DIR/backup.env"
else
  ENVIRONMENT_FILE="$APP_ENV_FILE"
fi
BACKUP_ROOT="${APP_BACKUP_ROOT:-${APP_BACKUP_ROOT:-$APP_BACKUP_DIR}}"
STATUS_PATH="${BACKUP_STATUS_PATH:-$APP_BACKUP_STATUS_FILE}"
# Siete días por defecto: esta copia es la red corta dentro del servidor.
# La retención larga y fuera de la máquina se maneja aparte.
RETENTION_DAYS="${APP_BACKUP_RETENTION_DAYS:-${APP_BACKUP_RETENTION_DAYS:-7}}"

log() { printf '[backup] %s\n' "$*" >&2; }
fail() { trap - ERR; log "ERROR: $*"; write_status false "$*"; exit 1; }

# El estado se escribe siempre, tanto en éxito como en fallo: un respaldo que
# falló en silencio es peor que no tener respaldo.
write_status() {
  local ok="$1" message="${2:-}"
  local previous_restore=''
  if [[ -f "$STATUS_PATH" ]]; then
    previous_restore="$(
      grep -o '"restoreTestedAt"[[:space:]]*:[[:space:]]*"[^"]*"' "$STATUS_PATH" \
        2>/dev/null || true
    )"
  fi
  mkdir -p "$(dirname "$STATUS_PATH")"
  {
    printf '{\n'
    printf '  "lastBackupAt": "%s",\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
    printf '  "lastBackupOk": %s,\n' "$ok"
    printf '  "databaseDump": "%s",\n' "${DATABASE_DUMP:-}"
    printf '  "filesArchive": "%s",\n' "${FILES_ARCHIVE:-}"
    printf '  "retentionDays": %s,\n' "$RETENTION_DAYS"
    if [[ -n "$message" ]]; then
      # El mensaje puede traer varias líneas y comillas —el aviso sobre RLS
      # las trae—. Sin aplanarlo, el archivo de estado dejaba de ser JSON
      # válido y el checklist de producción no podía leerlo: el respaldo
      # fallaba y, además, nadie se enteraba.
      local flat="${message//\\/\\\\}"
      flat="${flat//\"/\\\"}"
      flat="${flat//$'\n'/ }"
      flat="${flat//$'\r'/ }"
      flat="${flat//$'\t'/ }"
      printf '  "lastBackupError": "%s",\n' "$flat"
    fi
    if [[ -n "$previous_restore" ]]; then
      printf '  %s\n' "${previous_restore}"
    else
      printf '  "restoreTestedAt": null\n'
    fi
    printf '}\n'
  } > "$STATUS_PATH.tmp"
  mv "$STATUS_PATH.tmp" "$STATUS_PATH"
  chmod 0640 "$STATUS_PATH"
}

# Un fallo imprevisto —una variable ausente, una orden que devuelve error—
# terminaba el guion en silencio, sin mensaje y sin escribir el estado: desde
# fuera era indistinguible de un respaldo correcto. `set -E` ya estaba puesto;
# faltaba la trampa que lo aprovechara.
on_unexpected_error() {
  local line="$1"
  log "ERROR: fallo imprevisto en la línea $line."
  write_status false "fallo imprevisto en la línea $line"
  exit 1
}
trap 'on_unexpected_error "$LINENO"' ERR

MODE="all"
case "${1:-}" in
  --database) MODE="database" ;;
  --files) MODE="files" ;;
  '' ) MODE="all" ;;
  *) fail "Opción no reconocida: $1" ;;
esac

[[ -r "$ENVIRONMENT_FILE" ]] \
  || fail "No se puede leer el archivo de entorno $ENVIRONMENT_FILE."

# Solo se toman las dos variables necesarias; el resto del entorno no se
# carga para no arrastrar secretos innecesarios a este proceso.
DATABASE_URL="$(grep -E '^DATABASE_URL=' "$ENVIRONMENT_FILE" | head -1 | cut -d= -f2- || true)"
FILE_STORAGE_ROOT="$(
  grep -E '^FILE_STORAGE_ROOT=' "$ENVIRONMENT_FILE" | head -1 | cut -d= -f2- || true
)"
# Se quitan comillas dobles y simples: un archivo de entorno escrito a mano
# suele llevar unas u otras, y antes solo se quitaban las dobles. Con comillas
# simples la URL conservaba los apóstrofos, psql no podía conectar, y el error
# que se veía era otro por completo.
quitar_comillas() {
  local valor="$1"
  valor="${valor%\"}"; valor="${valor#\"}"
  valor="${valor%\'}"; valor="${valor#\'}"
  printf '%s' "$valor"
}
DATABASE_URL="$(quitar_comillas "$DATABASE_URL")"
FILE_STORAGE_ROOT="$(quitar_comillas "$FILE_STORAGE_ROOT")"

# El destino y la retención también se admiten desde el archivo de entorno:
# es donde alguien esperaría ponerlos, y antes se ignoraban en silencio —
# el respaldo acababa en la ruta por defecto sin avisar. La variable de
# entorno sigue teniendo precedencia para una corrida puntual.
ENV_BACKUP_ROOT="$(
  grep -E '^(APP|ALGOCREDITO)_BACKUP_ROOT=' "$ENVIRONMENT_FILE" | head -1 | cut -d= -f2- || true
)"
ENV_BACKUP_ROOT="$(quitar_comillas "$ENV_BACKUP_ROOT")"
if [[ -z "${APP_BACKUP_ROOT:-${APP_BACKUP_ROOT:-}}" && -n "$ENV_BACKUP_ROOT" ]]; then
  BACKUP_ROOT="$ENV_BACKUP_ROOT"
fi

ENV_RETENTION="$(
  grep -E '^(APP|ALGOCREDITO)_BACKUP_RETENTION_DAYS=' "$ENVIRONMENT_FILE" \
    | head -1 | cut -d= -f2- || true
)"
ENV_RETENTION="$(quitar_comillas "$ENV_RETENTION")"

ENV_STATUS_PATH="$(
  grep -E '^BACKUP_STATUS_PATH=' "$ENVIRONMENT_FILE" | head -1 | cut -d= -f2- || true
)"
ENV_STATUS_PATH="$(quitar_comillas "$ENV_STATUS_PATH")"
if [[ -z "${BACKUP_STATUS_PATH:-}" && -n "$ENV_STATUS_PATH" ]]; then
  STATUS_PATH="$ENV_STATUS_PATH"
fi
if [[ -z "${APP_BACKUP_RETENTION_DAYS:-${APP_BACKUP_RETENTION_DAYS:-}}" && -n "$ENV_RETENTION" ]]; then
  [[ "$ENV_RETENTION" =~ ^[0-9]+$ ]] \
    || fail "APP_BACKUP_RETENTION_DAYS debe ser un número de días."
  RETENTION_DAYS="$ENV_RETENTION"
fi

[[ -n "$DATABASE_URL" ]] || fail "DATABASE_URL no está definida."

TIMESTAMP="$(date -u +%Y%m%dT%H%M%SZ)"
mkdir -p "$BACKUP_ROOT/database" "$BACKUP_ROOT/files"
chmod 0700 "$BACKUP_ROOT"

DATABASE_DUMP=""
FILES_ARCHIVE=""

if [[ "$MODE" == "all" || "$MODE" == "database" ]]; then
  # La aplicación fuerza RLS en todas las tablas con datos de empresa
  # (FORCE ROW LEVEL SECURITY), y eso alcanza también al propietario de la
  # tabla. Un `pg_dump` con el rol de la aplicación lee cero filas o falla a
  # mitad del volcado, produciendo un respaldo incompleto que solo se
  # descubre el día que hace falta restaurarlo.
  #
  # Por eso se comprueba ANTES de volcar: el respaldo exige un rol con
  # BYPASSRLS.
  # El error de psql no se descarta: distinguir «no puedo conectar» de «el rol
  # no evita RLS» es la diferencia entre revisar la contraseña o revisar los
  # permisos. Ocultarlo mandó a perseguir el problema equivocado dos veces.
  ERROR_CONEXION="$(mktemp)"
  SALIDA_CONEXION="$(mktemp)"
  app_command_capture "$SALIDA_CONEXION" "$ERROR_CONEXION" \
    psql "$DATABASE_URL" -Atqc \
    "SELECT rolbypassrls FROM pg_roles WHERE rolname = current_user"
  ESTADO_CONEXION="$APP_COMMAND_EXIT_CODE"
  BACKUP_ROLE_BYPASSES_RLS="$(cat "$SALIDA_CONEXION")"
  rm -f "$SALIDA_CONEXION"
  if (( ESTADO_CONEXION != 0 )); then
    DETALLE="$(app_sanitize_diagnostic "$ERROR_CONEXION" 3)"
    rm -f "$ERROR_CONEXION"
    fail "No se pudo conectar a la base para respaldarla.

$DETALLE

Revisa DATABASE_URL en $ENVIRONMENT_FILE: el valor no lleva comillas y el
usuario, la contraseña y el puerto tienen que ser los del rol de respaldo."
  fi
  if [[ -s "$ERROR_CONEXION" ]]; then
    DETALLE="$(app_sanitize_diagnostic "$ERROR_CONEXION" 3)"
    log "AVISO: psql terminó correctamente con diagnóstico: ${DETALLE//$'\n'/ }"
  fi
  rm -f "$ERROR_CONEXION"
  if [[ "$BACKUP_ROLE_BYPASSES_RLS" != "t" ]]; then
    fail "El rol de la conexión no puede evitar la seguridad por fila (RLS), \
así que el respaldo saldría incompleto.

Crea un rol de respaldo con un superusuario y apunta DATABASE_URL a él:

  CREATE ROLE ${APP_SLUG}_backup LOGIN PASSWORD '<clave-larga-y-unica>'
    NOSUPERUSER NOCREATEDB NOCREATEROLE BYPASSRLS;
  GRANT CONNECT ON DATABASE <base> TO ${APP_SLUG}_backup;
  GRANT USAGE ON SCHEMA public TO ${APP_SLUG}_backup;
  GRANT SELECT ON ALL TABLES IN SCHEMA public TO ${APP_SLUG}_backup;
  ALTER DEFAULT PRIVILEGES FOR ROLE ${APP_SLUG}_migrator IN SCHEMA public
    GRANT SELECT ON TABLES TO ${APP_SLUG}_backup;

El FOR ROLE no sobra: sin el, los privilegios por defecto solo cubren lo que
cree quien ejecuta la sentencia, y el respaldo perderia el acceso a cada tabla
que anada una migracion futura.

Ese rol solo lee: no puede escribir ni administrar la base."
  fi

  DATABASE_DUMP="$BACKUP_ROOT/database/$APP_SLUG-$TIMESTAMP.dump"
  log "Respaldando la base de datos en $DATABASE_DUMP"
  # Formato custom: permite restauración selectiva y verificación con pg_restore -l.
  pg_dump --format=custom --no-owner --no-privileges \
    --file="$DATABASE_DUMP" "$DATABASE_URL" \
    || fail "pg_dump falló."
  # Integridad: si el índice del dump no se puede leer, el archivo no sirve.
  pg_restore --list "$DATABASE_DUMP" > /dev/null \
    || fail "El respaldo de la base de datos está corrupto."
  # El manifiesto guarda solo el nombre del archivo, no su ruta completa.
  #
  # `sha256sum archivo` escribe la ruta tal como se la pasaron, y aquí era
  # absoluta. `sha256sum --check` busca entonces esa ruta exacta, así que mover
  # el dump y su .sha256 a otro sitio —a un disco externo, a otra máquina, a la
  # copia fuera del servidor— rompía la comprobación de un archivo íntegro. Y
  # en el peor caso, si en la ruta original quedaba otro archivo, verificaba
  # ese en vez del que se tenía delante.
  #
  # Con el nombre a secas, el par dump + .sha256 se puede llevar a cualquier
  # parte y comprobarse desde su propio directorio.
  ( cd "$(dirname "$DATABASE_DUMP")" \
    && sha256sum "$(basename "$DATABASE_DUMP")" > "$(basename "$DATABASE_DUMP").sha256" )
  chmod 0600 "$DATABASE_DUMP" "$DATABASE_DUMP.sha256"
  log "Base de datos respaldada y verificada."
fi

if [[ "$MODE" == "all" || "$MODE" == "files" ]]; then
  if [[ -d "$FILE_STORAGE_ROOT" ]]; then
    FILES_ARCHIVE="$BACKUP_ROOT/files/documents-$TIMESTAMP.tar.gz"
    log "Respaldando documentos privados en $FILES_ARCHIVE"
    tar --create --gzip --file="$FILES_ARCHIVE" \
      --directory="$FILE_STORAGE_ROOT" . \
      || fail "El respaldo de documentos falló."
    # `-tzf` funciona igual en GNU tar y en bsdtar; `--test` solo en GNU y
    # hacía fallar la verificación de un archivo que estaba perfecto.
    tar -tzf "$FILES_ARCHIVE" > /dev/null \
      || fail "El archivo de documentos está corrupto."
    # Igual que el de la base: nombre relativo, para que el archivo y su
    # comprobante viajen juntos a donde haga falta.
    ( cd "$(dirname "$FILES_ARCHIVE")" \
      && sha256sum "$(basename "$FILES_ARCHIVE")" > "$(basename "$FILES_ARCHIVE").sha256" )
    chmod 0600 "$FILES_ARCHIVE" "$FILES_ARCHIVE.sha256"
    log "Documentos respaldados y verificados."
  else
    log "AVISO: $FILE_STORAGE_ROOT no existe; se omiten los documentos."
  fi
fi

# Retención: se borran las copias más antiguas que el período configurado.
#
# El error no se descarta. Antes iba a /dev/null: si la limpieza fallaba
# —permisos, disco lleno, un archivo en uso— nadie se enteraba y las copias se
# acumulaban hasta llenar el disco, que es justo cuando dejan de hacerse copias
# nuevas. Un fallo aquí no aborta el respaldo, que ya está hecho y verificado,
# pero se dice.
purgar_antiguas() {
  local directorio="$1"
  [[ -d "$directorio" ]] || return 0
  if ! find "$directorio" -type f -mtime "+$RETENTION_DAYS" -delete; then
    log "AVISO: no se pudieron borrar copias antiguas en $directorio." \
        "Revisa el espacio libre: sin limpieza, el disco acaba lleno y" \
        "entonces dejan de hacerse respaldos nuevos."
  fi
}
purgar_antiguas "$BACKUP_ROOT/database"
purgar_antiguas "$BACKUP_ROOT/files"

write_status true
log "Respaldo completo. Estado escrito en $STATUS_PATH."
