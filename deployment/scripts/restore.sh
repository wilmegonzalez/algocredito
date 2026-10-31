#!/usr/bin/env bash
#
# Restauración de la aplicación desde un respaldo.
#
# Uso:
#   restore.sh --test <dump>       restaura en una base temporal y la descarta
#   restore.sh --into <url> <dump> restaura en la base indicada
#
# `--test` es la prueba de restauración que el checklist de producción exige:
# no toca la base real, verifica que el respaldo se puede restaurar de verdad
# y sella `restoreTestedAt` en el archivo de estado.
#
# Restaurar sobre la base de producción NUNCA es automático: exige --into con
# la URL explícita y una confirmación escrita.
set -Eeuo pipefail

# La identidad de la instancia —nombre, rutas, usuario, base de datos— se
# resuelve en un solo sitio. Sin ella, cambiar el nombre de la aplicación
# obligaba a editar este archivo y una docena más.
# shellcheck source=lib/identity.sh
source "$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)/lib/identity.sh"

STATUS_PATH="${BACKUP_STATUS_PATH:-$APP_BACKUP_STATUS_FILE}"
RUNTIME_PRIVILEGES_SQL="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)/lib/runtime-privileges.sql"
EFFECTIVE_PRIVILEGES_SQL="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)/lib/effective-privileges-check.sql"

log() { printf '[restore] %s\n' "$*" >&2; }
fail() { log "ERROR: $*"; exit 1; }

usage() {
  cat >&2 <<'USAGE'
Uso:
  restore.sh --test <archivo.dump> [--env <archivo-de-entorno>]
  restore.sh --into-env <archivo-de-entorno> <archivo.dump>
  restore.sh --into <postgresql://...> <archivo.dump>   (desaconsejado)

  --into-env lee la URL de un archivo de entorno protegido, por ejemplo
  /etc/<app>/migration.env. Es la forma recomendada: la contraseña no pasa
  por la linea de comandos.

  --into sigue existiendo para automatizaciones antiguas, pero la URL queda
  visible en la lista de procesos y en el historial del shell.
USAGE
  exit 2
}

# ---------------------------------------------------------------------------
# La contraseña nunca se escribe.
#
# El registro decía «Vas a restaurar sobre: postgresql://usuario:CLAVE@...» y
# esa línea acaba en el journal, en la pantalla de quien restaura y en
# cualquier captura que se comparta después. Se muestra lo que hace falta para
# saber que se apunta a la base correcta —usuario, servidor, puerto y nombre—
# y nada más.
# ---------------------------------------------------------------------------
sin_password() {
  local url="$1"
  printf '%s' "$url" | sed -E 's#(://[^:/@]+):[^@]*@#\1:***@#'
}

# Lee la URL de un archivo de entorno protegido en lugar de la linea de
# comandos. Acepta MIGRATION_DATABASE_URL o DATABASE_URL, en ese orden: para
# restaurar hace falta el rol que puede recrear objetos.
url_desde_entorno() {
  local archivo="$1" valor=""
  [[ -r "$archivo" ]] || fail "No se puede leer el archivo de entorno $archivo."
  for clave in MIGRATION_DATABASE_URL DATABASE_URL; do
    valor="$(grep -E "^${clave}=" "$archivo" | head -1 | cut -d= -f2- || true)"
    valor="${valor%\"}"; valor="${valor#\"}"
    valor="${valor%\'}"; valor="${valor#\'}"
    [[ -n "$valor" ]] && { printf '%s' "$valor"; return 0; }
  done
  fail "El archivo $archivo no define MIGRATION_DATABASE_URL ni DATABASE_URL."
}

verify_dump() {
  local dump="$1"
  [[ -f "$dump" ]] || fail "El archivo $dump no existe."
  if [[ -f "$dump.sha256" ]]; then
    log "Verificando la suma de control."
    (cd "$(dirname "$dump")" && sha256sum --check --status "$(basename "$dump").sha256") \
      || fail "La suma de control no coincide: el respaldo está alterado."
  else
    log "AVISO: no hay archivo .sha256 junto al respaldo."
  fi
  pg_restore --list "$dump" > /dev/null \
    || fail "El respaldo no se puede leer; está corrupto."
}

# ---------------------------------------------------------------------------
# Extensiones del servidor, no del esquema.
#
# pg_stat_statements la instala el superusuario (rol postgresql de Ansible)
# después de migrar, y pg_dump la incluye en cada respaldo. Restaurar con el
# rol de migraciones fallaba en esas dos entradas: «permission denied to create
# extension» si el destino no la tenía, y con --clean «must be owner of
# extension» si la tenía. pg_restore terminaba con error y la restauración se
# daba por fallida.
#
# Se restaura con una lista del volcado sin la extensión ni su comentario: la
# del destino, si existe, se conserva intacta; si no existe, la recrea el rol
# de la aplicación de Ansible. No lleva datos de negocio: sus estadísticas
# viven en memoria del servidor, no en el volcado.
# ---------------------------------------------------------------------------
EXTENSIONES_DEL_SERVIDOR='pg_stat_statements'

lista_de_restauracion() {  # lista_de_restauracion VOLCADO ARCHIVO_LISTA
  local indice
  indice="$(pg_restore --list "$1")" || return 1
  # grep -v devuelve 1 cuando no queda ninguna línea; eso no es un error.
  grep -vE "^[0-9]+; [0-9]+ [0-9]+ (EXTENSION - |COMMENT - EXTENSION )(${EXTENSIONES_DEL_SERVIDOR})( |\$)" \
    <<< "$indice" > "$2" || [[ $? -eq 1 ]]
}

# Sella la prueba de restauración conservando el resto del estado.
# Sella la prueba de restauración sin estropear el resto del archivo.
#
# Antes se editaba el JSON con `sed`. Funcionaba con el archivo escrito tal
# como lo escribe backup.sh y solo con ese: un JSON en una sola línea no casaba
# con `^}` y no se sellaba nada; uno vacío, `{}`, se convertía en
# `{\n,  "restoreTestedAt": ...}`, que ya no es JSON. Y el archivo lo lee el
# backend para el checklist de producción, así que romperlo tiene
# consecuencias.
#
# Ahora se parsea de verdad y se escribe en un temporal que se mueve encima:
# un corte de luz a mitad deja el archivo anterior intacto, nunca uno a medias.
mark_restore_tested() {
  [[ -f "$STATUS_PATH" ]] || {
    log "AVISO: no existe $STATUS_PATH; no se selló la prueba."
    return 0
  }
  command -v node >/dev/null || {
    log "AVISO: falta node; no se pudo sellar la prueba de restauración."
    return 0
  }

  local ahora temporal
  ahora="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  temporal="$STATUS_PATH.nuevo.$$"

  if ! RESTORE_STATUS_PATH="$STATUS_PATH" \
       RESTORE_TEMP_PATH="$temporal" \
       RESTORE_TESTED_AT="$ahora" \
       RESTORE_SCHEMA_VERSION="${APPLIED:-}" \
       node -e '
    const fs = require("fs");
    const origen = process.env.RESTORE_STATUS_PATH;
    let estado;
    try {
      estado = JSON.parse(fs.readFileSync(origen, "utf8"));
    } catch {
      // Un archivo ilegible no se sobrescribe: puede llevar el resultado del
      // ultimo respaldo, y perderlo por sellar una prueba seria peor.
      process.exit(3);
    }
    if (estado === null || typeof estado !== "object" || Array.isArray(estado)) {
      process.exit(3);
    }
    estado.restoreTestedAt = process.env.RESTORE_TESTED_AT;
    if (process.env.RESTORE_SCHEMA_VERSION) {
      estado.restoreTestedSchemaVersion = Number(process.env.RESTORE_SCHEMA_VERSION);
    }
    fs.writeFileSync(
      process.env.RESTORE_TEMP_PATH,
      JSON.stringify(estado, null, 2) + "\n"
    );
  ' 2>/dev/null; then
    rm -f "$temporal"
    log "AVISO: $STATUS_PATH no es un JSON válido; no se selló la prueba."
    log "  El resto del archivo se dejó como estaba."
    return 0
  fi

  # Los permisos y el dueño se conservan: el archivo lo escribe el respaldo y
  # lo lee el backend, y cambiarlos aquí rompería a uno de los dos.
  if [[ -e "$STATUS_PATH" ]]; then
    chmod --reference="$STATUS_PATH" "$temporal" 2>/dev/null \
      || chmod 0644 "$temporal"
    chown --reference="$STATUS_PATH" "$temporal" 2>/dev/null || true
  fi
  mv -f "$temporal" "$STATUS_PATH" \
    || { rm -f "$temporal"; log "AVISO: no se pudo sellar la prueba."; return 0; }
  log "Prueba de restauración sellada: $ahora."
}

# ---------------------------------------------------------------------------
# Cómo se conecta la prueba de restauración. Explícito, no heredado.
#
# Antes se llamaba a `createdb`, `pg_restore`, `psql` y `dropdb` sin ningún
# dato de conexión, así que libpq resolvía por su cuenta a partir del usuario
# Linux que hubiera lanzado el script. El resultado dependía de quién ejecutara:
# como root, la autenticación por par busca un rol «root» que no existe y la
# prueba fallaba; con base remota no había socket local que valiera y fallaba
# también. Una prueba cuyo resultado depende de quién la lanza no comprueba
# nada.
#
# Ahora hay tres formas, en este orden, y siempre se dice cuál se usó:
#
#   1. `--env <archivo>`: una conexión de prueba explícita. Es la única que
#      sirve con PostgreSQL remoto, donde no hay socket local ni usuario
#      `postgres` en esta máquina.
#   2. `/etc/<slug>/restore-test.env`, si existe. Lo mismo, pero fijo.
#   3. PostgreSQL local: como el usuario del sistema `postgres`, dicho a
#      propósito y no heredado. Exige root, porque hay que cambiar de usuario.
#
# Crear una base temporal necesita CREATEDB, y el rol de migraciones es
# NOCREATEDB deliberadamente. Por eso la prueba no puede reutilizar
# migration.env: necesita una identidad con ese permiso.
# ---------------------------------------------------------------------------
TEST_ENV_FILE="${TEST_ENV_FILE:-}"
MODO_PRUEBA=""
DESCRIPCION_CONEXION=""
TEST_ADMIN_URL=""

resolver_conexion_de_prueba() {
  local archivo="${TEST_ENV_FILE:-$APP_ETC_DIR/restore-test.env}"

  if [[ -n "$TEST_ENV_FILE" && ! -r "$TEST_ENV_FILE" ]]; then
    fail "No se puede leer el archivo de entorno $TEST_ENV_FILE."
  fi

  if [[ -r "$archivo" ]]; then
    TEST_ADMIN_URL="$(url_desde_entorno "$archivo")"
    MODO_PRUEBA="url"
    exportar_conexion "$TEST_ADMIN_URL"
    # Nunca la URL entera: lleva la contraseña.
    DESCRIPCION_CONEXION="$(sin_password "$TEST_ADMIN_URL") (según $archivo)"
    return 0
  fi

  # Sin archivo de conexión, solo queda el PostgreSQL de esta máquina.
  if ! command -v pg_isready >/dev/null || ! pg_isready -q 2>/dev/null; then
    fail "No hay conexión de prueba disponible.

Con PostgreSQL en otra máquina hace falta una conexión de prueba explícita,
con permiso para crear y borrar bases:

  restore.sh --test <archivo.dump> --env /etc/$APP_SLUG/restore-test.env

Ese archivo debe contener una sola línea:

  DATABASE_URL=postgresql://<rol-con-createdb>:<clave>@<servidor>:5432/postgres

Créalo como root y déjalo en 0600: lleva una credencial."
  fi

  id -u postgres >/dev/null 2>&1 \
    || fail "No existe el usuario del sistema 'postgres' y no hay --env."
  [[ $EUID -eq 0 ]] \
    || fail "Con PostgreSQL local la prueba cambia al usuario 'postgres'.
Ejecútala con sudo, o indica una conexión con --env."

  MODO_PRUEBA="postgres"
  DESCRIPCION_CONEXION="PostgreSQL local, como el usuario del sistema postgres"
  return 0
}

# Las cuatro operaciones, cada una por el camino que resolvió lo anterior.
crear_base_de_prueba() {
  case "$MODO_PRUEBA" in
    url)      psql "$TARGET_SIN_CLAVE" -X -q -c "CREATE DATABASE \"$TEST_DATABASE\"" ;;
    postgres) sudo -u postgres createdb "$TEST_DATABASE" ;;
    *)        return 1 ;;
  esac
}

# ---------------------------------------------------------------------------
# El respaldo tiene que llegarle a quien restaura.
#
# Los volcados son 0600 dentro de un directorio 0700: nadie más que root y su
# dueño los lee, y eso es correcto —contienen los datos de todos los clientes—.
# Pero la prueba de restauración local corre como el usuario del sistema
# `postgres`, que no es ninguno de los dos, así que `pg_restore` fallaba con
# «Permission denied» sobre un archivo perfectamente íntegro.
#
# Se copia a un temporal que solo `postgres` puede leer y se borra al terminar.
# No se aflojan los permisos del respaldo: el archivo que manda sigue siendo
# 0600, y la copia vive lo que dura la prueba.
#
# La alternativa —pasarlo por la entrada estándar— evitaría la copia, pero
# `pg_restore` necesita posicionarse dentro del archivo para leer su índice, y
# con una tubería no puede.
# ---------------------------------------------------------------------------
COPIA_PARA_POSTGRES=""

preparar_dump_para_postgres() {
  local origen="$1" necesario libre
  [[ "$MODO_PRUEBA" == "postgres" ]] || { printf '%s' "$origen"; return 0; }
  if sudo -u postgres test -r "$origen" 2>/dev/null; then
    printf '%s' "$origen"
    return 0
  fi

  necesario="$(du -k "$origen" | cut -f1)"
  libre="$(df -k /tmp | awk 'NR==2 {print $4}')"
  if [[ -n "$libre" && "$necesario" -gt 0 && "$libre" -lt "$((necesario + 51200))" ]]; then
    fail "No hay espacio en /tmp para la copia de trabajo del respaldo.
Hacen falta $((necesario / 1024)) MB y quedan $((libre / 1024)) MB."
  fi

  COPIA_PARA_POSTGRES="$(mktemp -d)"
  chmod 0711 "$COPIA_PARA_POSTGRES"
  install -o postgres -g postgres -m 0400 \
    "$origen" "$COPIA_PARA_POSTGRES/respaldo.dump" \
    || fail "No se pudo preparar una copia legible para el usuario postgres."
  printf '%s' "$COPIA_PARA_POSTGRES/respaldo.dump"
}

pg_restore_de_prueba() {
  case "$MODO_PRUEBA" in
    url)
      # La conexión explícita puede ser un rol con CREATEDB sin superusuario:
      # no puede crear pg_stat_statements, así que se restaura sin ella.
      psql "$TARGET_SIN_CLAVE" -X -Atqc 'SELECT 1' >/dev/null || return 1
      local lista estado=0
      lista="$(mktemp)"
      lista_de_restauracion "$1" "$lista" || { rm -f "$lista"; return 1; }
      pg_restore --no-owner --no-privileges --use-list="$lista" \
        --dbname="$(url_con_base "$TARGET_SIN_CLAVE" "$TEST_DATABASE")" "$1" || estado=$?
      rm -f "$lista"
      return "$estado"
      ;;
    postgres)
      sudo -u postgres pg_restore --no-owner --no-privileges \
        --dbname="$TEST_DATABASE" "$1"
      ;;
    *) return 1 ;;
  esac
}

psql_de_prueba() {
  case "$MODO_PRUEBA" in
    url)
      psql "$(url_con_base "$TARGET_SIN_CLAVE" "$TEST_DATABASE")" \
        -X -v ON_ERROR_STOP=1 "$@"
      ;;
    postgres)
      sudo -u postgres psql --dbname="$TEST_DATABASE" -X -v ON_ERROR_STOP=1 "$@"
      ;;
    *) return 1 ;;
  esac
}

# La limpieza tiene que ocurrir pase lo que pase: una base de prueba olvidada
# ocupa espacio y confunde a quien mire la lista de bases meses después.
limpiar_base_de_prueba() {
  local salida=$?
  trap - EXIT INT TERM
  # La copia de trabajo lleva los datos de todos los clientes: se borra pase lo
  # que pase, también si la restauración falló a mitad.
  [[ -n "${COPIA_PARA_POSTGRES:-}" ]] && rm -rf "$COPIA_PARA_POSTGRES"
  if [[ -n "${TEST_DATABASE:-}" ]]; then
    case "$MODO_PRUEBA" in
      url)
        psql "$TARGET_SIN_CLAVE" -X -q \
          -c "DROP DATABASE IF EXISTS \"$TEST_DATABASE\"" >/dev/null 2>&1 \
          || log "AVISO: no se pudo borrar la base temporal $TEST_DATABASE."
        ;;
      postgres)
        sudo -u postgres dropdb --if-exists "$TEST_DATABASE" >/dev/null 2>&1 \
          || log "AVISO: no se pudo borrar la base temporal $TEST_DATABASE."
        ;;
    esac
  fi
  exit "$salida"
}

# Cambia la base de una URL conservando lo demás. `psql <url>` necesita apuntar
# a la base temporal, y reconstruir la URL a mano perdería los parámetros de
# TLS que trae una conexión remota.
url_con_base() {
  local url="$1" base="$2"
  printf '%s' "$url" | sed -E "s#(://[^/]+)/[^?]*#\1/$base#"
}

# ---------------------------------------------------------------------------
# El contrato de propiedad que deja una restauración utilizable.
#
# `migrate.sh` conecta con el rol de migraciones, y la base se crea con ese rol
# como dueño. `pg_restore --no-owner` deja cada objeto en manos del rol que
# conecta, así que restaurar con `postgres` produce una base entera propiedad
# de postgres: la restauración termina sin un solo error y la siguiente
# migración falla con «must be owner of table», ya en producción.
#
# Se comprueba después de restaurar, no antes, porque es el resultado lo que
# importa. Y falla en vez de intentar arreglarlo: cambiar dueños a ciegas sobre
# una base recién restaurada puede empeorar lo que ya está mal.
# ---------------------------------------------------------------------------
verificar_contrato_de_propiedad() {
  local esperado="$1" informe
  informe="$(
    psql "$TARGET_SIN_CLAVE" -X -v ON_ERROR_STOP=1 -Atq -F'|' \
      -v esperado="$esperado" <<'SQL'
SELECT 'usuario', current_user;
SELECT 'base', pg_get_userbyid(datdba) FROM pg_database WHERE datname = current_database();
SELECT 'esquema', pg_get_userbyid(nspowner) FROM pg_namespace WHERE nspname = 'public';
SELECT 'tablas_ajenas', count(*)::text
  FROM pg_tables
 WHERE schemaname = 'public' AND tableowner <> :'esperado';
SELECT 'tablas', count(*)::text FROM pg_tables WHERE schemaname = 'public';
SQL
  )" || { log "AVISO: no se pudo verificar la propiedad de los objetos."; return 1; }

  local usuario base esquema ajenas tablas
  usuario="$(awk -F'|' '$1=="usuario"{print $2}' <<< "$informe")"
  base="$(awk -F'|' '$1=="base"{print $2}' <<< "$informe")"
  esquema="$(awk -F'|' '$1=="esquema"{print $2}' <<< "$informe")"
  ajenas="$(awk -F'|' '$1=="tablas_ajenas"{print $2}' <<< "$informe")"
  tablas="$(awk -F'|' '$1=="tablas"{print $2}' <<< "$informe")"

  log "Propiedad tras restaurar:"
  log "  conectado como   : $usuario"
  log "  dueño de la base : $base"
  log "  dueño del esquema: $esquema"
  log "  tablas           : $tablas ($ajenas con otro dueño)"

  [[ "$tablas" -gt 0 ]] \
    || fail "La base restaurada no tiene ninguna tabla en public."

  if [[ "$usuario" != "$esperado" ]]; then
    fail "Se restauró como '$usuario' y las migraciones corren como '$esperado'.
Los objetos quedan en manos de quien restaura, así que la próxima migración
fallaría con «must be owner of table». Restaura con el rol de migraciones:
  restore.sh --into-env $APP_MIGRATION_ENV_FILE <archivo.dump>"
  fi

  if [[ "$ajenas" -ne 0 ]]; then
    fail "$ajenas tabla(s) quedaron con un dueño distinto de '$esperado'.
La restauración no está completa: revísalas antes de reabrir el servicio."
  fi

  # El dueño de la base y del esquema no se exigen idénticos —una instalación
  # antigua puede tener el esquema en manos de postgres y funcionar— pero sí se
  # avisa, porque es el origen habitual de fallos en la migración siguiente.
  [[ "$base" == "$esperado" ]] \
    || log "AVISO: la base pertenece a '$base' y no a '$esperado'."
  [[ "$esquema" == "$esperado" ]] \
    || log "AVISO: el esquema public pertenece a '$esquema' y no a '$esperado'."
  return 0
}

# Comprueba que runtime y respaldo pueden volver a trabajar.
#
# Una restauración que deja la base sin permisos para la aplicación termina
# «bien» y el backend arranca con «permission denied for table
# schema_migrations». Se mira el resultado, no la intención.
#
# El booleano sale tal cual, sin `::text`: psql lo imprime como t/f, que es lo
# que se compara abajo. Con `::text` salía «true» y la comprobación fallaba
# siempre, también con los privilegios bien repuestos.
verificar_accesos_posteriores() {
  local rol_runtime="$1" rol_respaldo="$2" resultado
  resultado="$(
    psql "$TARGET_SIN_CLAVE" -X -Atq -F'|' \
      -v runtime="$rol_runtime" -v respaldo="$rol_respaldo" <<'SQL'
SELECT 'runtime',
       coalesce(has_table_privilege(:'runtime', 'public.schema_migrations', 'SELECT'), false)
 WHERE EXISTS (SELECT 1 FROM pg_roles WHERE rolname = :'runtime');
SELECT 'respaldo',
       coalesce(has_table_privilege(:'respaldo', 'public.schema_migrations', 'SELECT'), false)
 WHERE EXISTS (SELECT 1 FROM pg_roles WHERE rolname = :'respaldo');
SQL
  )" || { log "AVISO: no se pudieron comprobar los permisos posteriores."; return 0; }

  local runtime respaldo
  runtime="$(awk -F'|' '$1=="runtime"{print $2}' <<< "$resultado")"
  respaldo="$(awk -F'|' '$1=="respaldo"{print $2}' <<< "$resultado")"

  if [[ -n "$runtime" && "$runtime" != "t" ]]; then
    fail "El rol de la aplicación '$rol_runtime' no puede leer la base restaurada.
El backend fallaría al arrancar con «permission denied». Los privilegios se
reponen arriba: revisa el error que dejó ese paso."
  fi
  [[ -z "$runtime" ]] && log "AVISO: el rol '$rol_runtime' no existe en este servidor."

  if [[ -n "$respaldo" && "$respaldo" != "t" ]]; then
    log "AVISO: el rol de respaldo '$rol_respaldo' no puede leer la base."
    log "  El respaldo nocturno saldría incompleto. Concédele SELECT."
  fi
  return 0
}

# ---------------------------------------------------------------------------
# La restauración destructiva, compartida por --into-env y --into.
#
# Usa TARGET y DUMP. Se extrajo a una función para que las dos formas de
# indicar el destino hagan exactamente lo mismo: si la confirmación, la
# reposición de privilegios o el manejo de errores viviesen duplicados,
# arreglar uno dejaría el otro atrás.
# ---------------------------------------------------------------------------
# ---------------------------------------------------------------------------
# Saca la contraseña de la línea de comandos de pg_restore y psql.
#
# Quitarla del argv de restore.sh no basta: `pg_restore --dbname="$TARGET"` y
# `psql "$TARGET"` la vuelven a publicar en la lista de procesos, que cualquier
# usuario del servidor puede leer con `ps`. Se pasa por PGPASSWORD, que solo es
# legible por el dueño del proceso y por root, y a las herramientas se les da
# la misma URL ya sin credencial.
#
# libpq decodifica el %XX de la URL, así que aquí se decodifica igual: una
# contraseña con `@` o `/` se escribe `%40` y `%2F`, y pasarla sin decodificar
# haría fallar la conexión con una credencial que en realidad es correcta.
# ---------------------------------------------------------------------------
exportar_conexion() {
  local url="$1" credencial clave
  credencial="$(printf '%s' "$url" | sed -nE 's#^[a-z+]+://([^@/]*)@.*#\1#p')"
  clave="${credencial#*:}"
  if [[ "$credencial" == *:* && -n "$clave" ]]; then
    # %XX a byte, y `+` no es espacio en una URL de libpq: se deja tal cual.
    PGPASSWORD="$(printf '%b' "${clave//%/\\x}")"
    export PGPASSWORD
  fi
  # La misma URL, con el usuario y sin la contraseña.
  TARGET_SIN_CLAVE="$(printf '%s' "$url" | sed -E 's#(://[^:/@]+):[^@]*@#\1@#')"
}

restaurar_en_destino() {
  log "Esta operación SOBRESCRIBE los datos existentes y no se puede deshacer."
  read -r -p "Escribe RESTAURAR para continuar: " CONFIRMATION
  [[ "$CONFIRMATION" == "RESTAURAR" ]] || fail "Confirmación incorrecta; nada se tocó."
  exportar_conexion "$TARGET"
  LISTA_RESTAURACION="$(mktemp)"
  lista_de_restauracion "$DUMP" "$LISTA_RESTAURACION" \
    || { rm -f "$LISTA_RESTAURACION"; fail "No se pudo leer el índice del respaldo."; }
  if ! pg_restore --no-owner --no-privileges --clean --if-exists \
    --use-list="$LISTA_RESTAURACION" \
    --dbname="$TARGET_SIN_CLAVE" "$DUMP"; then
    rm -f "$LISTA_RESTAURACION"
    fail "La restauración falló."
  fi
  rm -f "$LISTA_RESTAURACION"

  # -----------------------------------------------------------------------
  # Privilegios del usuario de runtime.
  #
  # `--no-privileges` es deliberado: el dump trae los GRANT del servidor de
  # origen, cuyos roles pueden no existir aquí, y restaurarlos falla o
  # concede de más. El precio es que la base queda **sin ningún permiso**
  # para el usuario de la aplicación.
  #
  # El síntoma observado fue "permission denied for table schema_migrations"
  # al arrancar el backend, después de una restauración que había terminado
  # sin errores. La restauración no está completa hasta que el runtime puede
  # volver a leer.
  #
  # Se omite si no se sabe qué rol es: conceder a un nombre adivinado sería
  # peor que no conceder nada.
  # -----------------------------------------------------------------------
  RUNTIME_ROLE="${APP_DB_ROLE:-}"
  # Se mira primero el archivo que indicó quien restaura y después el del
  # servidor. Con --into-env el destino puede no ser esta máquina —restaurar en
  # un servidor de pruebas es el caso normal— y el APP_DB_ROLE de aquí sería
  # el de otra instalación.
  for archivo in "${ENV_FILE:-}" "$APP_MIGRATION_ENV_FILE"; do
    [[ -n "$RUNTIME_ROLE" ]] && break
    [[ -n "$archivo" && -r "$archivo" ]] || continue
    RUNTIME_ROLE="$(
      sed -nE "s/^APP_DB_ROLE=['\"]?([a-z_][a-z0-9_]*)['\"]?[[:space:]]*$/\1/p" \
        "$archivo" | head -1
    )"
  done
  if [[ -z "$RUNTIME_ROLE" ]]; then
    log "AVISO: no se pudo determinar APP_DB_ROLE."
    log "  La base quedó sin privilegios para la aplicación y el backend"
    log "  fallará con 'permission denied'. Concédelos a mano."
  elif [[ ! "$RUNTIME_ROLE" =~ ^[a-z_][a-z0-9_]*$ ]]; then
    fail "APP_DB_ROLE no es un identificador PostgreSQL válido: $RUNTIME_ROLE"
  else
    log "Reponiendo privilegios de $RUNTIME_ROLE."
    # El mismo SQL que migrate.sh (lib/runtime-privileges.sql): GRANT
    # generales sin objetos de extensiones y, después, las restricciones
    # contables de la 124. Una restauración no puede dejar al runtime más
    # permisos que una migración, ni siquiera hasta el siguiente despliegue.
    [[ -r "$RUNTIME_PRIVILEGES_SQL" ]] \
      || fail "Falta $RUNTIME_PRIVILEGES_SQL; la base quedó sin privilegios runtime."
    REGULATORY_ROLE="${APP_DB_REGULATORY_ROLE:-}"
    for archivo in "${ENV_FILE:-}" "$APP_MIGRATION_ENV_FILE"; do
      [[ -n "$REGULATORY_ROLE" ]] && break
      [[ -n "$archivo" && -r "$archivo" ]] || continue
      REGULATORY_ROLE="$(
        sed -nE "s/^APP_DB_REGULATORY_ROLE=['\"]?([a-z_][a-z0-9_]*)['\"]?[[:space:]]*$/\1/p" \
          "$archivo" | head -1
      )"
    done
    psql "$TARGET_SIN_CLAVE" -X -v ON_ERROR_STOP=1 -q -v app_role="$RUNTIME_ROLE" \
      -v regulatory_role="$REGULATORY_ROLE" -f "$RUNTIME_PRIVILEGES_SQL" \
      || fail "No se pudieron reponer los privilegios de $RUNTIME_ROLE."
    # Privilegios efectivos tras --no-privileges: ningún SECURITY DEFINER queda
    # ejecutable por PUBLIC ni el runtime con vías de decisión de plataforma.
    psql "$TARGET_SIN_CLAVE" -X -v ON_ERROR_STOP=1 -q -v app_role="$RUNTIME_ROLE" \
      -f "$EFFECTIVE_PRIVILEGES_SQL" \
      || fail "Los privilegios efectivos de la base restaurada no cumplen el contrato. No reabras el servicio."
    log "Privilegios repuestos y verificados."
  fi

  # ------------------------------------------------------------------------
  # El contrato, comprobado sobre el resultado.
  #
  # Hasta aquí la restauración podía terminar «correcta» y dejar la base
  # inservible de dos maneras distintas: con los objetos en manos de quien
  # restauró, o sin permisos para la aplicación. Las dos aparecían más tarde,
  # ya en producción y sin relación aparente con la restauración.
  # ------------------------------------------------------------------------
  ROL_MIGRACIONES="$(
    printf '%s' "$TARGET_SIN_CLAVE" | sed -nE 's#^[a-z+]+://([^:@/]+)@.*#\1#p'
  )"
  if [[ -n "$ROL_MIGRACIONES" ]]; then
    verificar_contrato_de_propiedad "$ROL_MIGRACIONES"
  else
    log "AVISO: no se pudo deducir el rol de la conexión; propiedad sin verificar."
  fi
  verificar_accesos_posteriores "${RUNTIME_ROLE:-}" "$APP_DB_BACKUP_ROLE"

  log "Restauración completa. Revisa la aplicación antes de reabrir el servicio."
}

case "${1:-}" in
  --test)
    DUMP="${2:-}"; [[ -n "$DUMP" ]] || usage
    # Un archivo de entorno explícito tiene prioridad sobre todo lo demás.
    [[ "${3:-}" == "--env" ]] && TEST_ENV_FILE="${4:-}"
    verify_dump "$DUMP"
    resolver_conexion_de_prueba

    # El nombre lleva el identificador de la instancia y el PID: dos pruebas
    # lanzadas en el mismo segundo ya no chocan, y en una máquina con varias
    # instalaciones se ve a cuál pertenece la base temporal.
    TEST_DATABASE="${APP_SLUG}_restore_test_$$_$(date +%s)"

    log "Restauración de prueba"
    log "  destino  : $DESCRIPCION_CONEXION"
    log "  base     : $TEST_DATABASE"

    # El trap se arma ANTES de crear la base: si la creación termina a medias
    # —una señal entre el CREATE y la línea siguiente— no queda una base
    # huérfana ocupando el servidor para siempre.
    trap 'limpiar_base_de_prueba' EXIT INT TERM
    crear_base_de_prueba || fail "No se pudo crear la base temporal."

    DUMP_LEGIBLE="$(preparar_dump_para_postgres "$DUMP")"
    pg_restore_de_prueba "$DUMP_LEGIBLE" || fail "La restauración de prueba falló."

    APPLIED="$(
      psql_de_prueba -Atqc 'SELECT coalesce(max(version), 0) FROM schema_migrations'
    )" || fail "No se pudo leer schema_migrations de la base restaurada."
    [[ "$APPLIED" =~ ^[0-9]+$ && "$APPLIED" -gt 0 ]] \
      || fail "La base restaurada no tiene migraciones aplicadas."

    # Que exista la tabla no basta: un dump truncado la trae vacía de filas
    # pero con la fila de la última migración. Se cuenta también cuántas hay.
    CUANTAS="$(
      psql_de_prueba -Atqc 'SELECT count(*) FROM schema_migrations'
    )" || CUANTAS="?"
    TABLAS="$(
      psql_de_prueba -Atqc "SELECT count(*) FROM pg_tables WHERE schemaname = 'public'"
    )" || TABLAS="?"

    log "Restauración de prueba correcta."
    log "  esquema en la versión $APPLIED ($CUANTAS migraciones, $TABLAS tablas)"
    mark_restore_tested
    ;;
  --into-env)
    ENV_FILE="${2:-}"; DUMP="${3:-}"
    [[ -n "$ENV_FILE" && -n "$DUMP" ]] || usage
    TARGET="$(url_desde_entorno "$ENV_FILE")"
    verify_dump "$DUMP"
    log "Vas a restaurar sobre: $(sin_password "$TARGET")"
    log "  (credencial leída de $ENV_FILE)"
    restaurar_en_destino
    ;;
  --into)
    TARGET="${2:-}"; DUMP="${3:-}"
    [[ -n "$TARGET" && -n "$DUMP" ]] || usage
    verify_dump "$DUMP"
    log "AVISO: la URL pasada en la línea de comandos queda visible en la"
    log "  lista de procesos y en el historial. Usa --into-env."
    log "Vas a restaurar sobre: $(sin_password "$TARGET")"
    restaurar_en_destino
    ;;
  *) usage ;;
esac
