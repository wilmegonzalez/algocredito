# Identidad de la instancia: de dónde sale el nombre y qué se deriva de él.
#
# Este archivo se incluye con `source`; no se ejecuta.
#
# Todo el despliegue —rutas, usuario de sistema, base de datos, unidades de
# systemd, sitio de Nginx, cookies— cuelga de un único identificador. Antes
# estaba escrito literalmente en cada archivo, así que cambiar el nombre de la
# aplicación significaba editar decenas de sitios y confiar en no olvidar
# ninguno. Aquí se declara una vez y lo demás se deriva.
#
# ¿POR QUÉ UN ANCLA EN RUTA FIJA?
#
# Hay un problema de huevo y gallina: si la configuración vive en /etc/<nombre>
# y el nombre está dentro de esa configuración, no se puede encontrar sin
# saberlo antes. Se resuelve con un archivo diminuto en una ruta neutra que no
# cambia nunca —`/etc/app-instance.conf`— cuyo único trabajo es decir cómo se
# llama esta instancia. Es lo único del sistema que no se renombra.
#
# ORDEN DE RESOLUCIÓN
#
#   1. La variable de entorno APP_SLUG, si viene puesta. Permite instalar y
#      probar sin tocar el sistema.
#   2. El ancla /etc/app-instance.conf, que escribe el instalador.
#   3. Una instalación heredada detectada conserva 'algocredito'.
#   4. Una instalación nueva usa 'algocredito'.

# Captura el locale recibido antes de normalizarlo. Preflight puede informar
# el valor defectuoso sin permitir que contamine Perl, APT, PostgreSQL o npm.
# shellcheck source=locale.sh
source "$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)/locale.sh"

APP_INSTANCE_ANCHOR="${APP_INSTANCE_ANCHOR:-/etc/app-instance.conf}"

# Un identificador que va a ser nombre de usuario Linux, nombre de base de
# datos y nombre de unidad de systemd a la vez. El conjunto de caracteres es
# la intersección de lo que los tres admiten sin comillas ni escapes.
app_identity_valid_slug() {
  [[ "$1" =~ ^[a-z][a-z0-9]{1,30}$ ]]
}

app_identity_load() {
  if [[ -z "${APP_SLUG:-}" && -r "$APP_INSTANCE_ANCHOR" ]]; then
    # Se lee con `sed` y no con `source` a propósito: el ancla es un archivo
    # de datos, no un script, y no debe poder ejecutar nada.
    APP_SLUG="$(
      sed -nE 's/^[[:space:]]*APP_SLUG[[:space:]]*=[[:space:]]*"?([a-z0-9]+)"?[[:space:]]*$/\1/p' \
        "$APP_INSTANCE_ANCHOR" | head -1
    )"
    APP_DISPLAY_NAME="${APP_DISPLAY_NAME:-$(
      sed -nE 's/^[[:space:]]*APP_DISPLAY_NAME[[:space:]]*=[[:space:]]*"?(.*[^"])"?[[:space:]]*$/\1/p' \
        "$APP_INSTANCE_ANCHOR" | head -1
    )}"
  fi

  if [[ -z "${APP_SLUG:-}" ]]; then
    # Instalación heredada: una máquina instalada cuando la aplicación se
    # llamaba PrestaFlow conserva sus rutas y su base. Adoptar su
    # identificador es lo que permite actualizarla sin moverle nada de sitio.
    # Estos dos nombres son datos sobre el pasado, no marca viva.
    if [[ -e "${APP_ROOT_PREFIX:-}/etc/prestaflow/prestaflow.env" \
          || -e "${APP_ROOT_PREFIX:-}/opt/prestaflow/current" ]]; then
      APP_SLUG="prestaflow"
    else
      APP_SLUG="algocredito"
    fi
  fi
  if ! app_identity_valid_slug "$APP_SLUG"; then
    echo "El identificador de instancia '$APP_SLUG' no es válido." >&2
    echo "  Debe empezar por letra minúscula y usar solo letras y números," >&2
    echo "  entre 2 y 31 caracteres. Es a la vez usuario Linux, nombre de" >&2
    echo "  base de datos y nombre de unidad systemd." >&2
    return 64
  fi
  if [[ "${APP_DISPLAY_NAME:-}" == "AlgoCredito" || -z "${APP_DISPLAY_NAME:-}" ]]; then
    APP_DISPLAY_NAME="AlgoCredito"
  fi

  # --- Rutas -------------------------------------------------------------
  # ------------------------------------------------------------------------
  # Prefijo de raíz. Vacío en cualquier uso real.
  #
  # Existe para que las pruebas puedan montar una instalación completa dentro
  # de un directorio temporal y ejercitar los scripts de verdad, en vez de
  # comprobar su texto. `install.sh` fue durante mucho tiempo el único script
  # sin prueba de extremo a extremo, y por eso dos cambios seguidos lo
  # rompieron sin que nada avisara.
  #
  # Sin la variable, `${APP_ROOT_PREFIX:-}` es cadena vacía y todas las rutas
  # quedan exactamente como estaban.
  # ------------------------------------------------------------------------
  local raiz="${APP_ROOT_PREFIX:-}"
  APP_ETC_DIR="$raiz/etc/$APP_SLUG"
  APP_OPT_DIR="$raiz/opt/$APP_SLUG"
  APP_STATE_DIR="$raiz/var/lib/$APP_SLUG"
  APP_LOG_DIR="$raiz/var/log/$APP_SLUG"
  APP_BACKUP_DIR="$raiz/var/backups/$APP_SLUG"
  APP_LIB_DIR="$raiz/usr/local/lib/$APP_SLUG"
  APP_TLS_DIR="$raiz/etc/ssl/$APP_SLUG"

  APP_RELEASE_ROOT="$APP_OPT_DIR/releases"
  APP_CURRENT_LINK="$APP_OPT_DIR/current"
  APP_SHARED_DIR="$APP_OPT_DIR/shared"

  APP_ENV_FILE="$APP_ETC_DIR/$APP_SLUG.env"
  APP_MIGRATION_ENV_FILE="$APP_ETC_DIR/migration.env"
  APP_BACKUP_STATUS_FILE="$APP_STATE_DIR/backup-status.json"
  APP_INSTALL_STATE_FILE="$APP_ETC_DIR/install-state.json"
  APP_INSTALL_SECRET_DIR="$APP_ETC_DIR/.install-resume-secrets"

  # --- Sistema -----------------------------------------------------------
  APP_USER="$APP_SLUG"
  APP_GROUP="$APP_SLUG"

  # --- La identidad que compila, separada de la que ejecuta --------------
  #
  # `npm ci` ejecuta los scripts de ciclo de vida de cada dependencia. Si eso
  # corre como el usuario de la aplicación, cualquier paquete comprometido del
  # árbol de dependencias hereda todo lo que ese usuario alcanza: el archivo
  # de entorno con la credencial de PostgreSQL, el secreto JWT y la clave de
  # cifrado del segundo factor, y los documentos privados de todos los
  # clientes. Compilar no necesita nada de eso.
  #
  # El usuario de build no pertenece al grupo de la aplicación, y esa es toda
  # la barrera: el entorno es 0640 de root:<grupo-app> y los documentos son
  # 0700 del usuario de la aplicación, así que fuera del grupo no hay lectura
  # posible. No hace falta ningún permiso especial, solo no estar dentro.
  APP_BUILD_USER="$APP_SLUG-build"
  APP_BUILD_GROUP="$APP_SLUG-build"
  APP_BUILD_DIR="$raiz/var/lib/$APP_SLUG-build"

  APP_API_UNIT="$APP_SLUG-api.service"
  APP_BACKUP_UNIT="$APP_SLUG-backup.service"
  APP_BACKUP_TIMER="$APP_SLUG-backup.timer"
  APP_NGINX_SITE="$APP_SLUG.conf"

  # --- Base de datos -----------------------------------------------------
  #
  # Los roles llevan sufijo porque conviven con la base del mismo nombre y con
  # el usuario Linux: sin él, `algocredito` sería a la vez base, rol y usuario
  # del sistema, y un error de configuración pasaría inadvertido.
  APP_DB_NAME="$APP_SLUG"
  APP_DB_APP_ROLE="${APP_SLUG}_app"
  APP_DB_MIGRATION_ROLE="${APP_SLUG}_migrator"
  APP_DB_BACKUP_ROLE="${APP_SLUG}_backup"

  # --- Sesión ------------------------------------------------------------
  #
  # Renombrar las cookies invalida las sesiones abiertas. Es lo correcto: una
  # instancia distinta no debe reconocer la sesión de otra, y en el mismo
  # dominio dos instalaciones con la misma cookie se pisarían.
  APP_SESSION_COOKIE="${APP_SLUG}_session"
  APP_REFRESH_COOKIE="${APP_SLUG}_refresh"

  export APP_SLUG APP_DISPLAY_NAME
  export APP_ETC_DIR APP_OPT_DIR APP_STATE_DIR APP_LOG_DIR APP_BACKUP_DIR
  export APP_LIB_DIR APP_TLS_DIR
  export APP_RELEASE_ROOT APP_CURRENT_LINK APP_SHARED_DIR
  export APP_ENV_FILE APP_MIGRATION_ENV_FILE APP_BACKUP_STATUS_FILE
  export APP_INSTALL_STATE_FILE APP_INSTALL_SECRET_DIR
  export APP_USER APP_GROUP
  export APP_BUILD_USER APP_BUILD_GROUP APP_BUILD_DIR
  export APP_API_UNIT APP_BACKUP_UNIT APP_BACKUP_TIMER APP_NGINX_SITE
  export APP_DB_NAME APP_DB_APP_ROLE APP_DB_MIGRATION_ROLE APP_DB_BACKUP_ROLE
  export APP_SESSION_COOKIE APP_REFRESH_COOKIE
}

# Normaliza un nombre escrito por una persona a un identificador válido.
# 'AlgoCredito' -> 'algocredito'. Se usa solo en el instalador, donde alguien
# teclea el nombre; el resto del sistema ya recibe el identificador hecho.
app_identity_slugify() {
  local raw="$1" normalized
  # Se descomponen los acentos y se descarta la marca diacrítica, para que
  # 'Crédito' no se convierta en 'crdito'.
  # El resultado de `iconv` se guarda antes de decidir: en algunas máquinas
  # transcribe bien pero termina con código distinto de cero, y encadenarlo
  # con `||` dentro de una sustitución acumulaba las dos salidas.
  normalized="$(printf '%s' "$raw" | iconv -f UTF-8 -t ASCII//TRANSLIT 2>/dev/null)"
  [[ -n "$normalized" ]] || normalized="$raw"
  # `tr` en vez de ${var,,}: esa expansión es de bash 4 y este archivo también
  # se lee desde las pruebas, que corren en máquinas con bash 3.
  printf '%s' "$normalized" | tr '[:upper:]' '[:lower:]' | tr -cd 'a-z0-9'
}

app_identity_load
