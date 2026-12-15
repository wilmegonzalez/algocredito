#!/usr/bin/env bash
set -Eeuo pipefail

TEST_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
DEPLOYMENT_ROOT="$(cd -- "$TEST_DIR/.." && pwd)"
SCRIPTS="$DEPLOYMENT_ROOT/scripts"
UPDATE="$SCRIPTS/update.sh"
INSTALL_RELEASE="$SCRIPTS/install-release.sh"
PACKAGE="$SCRIPTS/package-release.sh"
PACKAGE_LIB="$SCRIPTS/lib/package.sh"
# update.sh orquesta; el trabajo de cada parte vive en su módulo.
RELEASE_LIB="$SCRIPTS/lib/release.sh"
FRONTEND_MODULE="$SCRIPTS/components/frontend.sh"
BACKEND_MODULE="$SCRIPTS/components/backend.sh"
DATABASE_MODULE="$SCRIPTS/components/database.sh"
ARTIFACT_BUILD="$SCRIPTS/build-artifact.sh"
ARTIFACT_LIB="$SCRIPTS/lib/artifact.sh"
LAYOUT_LIB="$SCRIPTS/lib/layout.sh"
ROLLBACK_SCRIPT="$SCRIPTS/rollback.sh"
ROLLBACK="$SCRIPTS/rollback.sh"
VERIFY="$SCRIPTS/verify-installation.sh"
STATUS="$SCRIPTS/status.sh"
MIGRATE="$SCRIPTS/migrate.sh"
ANSIBLE_ROLE="$DEPLOYMENT_ROOT/ansible/roles/algocredito/tasks/main.yml"
CLAMAV_ROLE="$DEPLOYMENT_ROOT/ansible/roles/clamav/tasks/main.yml"
SYSTEMD_UNIT="$DEPLOYMENT_ROOT/systemd/app-api.service.j2"
KARMA_CONFIG="$DEPLOYMENT_ROOT/../frontend/karma.conf.cjs"
COMMON_ROLE="$DEPLOYMENT_ROOT/ansible/roles/common/tasks/main.yml"
SCANNER="$DEPLOYMENT_ROOT/../backend/src/shared/malware-scanner.ts"
OPERATIONAL_HEALTH="$DEPLOYMENT_ROOT/../backend/src/modules/internal-platform/operational-health.service.ts"
INTERNAL_ROUTES="$DEPLOYMENT_ROOT/../backend/src/modules/internal-platform/internal-platform.routes.ts"
DEPLOYMENT_README="$DEPLOYMENT_ROOT/README.md"

fail() {
  echo "FALLO: $*" >&2
  exit 1
}

pass() {
  echo "OK: $*"
}

contains() {
  local file="$1"
  local text="$2"
  grep -Fq -- "$text" "$file" || fail "$(basename "$file") no contiene: $text"
}

not_contains() {
  local file="$1"
  local text="$2"
  if grep -Fq -- "$text" "$file"; then
    fail "$(basename "$file") contiene patrón prohibido: $text"
  fi
}

line_of() {
  local file="$1"
  local text="$2"
  grep -Fnm1 -- "$text" "$file" | cut -d: -f1
}

before() {
  local file="$1"
  local first="$2"
  local second="$3"
  local first_line second_line
  first_line="$(line_of "$file" "$first")"
  second_line="$(line_of "$file" "$second")"
  [[ -n "$first_line" && -n "$second_line" && "$first_line" -lt "$second_line" ]] \
    || fail "Orden inválido: '$first' debe ocurrir antes de '$second'."
}

for script in "$SCRIPTS"/*.sh; do
  bash -n "$script"
done
pass "Sintaxis Bash válida"

contains "$UPDATE" "flock -n 9"
# Un release nunca se sobrescribe: se copia a <id>.partial, se comprueba y se
# marca, y solo entonces se renombra.
contains "$INSTALL_RELEASE" 'PARTIAL="$TARGET.partial"'
before "$INSTALL_RELEASE" 'touch "$PARTIAL/.ready"' 'mv -- "$PARTIAL" "$TARGET"'
contains "$UPDATE" "RESULT=SUCCESS"
contains "$UPDATE" "RESULT=NO_CHANGE"
contains "$UPDATE" "updates.jsonl"
pass "Actualización correcta, exclusión mutua y repetición idempotente"

# Pruebas y build una sola vez, al empaquetar; nunca en el servidor.
contains "$ARTIFACT_BUILD" "npm ci --no-audit --no-fund"
contains "$ARTIFACT_BUILD" "npm test"
contains "$ARTIFACT_BUILD" "npm run build"
contains "$ARTIFACT_BUILD" "Chromium/Chrome es obligatorio"
contains "$ARTIFACT_BUILD" "El build Angular no enlaza la hoja global de estilos."
contains "$ARTIFACT_BUILD" "media=\"print\"|onload="
contains "$PACKAGE" '"$SCRIPT_DIR/build-artifact.sh" "$component"'
contains "$PACKAGE" 'No empaquetes como root.'
not_contains "$COMMON_ROLE" "chromium"
not_contains "$COMMON_ROLE" "build-essential"
not_contains "$ANSIBLE_ROLE" "CHROME_BIN"
not_contains "$ANSIBLE_ROLE" "Compilar Angular"
# Dependencias de producción resueltas al empaquetar, sin scripts de ciclo de
# vida; el servidor recibe node_modules y no ejecuta npm.
contains "$RELEASE_LIB" 'npm ci --omit=dev --ignore-scripts'
contains "$PACKAGE" 'app_release_install_backend_dependencies "$PACKAGE/backend"'
contains "$PACKAGE" 'hasInstallScript'
contains "$PACKAGE" 'El paquete no puede llevar enlaces simbólicos.'
# El paquete se identifica por su contenido y se comprueba archivo a archivo.
contains "$PACKAGE_LIB" 'SHA256SUMS no corresponde a RELEASE.json: el paquete fue alterado.'
contains "$PACKAGE_LIB" 'no coincide con SHA256SUMS'
contains "$PACKAGE_LIB" 'no corresponde al contenido'
contains "$PACKAGE_LIB" 'Entrada insegura en el paquete'
contains "$INSTALL_RELEASE" 'app_package_verify "$PACKAGE_DIR" || exit 65'
contains "$ARTIFACT_LIB" 'Falta $checksum_file: sin suma no se despliega.'
contains "$ARTIFACT_LIB" 'SHA-256 no coincide para'
contains "$ARTIFACT_LIB" 'Ruta no permitida en el artifact'
pass "Paquete: una compilación, dependencias sin scripts, SHA-256 por archivo y extracción segura"
FINALIZE="$SCRIPTS/finalize-release.sh"
contains "$FINALIZE" 'chown -R "root:$APP_USER" "$RELEASE_DIR"'
# El endurecimiento pasó a una función porque node_modules tiene que quedar
# fuera: un chmod 0640 recursivo le quitaba a npm los bits de ejecución.
contains "$FINALIZE" 'endurecer_release "$RELEASE_DIR"'
contains "$RELEASE_LIB" 'name node_modules -prune -o -type f -exec chmod 0640'
contains "$RELEASE_LIB" 'find "$raiz/database" -type f -exec chmod 0640'
# Propietarios y permisos antes de publicar el release.
before "$INSTALL_RELEASE" '"$SCRIPT_DIR/finalize-release.sh" "$PARTIAL"' 'mv -- "$PARTIAL" "$TARGET"'
contains "$KARMA_CONFIG" "listenAddress: '127.0.0.1'"
contains "$DEPLOYMENT_ROOT/nginx/app.conf.j2" "location /internal/platform/"

# --- Compresión y caché de lo estático -------------------------------------
#
# El arranque descargaba 711 KB sin comprimir. Comprimido son 154 KB. Y los
# ficheros llevan el hash en el nombre, así que pueden cachearse para siempre.
NGINX_CONF="$DEPLOYMENT_ROOT/nginx/app.conf.j2"
contains "$NGINX_CONF" "gzip on;"
contains "$NGINX_CONF" "text/css"
# `gzip_proxied off` es lo que deja las respuestas de /api/ sin comprimir.
# Comprimir respuestas que mezclan entrada del atacante con datos de sesión
# abre la vía a deducirlos por el tamaño (BREACH).
contains "$NGINX_CONF" "gzip_proxied off;"
contains "$NGINX_CONF" "max-age=31536000, immutable"
# La cabecera de caché tiene que venir de un `map` a nivel de servidor. Un
# `add_header` dentro del bloque de los ficheros estáticos **sustituye** a
# los heredados, y esos ficheros se servirían sin HSTS, sin CSP y sin
# X-Content-Type-Options.
contains "$NGINX_CONF" 'map $uri $app_cache_control {'
before "$NGINX_CONF" 'map $uri $app_cache_control {' 'server {'
not_contains "$NGINX_CONF" 'add_header Cache-Control "public, max-age=31536000, immutable"'
pass "Nginx comprime lo estático sin comprimir la API ni perder cabeceras de seguridad"

# --- Migraciones: verificación, huecos y transacciones ----------------------
REPO_ROOT="$(cd -- "$DEPLOYMENT_ROOT/.." && pwd)"
DATABASE_DIR="$REPO_ROOT/database"

# Cada migración trae su verificación y hasta ahora nadie las ejecutaba: el
# despliegue daba por buena una que hubiera quedado a medias.
contains "$MIGRATE" "run_verifications"
contains "$MIGRATE" "assert_no_version_gaps"
# Los privilegios oficiales se reponen ANTES de la verificación final (una base
# restaurada con --no-privileges devuelve EXECUTE a PUBLIC hasta reconciliar) y los
# privilegios efectivos se comprueban después, antes de declarar el acceso runtime.
before "$MIGRATE" 'Aplicando privilegios mínimos' 'run_verifications "$(ledger_version "$MIGRATION_DATABASE_URL")"'
before "$MIGRATE" 'run_verifications "$(ledger_version "$MIGRATION_DATABASE_URL")"' 'lib/effective-privileges-check.sql'
before "$MIGRATE" 'lib/effective-privileges-check.sql' 'runtime_privileges_verification_failed'
contains "$SCRIPTS/restore.sh" 'lib/effective-privileges-check.sql'
before "$SCRIPTS/restore.sh" '-f "$RUNTIME_PRIVILEGES_SQL"' '-f "$EFFECTIVE_PRIVILEGES_SQL"'

# `CREATE INDEX CONCURRENTLY` no puede correr dentro de una transacción. No se
# permite `psql -1` para upgrades. `pg_restore --single-transaction` sí es
# obligatorio para baseline fresh: no ejecuta migraciones históricas y evita
# dejar medio esquema cuando falle la restauración.
contains "$MIGRATE" "pg_restore --exit-on-error --single-transaction"
# El patrón era `-1 ` a secas y saltaba con cualquier `head -1`, que no tiene
# nada que ver. Se busca lo que de verdad importa: que psql no se invoque en
# modo transacción única.
if grep -nE '\bpsql\b[^|]*[[:space:]]-1([[:space:]]|$)' "$MIGRATE" \
     | grep -vE '^[0-9]+:[[:space:]]*#' | grep -q .; then
  fail "migrate.sh invoca psql con -1: CREATE INDEX CONCURRENTLY dejaría de funcionar."
fi

# Nueve verificaciones insertan filas de prueba y cuatro no las revierten.
# Ejecutarlas en producción dejaría clientes o sucursales inventados entre los
# de verdad, así que el script tiene que saltárselas.
#
# La decisión ya no la toma una expresión regular sobre el texto —no veía
# TRUNCATE, ni MERGE, ni un INSERT construido dentro de un bloque DO— sino dos
# capas: cada archivo declara su modo, y las de solo lectura se ejecutan dentro
# de una transacción de solo lectura que impone PostgreSQL.
contains "$MIGRATE" "verification_mode"
contains "$MIGRATE" "no puede correr sobre datos reales"
contains "$MIGRATE" "SET default_transaction_read_only = on"

# La antigua no puede volver: era la heurística que se quiere sustituir.
not_contains "$MIGRATE" "verification_writes_data"

# Y los 58 archivos de verificación tienen que declarar su modo. Uno sin
# declarar es uno que nadie clasificó.
SIN_DECLARAR=0
for verificacion in "$REPO_ROOT"/database/algocredito_verify_*.sql; do
  if ! grep -qE '^--[[:space:]]*verify-mode:[[:space:]]*(read-only|fixtures)' "$verificacion"; then
    # Immutable legacy SQL is classified by exact SHA, never by a broad exemption.
    # migrate.sh enforces read-only for every undeclared verification as well.
    python3 - "$REPO_ROOT/database/algocredito_verify_legacy_modes.json" "$verificacion" <<'PYVERIFY' || SIN_DECLARAR=$((SIN_DECLARAR + 1))
import hashlib,json,pathlib,sys
policy=json.load(open(sys.argv[1]));p=pathlib.Path(sys.argv[2])
entry=policy['verifications'].get(p.name,{})
assert entry.get('mode')=='read-only' and entry.get('sha256')==hashlib.sha256(p.read_bytes()).hexdigest(), 'Unclassified or changed verification: '+p.name
if p.name.startswith(('algocredito_verify_165_', 'algocredito_verify_166_')):
    assert entry.get('supersededBy') == 167
    assert '-- verify-mode: read-only' in (p.parent/'algocredito_verify_167_customer_accounts_restore_contract.sql').read_text()
PYVERIFY
  fi
done
[[ "$SIN_DECLARAR" -eq 0 ]] \
  || fail "$SIN_DECLARAR verificaciones no declaran verify-mode."

# Una verificación avisa de dos formas: unas lanzan excepción y otras devuelven
# el resultado como texto. Hay que mirar las dos o la mitad pasan siempre.
contains "$MIGRATE" "(FALTA|FALLO|PENDIENTE):"

pass "migrate.sh verifica lo aplicado, detecta huecos y no envuelve en transacción"

# --- La cadena de migraciones no tiene huecos ni nombres inválidos ----------
#
# El bucle aplica por número de archivo. Un salto en la numeración pasa
# inadvertido hasta que el backend se niega a arrancar en producción.
# `find -printf` es de GNU y no existe en BSD: esta prueba también corre en el
# portátil de quien desarrolla, no solo en el servidor Debian.
migration_versions="$(
  ls "$DATABASE_DIR" |
    sed -nE 's/^algocredito_upgrade_0*([0-9]+).*\.sql$/\1/p' | sort -n
)"
[[ -n "$migration_versions" ]] || fail "No se encontraron migraciones."
expected_version=2
for actual_version in $migration_versions; do
  [[ "$actual_version" == "$expected_version" ]] \
    || fail "Hueco en las migraciones: se esperaba $expected_version y hay $actual_version."
  expected_version=$((expected_version + 1))
done
latest_migration=$((expected_version - 1))

# La versión que el backend exige por defecto tiene que ser la última migración.
# Se desincronizaron una vez y el backend se negó a arrancar en producción,
# porque una sesión subió el número sin aplicar la migración.
environment_default="$(
  sed -nE 's/.*EXPECTED_SCHEMA_VERSION.*default\(([0-9]+)\).*/\1/p' \
    "$REPO_ROOT/backend/src/core/config/environment.ts"
)"
[[ "$environment_default" == "$latest_migration" ]] \
  || fail "EXPECTED_SCHEMA_VERSION por defecto es $environment_default; la última migración es $latest_migration."

pass "Migraciones correlativas y EXPECTED_SCHEMA_VERSION alineado ($latest_migration)"

# --- Respaldo nocturno: la cadena completa --------------------------------
#
# Tres fallos encadenados dejaban una instalación sin ningún respaldo, y los
# tres pasaban en silencio: la unidad apuntaba a una ruta inexistente, Ansible
# no instalaba ni la unidad ni el temporizador, y el directorio pertenecía a
# root mientras el servicio corría como algocredito.
BACKUP_UNIT="$DEPLOYMENT_ROOT/systemd/app-backup.service.j2"
COMMON_TASKS="$DEPLOYMENT_ROOT/ansible/roles/common/tasks/main.yml"

# Un release contiene backend, frontend y database. Nunca deployment.
not_contains "$BACKUP_UNIT" "/current/deployment/"
contains "$BACKUP_UNIT" "ExecStart={{ app_scripts_root }}/backup.sh"

# Lo que la unidad ejecuta tiene que estar instalado.
# La lista de scripts instalados es una sola, compartida por el rol y por
# update.sh (lib/scripts.sh).
contains "$ANSIBLE_ROLE" "scripts/installed-scripts.list"
grep -qx 'backup.sh' "$SCRIPTS/installed-scripts.list" || fail "installed-scripts.list no instala backup.sh."
contains "$SCRIPTS/lib/scripts.sh" 'installed-scripts.list'
contains "$UPDATE" 'app_scripts_sync "$PACKAGE/deployment/scripts"'
while read -r listed; do
  [[ -z "$listed" || "$listed" == \#* ]] && continue
  [[ -f "$SCRIPTS/$listed" ]] || fail "installed-scripts.list instala $listed, que no existe."
done < "$SCRIPTS/installed-scripts.list"
contains "$ANSIBLE_ROLE" "app-backup.{{ item }}.j2"
contains "$ANSIBLE_ROLE" "app_backup_unit }}.{{ item }}"

# Y el usuario del servicio tiene que poder escribir donde escribe.
contains "$COMMON_TASKS" 'app_backup_root }}", owner: "{{ app_app_user }}"'

pass "El respaldo nocturno se instala, apunta a una ruta real y puede escribir"

# --- Preflight: el anfitrión se comprueba antes de tocar nada --------------
#
# Descubrir que falta disco o que un servicio está caído a mitad de una
# migración cuesta mucho más que comprobarlo antes. Las comprobaciones venían de las guías manuales,
# donde solo existían como prosa.
PREFLIGHT="$SCRIPTS/preflight.sh"
[[ -x "$PREFLIGHT" ]] || fail "preflight.sh no es ejecutable."
contains "$UPDATE" 'preflight_args=(--update)'
before "$UPDATE" '"$SCRIPT_DIR/preflight.sh" "${preflight_args[@]}"' '--check-pending "$PACKAGE/database"'
before "$UPDATE" '--check-pending "$PACKAGE/database"' 'STAGE="copia_release"'
before "$UPDATE" '--check-pending "$PACKAGE/database"' 'database_migrate "$RELEASE_DIR/database"'

INSTALL="$SCRIPTS/install.sh"
BOOTSTRAP="$SCRIPTS/bootstrap-install.sh"
NODESOURCE_NORMALIZER="$SCRIPTS/normalize-nodesource.sh"
[[ -x "$BOOTSTRAP" && -x "$NODESOURCE_NORMALIZER" ]] \
  || fail "bootstrap o normalizador NodeSource no son ejecutables."
contains "$INSTALL" 'PREFLIGHT_MODE=--install'
contains "$INSTALL" 'PREFLIGHT_MODE=--update'
contains "$INSTALL" '"$SCRIPT_DIR/preflight.sh" "$PREFLIGHT_MODE"'
contains "$INSTALL" '"$SCRIPT_DIR/bootstrap-install.sh"'
before "$INSTALL" '"$SCRIPT_DIR/preflight.sh" "$PREFLIGHT_MODE"' '"$SCRIPT_DIR/bootstrap-install.sh"'
before "$INSTALL" '"$SCRIPT_DIR/bootstrap-install.sh"' 'ansible-galaxy collection install'
not_contains "$INSTALL" 'apt-get install -y ansible-core'
contains "$BOOTSTRAP" 'packages=(ansible-core python3 python3-apt rsync ca-certificates)'
contains "$NODESOURCE_NORMALIZER" 'deb\.nodesource\.com'
contains "$COMMON_ROLE" 'No sobrescribir un swapfile existente'
contains "$COMMON_ROLE" 'Registrar swapfile una sola vez en fstab'
pass "instalación separa preflight, bootstrap mínimo, swap y provisioning"

# Lo que de verdad tumbó despliegues reales.
contains "$PREFLIGHT" "swap"
contains "$PREFLIGHT" "schema_migrations"
contains "$PREFLIGHT" "restoreTestedAt"
contains "$PREFLIGHT" "clamdscan"
contains "$PREFLIGHT" 'ya lo atiende Nginx; se reutilizará durante la actualización'
not_contains "$PREFLIGHT" 'Nginx no podrá tomarlo'

# Un aviso no puede detener el despliegue: si todo bloquea, alguien desactiva
# el guardián entero para seguir y deja de guardar nada.
contains "$PREFLIGHT" "BLOQUEO"
contains "$PREFLIGHT" "AVISO"

pass "preflight.sh comprueba el anfitrión antes de compilar y distingue aviso de bloqueo"

# --- Restauración: los privilegios vuelven --------------------------------
#
# `pg_restore --no-privileges` deja la base sin permisos para la aplicación.
# El síntoma fue 'permission denied for table schema_migrations' al arrancar,
# después de una restauración que terminó sin errores.
RESTORE="$SCRIPTS/restore.sh"
contains "$RESTORE" "--no-privileges"
# Los privilegios runtime salen de un único SQL compartido con migrate.sh:
# restaurar no puede dejar al runtime más permisos que migrar.
RUNTIME_PRIVILEGES="$SCRIPTS/lib/runtime-privileges.sql"
contains "$RESTORE" "lib/runtime-privileges.sql"
contains "$MIGRATE" "lib/runtime-privileges.sql"
contains "$RUNTIME_PRIVILEGES" "GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE %s TO %I"
# Sin tocar objetos de extensiones: pg_stat_statements_reset no concede
# EXECUTE a PUBLIC y un GRANT sobre todo el esquema fallaba.
contains "$RUNTIME_PRIVILEGES" "d.deptype = 'e'"
contains "$RUNTIME_PRIVILEGES" "ALTER DEFAULT PRIVILEGES"
contains "$RUNTIME_PRIVILEGES" "REVOKE UPDATE, DELETE ON accounting_periods"
contains "$RUNTIME_PRIVILEGES" "REVOKE INSERT, UPDATE, DELETE ON accounting_period_transitions"
contains "$RUNTIME_PRIVILEGES" "REVOKE EXECUTE ON FUNCTION accounting_period_transition_124"
before "$RUNTIME_PRIVILEGES" "GRANT EXECUTE ON ROUTINE" "REVOKE UPDATE, DELETE ON accounting_periods"
# La restauración sin ACL restaura EXECUTE de PUBLIC. El aprovisionamiento
# revoca por catálogo, también las funciones con nombre calificado en el SQL.
# PostgreSQL comprueba la revocación efectiva en postgres-platform-authority-boundary.
contains "$RUNTIME_PRIVILEGES" 'REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC'
contains "$RUNTIME_PRIVILEGES" 'p.oid::regprocedure'
contains "$RUNTIME_PRIVILEGES" "n.nspname='public' AND p.prokind IN ('f','a','w')"
# Y ninguna copia suelta que pueda volver a separarse.
for script_con_privilegios in "$RESTORE" "$MIGRATE"; do
  if grep -qE 'GRANT [A-Z, ]+ ON (ALL |TABLE |ROUTINE |FUNCTION )' <<< "$(grep -vE '^[[:space:]]*#' "$script_con_privilegios")"; then
    fail "$(basename "$script_con_privilegios") concede privilegios runtime fuera de lib/runtime-privileges.sql."
  fi
done
contains "$RESTORE" "--use-list="
before "$RESTORE" "pg_restore --no-owner --no-privileges --clean" "Reponiendo privilegios"

# Conceder a un rol adivinado sería peor que no conceder nada.
contains "$RESTORE" "no se pudo determinar APP_DB_ROLE"

pass "restore.sh repone los privilegios que --no-privileges elimina"

# --- Identidad: el nombre no puede volver a estar escrito a mano -----------
#
# Todo el despliegue cuelga de un identificador. Antes estaba literal en cada
# archivo y cambiar el nombre exigía editar decenas de sitios confiando en no
# olvidar ninguno.
IDENTITY="$SCRIPTS/lib/identity.sh"
[[ -r "$IDENTITY" ]] || fail "Falta lib/identity.sh."

# El ancla vive en ruta neutra: si estuviera bajo /etc/<nombre> no se podría
# encontrar sin saber el nombre de antemano.
contains "$IDENTITY" "/etc/app-instance.conf"
# Se lee como datos, nunca se ejecuta: viene de fuera del control del script.
not_contains "$IDENTITY" 'source "$APP_INSTANCE_ANCHOR"'
# Instalación nueva adopta marca actual; una heredada detectada conserva slug.
contains "$IDENTITY" 'APP_SLUG="algocredito"'
contains "$IDENTITY" 'APP_SLUG="algocredito"'
contains "$IDENTITY" 'APP_DISPLAY_NAME="AlgoCredito"'

# Los scripts de operación derivan sus rutas; no las escriben.
for operational_script in migrate.sh backup.sh restore.sh rollback.sh status.sh \
  preflight.sh update.sh install-release.sh activate-release.sh package-release.sh \
  verify-installation.sh finalize-release.sh; do
  contains "$SCRIPTS/$operational_script" "lib/identity.sh"
  not_contains "$SCRIPTS/$operational_script" "/etc/algocredito"
  not_contains "$SCRIPTS/$operational_script" "/opt/algocredito"
  not_contains "$SCRIPTS/$operational_script" "/var/lib/algocredito"
  not_contains "$SCRIPTS/$operational_script" "/usr/local/lib/algocredito"
done

# Las plantillas tampoco: si Ansible escribiera una ruta fija, la instalación
# quedaría a medias renombrada, que es peor que no renombrar nada.
for template in nginx/app.conf.j2 nginx/app-bootstrap.conf.j2 env/app.env.j2 \
  systemd/app-api.service.j2 systemd/app-backup.service.j2 \
  systemd/app-backup.timer.j2 systemd/app.logrotate.j2; do
  [[ -r "$DEPLOYMENT_ROOT/$template" ]] || fail "Falta la plantilla $template."
  not_contains "$DEPLOYMENT_ROOT/$template" "/etc/algocredito"
  not_contains "$DEPLOYMENT_ROOT/$template" "/opt/algocredito"
  not_contains "$DEPLOYMENT_ROOT/$template" "/var/lib/algocredito"
  not_contains "$DEPLOYMENT_ROOT/$template" "User=algocredito"
done

# El identificador es a la vez usuario Linux, base de datos y unidad systemd:
# el juego de caracteres es la intersección de lo que los tres admiten.
contains "$IDENTITY" '^[a-z][a-z0-9]{1,30}$'

pass "El nombre de la instancia se deriva de un único sitio"

# --- Instalador: pregunta, valida y no guarda secretos ---------------------
INSTALL="$SCRIPTS/install.sh"
PROMPTS="$SCRIPTS/lib/prompts.sh"
[[ -r "$PROMPTS" ]] || fail "Falta lib/prompts.sh."

contains "$INSTALL" "lib/prompts.sh"
contains "$INSTALL" "--answers"
contains "$INSTALL" "--save-answers"
contains "$INSTALL" "--non-interactive"
contains "$INSTALL" "APP_INSTANCE_ANCHOR"
contains "$INSTALL" "FRONTEND_API_BASE_URL"
contains "$INSTALL" "printf 'FRONTEND_API_BASE_URL=%s"
contains "$INSTALL" "SUBSCRIPTION_BILLING_AUTHORITY"
contains "$INSTALL" '"ALGOBACK" "ALGOBACK"'
contains "$INSTALL" '"LOCAL" "LOCAL"'
not_contains "$INSTALL" 'EXISTING_BILLING_AUTHORITY:-LOCAL'
contains "$DEPLOYMENT_ROOT/ansible/site.yml" 'app_subscription_billing_authority: ""'
contains "$DEPLOYMENT_ROOT/env/production-gate.conf.j2" 'APP_GATE_SUBSCRIPTION_BILLING_AUTHORITY='
contains "$DEPLOYMENT_ROOT/env/production-gate.conf.j2" 'APP_GATE_ALGOBACK_API_BASE_URL='
contains "$DEPLOYMENT_ROOT/scripts/production-readiness.sh" 'ALGOBACK exige BILLING_PROVIDER=NONE'
contains "$DEPLOYMENT_ROOT/scripts/verify-installation.sh" 'BILLING_PROVIDER debe ser NONE'
contains "$INSTALL" "printf 'ALGOBACK_BILLING_MODAL_BASE_URL=%s"
contains "$INSTALL" "https://api-dgii.algoback.com"
contains "$INSTALL" 'no puede apuntar al frontend/API de AlgoCrédito'
contains "$DEPLOYMENT_ROOT/env/app.env.j2" "WEB_URL={{ app_frontend_origin }}"
contains "$DEPLOYMENT_ROOT/env/app.env.j2" "COOKIE_SECURE=true"
contains "$DEPLOYMENT_ROOT/env/app.env.j2" 'ALGOBACK_BILLING_API_BASE_URL={{ app_algoback_billing_api_base_url | quote }}'
contains "$DEPLOYMENT_ROOT/env/app.env.j2" 'ALGOBACK_BILLING_MODAL_BASE_URL={{ app_algoback_billing_modal_base_url | quote }}'
contains "$DEPLOYMENT_ROOT/env/app.env.j2" "ALGOBACK_BILLING_API_KEY={{ app_algoback_billing_api_key | quote }}"
contains "$INSTALL" '"app_algoback_updated_contract_enabled": value("ALGOBACK_API_W_UPDATED_CONTRACT_ENABLED") == "true"'
contains "$INSTALL" "printf 'ALGOBACK_API_W_UPDATED_CONTRACT_ENABLED=%s"
contains "$DEPLOYMENT_ROOT/env/app.env.j2" 'app_algoback_updated_contract_enabled | default(true)'
contains "$DEPLOYMENT_ROOT/ansible/site.yml" 'app_algoback_updated_contract_enabled: true'

contains "$DEPLOYMENT_ROOT/env/frontend-runtime-config.json.j2" "app_frontend_api_base_url"
contains "$NGINX_CONF" "location = /runtime-config.json"
contains "$NGINX_CONF" 'app_csp_connect_origins'
contains "$NGINX_CONF" 'app_algoback_billing_api_base_url'
contains "$NGINX_CONF" 'app_algoback_billing_modal_base_url'
contains "$NGINX_CONF" 'unique | list'
contains "$NGINX_CONF" '"connect-src " ~'
contains "$NGINX_CONF" 'app_csp_connect_origins) | join'
contains "$NGINX_CONF" '"frame-src " ~'
contains "$NGINX_CONF" 'app_csp_frame_origins) | join'
contains "$NGINX_CONF" 'add_header Content-Security-Policy "{{ app_frontend_csp }}" always;'
contains "$NGINX_CONF" 'add_header Permissions-Policy "camera=(), microphone=(), geolocation=()" always;'
contains "$NGINX_CONF" 'add_header X-Frame-Options "DENY" always;'
contains "$NGINX_CONF" 'add_header Referrer-Policy "no-referrer" always;'
contains "$NGINX_CONF" 'app_frontend_csp'
not_contains "$NGINX_CONF" "connect-src *"
not_contains "$NGINX_CONF" "frame-src *"
not_contains "$NGINX_CONF" 'authentication.cardinalcommerce.com'
contains "$NGINX_CONF" "server_name {{ app_api_domain }};"

NGINX_ROLE="$DEPLOYMENT_ROOT/ansible/roles/nginx/tasks/main.yml"
NGINX_VALIDATOR="$SCRIPTS/platform/validate-nginx-site.sh"
contains "$NGINX_ROLE" 'backup: true'
contains "$NGINX_ROLE" 'validate: "{{ app_scripts_root }}/validate-nginx-site.sh %s {{ app_nginx_site }}"'
contains "$NGINX_ROLE" 'rescue:'
contains "$NGINX_ROLE" 'remote_src: true'
contains "$NGINX_ROLE" 'Se restauró el sitio'
contains "$NGINX_ROLE" 'Registrar sitio Nginx predeterminado anterior'
contains "$NGINX_ROLE" 'Restaurar sitio Nginx predeterminado anterior'
contains "$NGINX_ROLE" 'Notificar recarga solo después de validar el sitio'
before "$NGINX_ROLE" 'Habilitar sitio de aplicación' 'Eliminar sitio Nginx predeterminado después de instalar el candidato'
before "$NGINX_ROLE" 'Eliminar sitio Nginx predeterminado después de instalar el candidato' 'Validar configuración candidata antes de recargar'
before "$NGINX_ROLE" 'Validar configuración candidata antes de recargar' 'Notificar recarga solo después de validar el sitio'
contains "$DEPLOYMENT_ROOT/ansible/roles/nginx/handlers/main.yml" 'state: reloaded'
bash -n "$NGINX_VALIDATOR"
contains "$NGINX_VALIDATOR" 'Expected exactly one /etc/nginx/sites-enabled/* include'
contains "$NGINX_VALIDATOR" 'nginx -t -p /etc/nginx/ -c "$staging/nginx.conf"'
bash "$TEST_DIR/nginx-render.test.sh"
pass "Nginx valida el candidato, restaura ante error y recarga solo tras validar"

# Un archivo de respuestas con la contraseña de la base dentro acabaría en un
# repositorio o en un correo. Los secretos se generan o se piden ocultos.
not_contains "$INSTALL" "printf 'DB_APP_PASSWORD"
not_contains "$INSTALL" "printf 'JWT_SECRET"
not_contains "$INSTALL" "printf 'REFRESH_TOKEN_PEPPER"
not_contains "$INSTALL" "printf 'MFA_ENCRYPTION_KEY"
not_contains "$INSTALL" "printf 'ON_PREMISES_SETUP_TOKEN"
not_contains "$INSTALL" "printf 'ALGOBACK_BILLING_API_KEY"
not_contains "$INSTALL" "printf 'ALGOBACK_BILLING_HMAC_SECRET"
contains "$INSTALL" "No contiene ningún secreto"

# Sin terminal, una variable sin valor es un error y no una pregunta que nadie
# va a contestar.
contains "$PROMPTS" "PROMPTS_INTERACTIVE"
contains "$PROMPTS" "no hay terminal para preguntarlo"

pass "install.sh pregunta con validación y nunca guarda secretos"
contains "$SCRIPTS/build-clean-install-backup.sh" "INSERT INTO algoback_plan_catalog_state"
# Los mapeos de planes viajan desde la base fuente, donde los estableció la
# migración 110; el generador no los reescribe (antes duplicaba la tabla del
# upgrade y las dos podían separarse sin aviso). Lo que sí exige es que la
# restauración real los contenga.
contains "$SCRIPTS/build-clean-install-backup.sh" "KEEP_DATA_TABLES=(plans currency_denominations algoback_plan_mappings"
# 138: las plantillas del plan de cuentas viajan en el baseline y la
# restauración real las comprueba; sin ellas ninguna empresa inicializaría su
# contabilidad.
contains "$SCRIPTS/build-clean-install-backup.sh" "accounting_chart_templates accounting_chart_template_accounts"
contains "$SCRIPTS/build-clean-install-backup.sh" "optional_count('accounting_chart_template_roles')"
contains "$SCRIPTS/build-clean-install-backup.sh" "to_regclass('public.accounting_chart_template_roles')"
contains "$SCRIPTS/lib/runtime-privileges.sql" "ON accounting_chart_template_roles FROM"
contains "$SCRIPTS/build-clean-install-backup.sh" "accounting_chart_template_roles fiscal_document_types"
contains "$SCRIPTS/build-clean-install-backup.sh" "optional_count('fiscal_document_types')"
contains "$SCRIPTS/lib/runtime-privileges.sql" "ON fiscal_document_types FROM"
# 144: el catálogo de conservación contable viaja en el baseline, se comprueba
# al restaurar y el runtime no lo escribe.
contains "$SCRIPTS/build-clean-install-backup.sh" "fiscal_document_types accounting_retention_classes"
# 160: los catálogos de plataforma de Cuentas de Clientes viajan en el baseline.
contains "$SCRIPTS/build-clean-install-backup.sh" "account_regulatory_classes account_product_types account_movement_types"
contains "$SCRIPTS/build-clean-install-backup.sh" "compliance_supervisors compliance_institution_types compliance_obligation_catalog"
contains "$SCRIPTS/build-clean-install-backup.sh" "compliance_retention_rules)"
# 162: el catálogo de tipos de movimiento viaja en el baseline y el runtime solo
# añade movimientos e historia de retenciones; nunca reescribe el catálogo.
contains "$SCRIPTS/build-clean-install-backup.sh" "optional_count('account_movement_types')"
contains "$SCRIPTS/lib/runtime-privileges.sql" "ON account_movement_types FROM"
contains "$SCRIPTS/lib/runtime-privileges.sql" "ON customer_account_movements, customer_account_hold_events FROM"
contains "$SCRIPTS/lib/runtime-privileges.sql" "REVOKE DELETE, TRUNCATE ON customer_account_holds FROM"
# 163: depósitos y comprobantes son de solo añadir para el runtime; el
# generador de baseline verifica cada versión ≥137 tras su SQL (D-007).
contains "$SCRIPTS/lib/runtime-privileges.sql" "REVOKE UPDATE, DELETE, TRUNCATE ON customer_account_deposits, customer_account_vouchers FROM"
contains "$SCRIPTS/build-baseline-from-history.sh" "verify_version <= 136 || verify_version == LATEST"
# 164: un retiro solo avanza por sus transiciones (sin DELETE/TRUNCATE) y su
# comprobante es de solo añadir.
contains "$SCRIPTS/lib/runtime-privileges.sql" "REVOKE DELETE, TRUNCATE ON customer_account_withdrawals FROM"
contains "$SCRIPTS/lib/runtime-privileges.sql" "REVOKE UPDATE, DELETE, TRUNCATE ON customer_account_withdrawal_vouchers FROM"
# 168: estados de cuenta emitidos, de solo añadir (snapshot y huellas inmutables).
contains "$SCRIPTS/lib/runtime-privileges.sql" "REVOKE UPDATE, DELETE, TRUNCATE ON customer_account_statements FROM"
contains "$REPO_ROOT/database/algocredito_verify_168_customer_accounts_statements.sql" "-- verify-mode: read-only"
# 169: transferencias y reversos avanzan por transiciones guardadas (sin DELETE ni
# TRUNCATE); historia y comprobantes de solo añadir.
contains "$SCRIPTS/lib/runtime-privileges.sql" "REVOKE DELETE, TRUNCATE ON customer_account_transfers, customer_account_transfer_reversals FROM"
contains "$SCRIPTS/lib/runtime-privileges.sql" "REVOKE UPDATE, DELETE, TRUNCATE ON customer_account_transfer_events, customer_account_transfer_vouchers FROM"
contains "$REPO_ROOT/database/algocredito_verify_169_customer_accounts_transfers.sql" "-- verify-mode: read-only"
# 170: pagos de préstamos desde cuentas: avanzan por transiciones guardadas (sin
# DELETE ni TRUNCATE); historia y comprobantes de solo añadir.
contains "$SCRIPTS/lib/runtime-privileges.sql" "REVOKE DELETE, TRUNCATE ON customer_account_loan_payments FROM"
contains "$SCRIPTS/lib/runtime-privileges.sql" "REVOKE UPDATE, DELETE, TRUNCATE ON customer_account_loan_payment_events, customer_account_loan_payment_vouchers FROM"
contains "$REPO_ROOT/database/algocredito_verify_170_customer_accounts_loan_payments.sql" "-- verify-mode: read-only"
# 171: débitos automáticos: mandatos, configuración y ejecuciones avanzan por
# transiciones guardadas (sin DELETE ni TRUNCATE); historia e intentos de solo añadir.
contains "$SCRIPTS/lib/runtime-privileges.sql" "REVOKE DELETE, TRUNCATE ON customer_account_autodebit_settings, customer_account_autodebit_mandates, customer_account_autodebit_executions FROM"
contains "$SCRIPTS/lib/runtime-privileges.sql" "REVOKE UPDATE, DELETE, TRUNCATE ON customer_account_autodebit_mandate_events, customer_account_autodebit_attempts FROM"
contains "$REPO_ROOT/database/algocredito_verify_171_customer_accounts_autodebit.sql" "-- verify-mode: read-only"
# 172: alertas de débitos automáticos: avanzan por transiciones guardadas (sin DELETE
# ni TRUNCATE); su historia, de solo añadir.
contains "$SCRIPTS/lib/runtime-privileges.sql" "REVOKE DELETE, TRUNCATE ON customer_account_autodebit_alerts FROM"
contains "$SCRIPTS/lib/runtime-privileges.sql" "REVOKE UPDATE, DELETE, TRUNCATE ON customer_account_autodebit_alert_events FROM"
contains "$REPO_ROOT/database/algocredito_verify_172_customer_accounts_autodebit_alerts.sql" "-- verify-mode: read-only"
contains "$SCRIPTS/build-clean-install-backup.sh" "optional_count('account_product_types')"
contains "$SCRIPTS/lib/runtime-privileges.sql" "account_regulatory_authorizations FROM"
# 161: el runtime no registra ni importa autorizaciones; solo el rol regulatorio
# dedicado importa documentos firmados, y migrate/restore lo transmiten.
contains "$SCRIPTS/lib/runtime-privileges.sql" "REVOKE EXECUTE ON FUNCTION account_authorization_record_160("
contains "$SCRIPTS/lib/runtime-privileges.sql" "REVOKE EXECUTE ON FUNCTION account_authorization_import_161("
contains "$SCRIPTS/lib/runtime-privileges.sql" "ON account_signed_authorizations, platform_installation_identity FROM"
contains "$SCRIPTS/lib/runtime-privileges.sql" "REGULATORY_ROLE_INVALID"
contains "$MIGRATE" "regulatory_role="
contains "$RESTORE" "APP_DB_REGULATORY_ROLE"
contains "$SCRIPTS/build-clean-install-backup.sh" "optional_count('accounting_retention_classes')"
contains "$SCRIPTS/lib/runtime-privileges.sql" "ON accounting_retention_classes FROM"
contains "$SCRIPTS/build-clean-install-backup.sh" "optional_count('accounting_chart_template_accounts')"
contains "$SCRIPTS/build-clean-install-backup.sh" 'FROM algoback_plan_mappings WHERE status='"'"'ACTIVE'"'"''
contains "$DEPLOYMENT_ROOT/env/app.env.j2" "INTERNAL_PLATFORM_CURRENT_SECRET"
before "$UPDATE" 'STAGE="configuracion"' 'STAGE="migraciones"'
before "$UPDATE" 'STAGE="backup"' 'STAGE="migraciones"'
before "$UPDATE" 'STAGE="migraciones"' 'STAGE="activacion"'
before "$PACKAGE" '"$SCRIPT_DIR/build-artifact.sh" "$component"' 'app_package_seal "$PACKAGE"'
pass "Fallo de dependencias, pruebas o build detiene antes de activar"

contains "$SCANNER" "'--stream'"
not_contains "$SCANNER" "'--fdpass'"
contains "$VERIFY" '--no-summary --stream "$clean_file"'
not_contains "$VERIFY" '--no-summary --fdpass'
contains "$CLAMAV_ROLE" '- --stream'
not_contains "$CLAMAV_ROLE" '- --fdpass'
contains "$DEPLOYMENT_README" 'clamdscan --no-summary --stream'
not_contains "$DEPLOYMENT_README" 'clamdscan --no-summary --fdpass'
pass "ClamAV usa streaming y el contrato prohíbe fdpass"

contains "$INTERNAL_ROUTES" "get('/operations/health'"
contains "$OPERATIONAL_HEALTH" "BACKUP_STATUS_PATH"
contains "$OPERATIONAL_HEALTH" "getJobWorkerHealth"
not_contains "$OPERATIONAL_HEALTH" "DATABASE_URL"
not_contains "$OPERATIONAL_HEALTH" "CLAMAV_SOCKET"
pass "Health operacional M2M sanitizado"

# Un release es una carpeta completa; current y previous se conmutan con
# rename(2). La base se migra con la carpeta database del release.
contains "$LAYOUT_LIB" 'os.replace(sys.argv[1], sys.argv[2])'
contains "$LAYOUT_LIB" 'app_layout_swap_link "$(app_layout_previous_release_link)" "$current"'
contains "$LAYOUT_LIB" 'app_layout_adopt_components'
not_contains "$INSTALL_RELEASE" 'PREVIOUS_RELEASE'
contains "$DATABASE_MODULE" '--check-pending "$database_dir"'
contains "$DATABASE_MODULE" 'migration_mode_args+=(--maintenance-window)'
contains "$MIGRATE" 'systemctl is-active --quiet "$APP_API_UNIT"'
contains "$DATABASE_MODULE" 'Sin migraciones nuevas; reconciliando privilegios y verificando runtime.'
contains "$MIGRATE" "internal_platform_tenant_ids_v074('',NULL,NULL,NULL,NULL,1,0)"
contains "$MIGRATE" 'No existen migraciones nuevas.'
contains "$DEPLOYMENT_ROOT/scripts/activate-release.sh" 'app_layout_activate "$RELEASE_DIR"'
pass "Release incremental inmutable, reutilizable, sin migraciones vacías y activación atómica"

# El baseline viaja en el paquete: build-artifact.sh copia el que nombra el
# manifiesto, con su SHA-256 comprobado, y ningún otro .backup.
contains "$ARTIFACT_BUILD" 'cp -p "$SOURCE_ROOT/database/$artifact" "$CONTENT/"'
contains "$ARTIFACT_BUILD" 'no coincide con el SHA-256 del manifiesto'
pass "El baseline canónico viaja al release; los backups operativos no"

contains "$DATABASE_MODULE" "pg_dump"
contains "$DATABASE_MODULE" "pg_restore --list"
contains "$DATABASE_MODULE" "configuration.tar.gz"
contains "$DATABASE_MODULE" "SHA256SUMS"
not_contains "$UPDATE" "pg_restore --clean"
not_contains "$DATABASE_MODULE" "pg_restore --clean"
before "$UPDATE" '  database_backup' 'database_migrate "$RELEASE_DIR/database"'
pass "Backup validado antes de migrar; restauración automática destructiva ausente"

contains "$DATABASE_MODULE" '"$SCRIPT_DIR/migrate.sh" ${migration_mode_args[@]+"${migration_mode_args[@]}"} "$database_dir"'
# El mensaje pasó de una línea a un parte de estado: hacía falta distinguir
# «el release no llegó a activarse» de «la base pudo avanzar a medias», que es
# lo único que importa decidir a las tres de la mañana.
contains "$UPDATE" 'PostgreSQL no se revierte solo'
contains "$UPDATE" 'sin cambios, sigue en servicio'
before "$UPDATE" 'database_migrate "$RELEASE_DIR/database"' '"$SCRIPT_DIR/activate-release.sh" "$RELEASE_DIR"'
pass "Migración fallida conserva release estable y exige intervención DB"

# La versión nueva que no supera el health check vuelve sola a la anterior
# (si no hubo migraciones); rollback.sh usa la misma activación.
contains "$UPDATE" 'app_layout_restore "$PREVIOUS_RELEASE"'
contains "$UPDATE" 'ROLLBACK_RESULT="not_safe"'
contains "$ROLLBACK_SCRIPT" 'app_layout_activate "$TARGET"'
contains "$ROLLBACK_SCRIPT" 'app_layout_restore "$CURRENT"'
contains "$BACKEND_MODULE" 'systemctl restart "$unit"'
contains "$BACKEND_MODULE" 'APP_API_HEALTH_TIMEOUT_SECONDS:-90'
contains "$BACKEND_MODULE" 'systemctl show --property=ActiveState --value "$unit"'
contains "$BACKEND_MODULE" 'backend_health_payload_is_ready "$body"'
contains "$BACKEND_MODULE" 'curl --silent --max-time "$remaining" --connect-timeout "$remaining"'
not_contains "$BACKEND_MODULE" 'curl --silent --show-error --fail'
pass "Versión que no inicia vuelve automáticamente a la anterior"

contains "$SCRIPTS/platform/nginx.sh" 'nginx -t >/dev/null 2>&1 || fail'
contains "$SCRIPTS/platform/clamav.sh" 'systemctl is-active --quiet clamav-daemon'
before "$UPDATE" 'platform_clamav_require_active' 'database_migrate "$RELEASE_DIR/database"'
pass "Nginx inválido o ClamAV no disponible detienen la actualización"

contains "$ROLLBACK" 'app_layout_release_complete "$TARGET"'
contains "$ROLLBACK" 'La base de datos no se revierte'
contains "$SYSTEMD_UNIT" 'WorkingDirectory={{ app_app_root }}/current/backend'
contains "$NGINX_CONF" 'root {{ app_app_root }}/current/frontend;'
pass "Rollback atómico, verificado y sin reversión DB implícita"

contains "$SYSTEMD_UNIT" "Restart=on-failure"
contains "$SYSTEMD_UNIT" "WantedBy=multi-user.target"
contains "$ANSIBLE_ROLE" "enabled: true"
contains "$VERIFY" "systemctl is-enabled --quiet \${APP_SLUG}-api"
contains "$VERIFY" "systemctl is-enabled --quiet nginx"
contains "$STATUS" "updates.jsonl"
pass "Reinicio Debian y estado operacional cubiertos"

# La version de esquema que se escribe en el .env tiene que salir de la cadena
# de migraciones del paquete. Un numero escrito a mano en la plantilla se queda
# viejo en silencio en cuanto se anade una migracion, y entonces una instalacion
# limpia arranca declarando una version que no es la suya.
not_contains "$REPO_ROOT/deployment/env/app.env.j2" "app_expected_schema_version | default("
contains "$REPO_ROOT/deployment/scripts/install.sh" 'LATEST_SCHEMA_VERSION="$('
contains "$REPO_ROOT/deployment/scripts/install.sh" '"app_expected_schema_version": int(value("LATEST_SCHEMA_VERSION"))'
esquema_paquete="$(
  ls "$REPO_ROOT/database" |
    sed -nE 's/^algocredito_upgrade_0*([0-9]+).*\.sql$/\1/p' |
    sort -n | tail -1
)"
esquema_backend="$(
  sed -nE 's/.*EXPECTED_SCHEMA_VERSION.*default\(([0-9]+)\).*/\1/p' \
    "$REPO_ROOT/backend/src/core/config/environment.ts"
)"
[[ "$esquema_paquete" == "$esquema_backend" ]] ||
  fail "Cadena de migraciones en $esquema_paquete; backend espera $esquema_backend."
pass "Version de esquema derivada del paquete y alineada con el backend ($esquema_paquete)"

# El nombre visible se resuelve en tiempo de ejecucion contra la configuracion
# del servidor. Si vuelve a escribirse en una plantilla o un componente, el dia
# que se renombre la aplicacion habria que recompilar y republicar el frontend
# para cambiar una cadena, que es justo lo que este diseno evita. El unico sitio
# donde puede aparecer es el valor por defecto de BrandService.
marca_suelta="$(
  grep -rl "AlgoCredito" "$REPO_ROOT/frontend/src" \
    --include="*.html" --include="*.ts" 2>/dev/null |
    grep -v "\.spec\.ts$" |
    grep -v "core/brand\.service\.ts$" || true
)"
[[ -z "$marca_suelta" ]] ||
  fail "Nombre de la aplicacion escrito fuera de BrandService: $marca_suelta"
pass "El nombre visible solo vive en BrandService; el resto lo lee en ejecucion"

# Un bloque `bash -c` entrecomillado con comillas simples no puede llevar
# comillas simples dentro: la primera cierra el bloque y el resto del comando
# llega partido. Paso el despliegue entero por esto: Node recibia
# `await import(./dist/...)` sin comillas y moria con Unexpected token, ya
# activada la etapa de validacion del release.
bloque_bash_c="$(
  awk '/bash -c .$/{dentro=1; next} dentro && /^. /{dentro=0} dentro' \
    "$BACKEND_MODULE"
)"
if printf '%s' "$bloque_bash_c" | grep -q "'"; then
  fail "Hay comillas simples dentro de un bash -c entrecomillado en deploy.sh."
fi
contains "$BACKEND_MODULE" 'await import(\"./dist/core/config/environment.js\")'
pass "El bloque bash -c de deploy.sh no se rompe por comillas"

# Las pruebas del backend leen archivos vecinos para comprobar que el codigo y
# el esquema digan lo mismo. El area de compilacion tiene que reproducir la
# estructura del repositorio, no una carpeta plana, o fallan con ENOENT.
contains "$ARTIFACT_BUILD" 'cd "$WORK_DIR/src/backend"'
contains "$ARTIFACT_BUILD" '"$SOURCE_ROOT/database/" "$WORK_DIR/src/database/"'
# Y necesitan configuracion: el area de compilacion no lleva `.env` a proposito.
contains "$ARTIFACT_BUILD" 'DATABASE_URL='
contains "$ARTIFACT_BUILD" 'JWT_SECRET='
pass "El area de compilacion reproduce el repositorio y da configuracion a las pruebas"

# El respaldo necesita un rol que pueda leer las filas de todas las empresas.
# Con el rol de la aplicacion, `pg_dump` sale vacio y nadie lo nota hasta que
# hay que restaurar. `backup.sh` lo comprueba y se niega a continuar; la
# instalacion tiene que crear ese rol para que el respaldo nocturno funcione.
PG_ROLE="$REPO_ROOT/deployment/ansible/roles/postgresql/tasks/main.yml"
contains "$PG_ROLE" "app_db_backup_user"
contains "$PG_ROLE" "LOGIN,NOSUPERUSER,NOCREATEDB,NOCREATEROLE,BYPASSRLS"
contains "$PG_ROLE" "type: sequence"
contains "$PG_ROLE" "objs: ALL_IN_SCHEMA"
contains "$REPO_ROOT/deployment/scripts/backup.sh" "rolbypassrls"
# Y su entorno propio: con el de la aplicacion apuntaria al rol equivocado.
contains "$REPO_ROOT/deployment/systemd/app-backup.service.j2" "APP_BACKUP_ENV_FILE"
[[ -f "$REPO_ROOT/deployment/env/backup.env.j2" ]] \
  || fail "Falta la plantilla del entorno de respaldo."
pass "El respaldo tiene rol propio con BYPASSRLS y su propio entorno"

# No basta crear bien el rol una vez. Cada migracion debe conservar el acceso
# de backup y el release no debe activarse si ese contrato se rompe.
BACKUP_VERIFY="$REPO_ROOT/deployment/scripts/verify-backup-access.sh"
contains "$BACKUP_VERIFY" "public.organizations"
contains "$BACKUP_VERIFY" "pg_dump --format=custom"
contains "$BACKUP_VERIFY" "pg_restore --list"
contains "$BACKUP_VERIFY" "has_table_privilege"
contains "$BACKUP_VERIFY" "has_sequence_privilege"
contains "$DATABASE_MODULE" 'STAGE="verificacion_acceso_respaldo"'
before "$DATABASE_MODULE" 'Esquema PostgreSQL $actual_schema_version; release requiere' 'STAGE="verificacion_acceso_respaldo"'
contains "$REPO_ROOT/deployment/scripts/verify-installation.sh" \
  'verify-backup-access.sh'
contains "$REPO_ROOT/deployment/scripts/verify-installation.sh" \
  'systemctl start "$APP_BACKUP_UNIT"'
pass "Grants, RLS y dump se verifican despues de migrar y antes de activar"

# PostgreSQL concede CONNECT a PUBLIC por defecto: cualquier rol del mismo
# clúster podria conectarse a esta base.
contains "$PG_ROLE" "Revocar CONNECT de PUBLIC"
contains "$PG_ROLE" "roles: PUBLIC"
pass "CONNECT revocado de PUBLIC y concedido solo a los roles de la aplicacion"

# El respaldo previo a migrar no puede usar el rol de migraciones: la base
# fuerza seguridad por fila y `FORCE ROW LEVEL SECURITY` alcanza al dueño, asi
# que PostgreSQL rechaza el volcado. Tiene que elegir un rol capaz de evitar
# RLS y comprobarlo antes de volcar, no despues.
contains "$DATABASE_MODULE" "puede_evitar_rls"
contains "$DATABASE_MODULE" "rolbypassrls"
not_contains "$DATABASE_MODULE" 'pg_dump \\
  --format=custom \\
  --compress=6 \\
  --file="$BACKUP_DIR/postgresql.dump" \\
  "$MIGRATION_DATABASE_URL"'
before "$DATABASE_MODULE" "puede_evitar_rls" '"$SCRIPT_DIR/migrate.sh"'
pass "El respaldo previo a migrar usa un rol capaz de leer la base completa"

# Un archivo de entorno escrito a mano lleva comillas simples o dobles segun
# quien lo escriba. Antes solo se quitaban las dobles: con comillas simples la
# URL conservaba los apostrofos, psql no podia conectar, y el mensaje decia que
# el rol no evitaba RLS. Dos intentos persiguiendo el problema equivocado.
BACKUP_SH="$REPO_ROOT/deployment/scripts/backup.sh"
contains "$BACKUP_SH" "quitar_comillas"
not_contains "$BACKUP_SH" 'ENV_BACKUP_ROOT="${ENV_BACKUP_ROOT%\"}"'
# Y el error de psql no puede descartarse: distinguir «no conecto» de «el rol
# no evita RLS» es la diferencia entre revisar la clave o revisar permisos.
contains "$BACKUP_SH" "No se pudo conectar a la base para respaldarla"
not_contains "$BACKUP_SH" 'rolname = current_user" 2>/dev/null'
pass "El respaldo acepta ambas comillas y distingue fallo de conexion de fallo de rol"

# El nombre de la instancia sale de identity.sh, nunca escrito en duro. Un
# `sudo -u algocredito` literal funciona hasta el dia en que la aplicacion se
# renombra, y entonces falla en mitad de un despliegue.
# `grep -H` ya antepone el archivo: no hace falta componerlo con sed dentro de
# una sustitucion, que es justo el anidamiento de comillas que rompio tres
# despliegues.
NOMBRES_DUROS="$(
  grep -rHnE "\balgocredito\b" "$REPO_ROOT"/deployment/scripts/*.sh 2>/dev/null \
    | grep -v "build-clean-install-backup.sh" \
    | grep -vE "APP_|algocredito_upgrade|algocredito_install|algocredito_verify" \
    | grep -vE "algocredito_preflight|algocredito_full|algocredito-backend" \
    | grep -vE "algocredito-frontend|algocredito-database|algocredito\.env" \
    | grep -vE ":[0-9]+:[[:space:]]*#" \
    | grep -v "APP_SLUG:-" \
    || true
)"
[[ -z "$NOMBRES_DUROS" ]] || fail "Nombre de instancia en duro:
$NOMBRES_DUROS"
pass "Los scripts derivan el nombre de la instancia, no lo escriben"

# El respaldo se comprueba como cualquier otro servicio. Sin esto una
# instalacion puede verificarse «correcta» sin que nada respalde la base.
contains "$REPO_ROOT/deployment/scripts/verify-installation.sh" "backup.timer"
contains "$REPO_ROOT/deployment/scripts/preflight.sh" "backup.timer"
# Y el estado se lee por su valor: `restoreTestedAt` siempre existe, escrito
# como null, asi que comprobar la clave daba por buena una prueba que no fue.
contains "$REPO_ROOT/deployment/scripts/preflight.sh" "lastBackupAt"
contains "$REPO_ROOT/deployment/scripts/preflight.sh" "lastBackupOk"
# Se prohibe extraerla, no mencionarla: el comentario que explica por que no
# se usa tiene que poder nombrarla.
not_contains "$REPO_ROOT/deployment/scripts/preflight.sh" 's/.*"completedAt"'
pass "El temporizador de respaldo se verifica y su estado se lee por valor"

# La copia local es la red corta: siete dias. La retencion larga y fuera del
# servidor se maneja a nivel de VM, que es donde protege de perder la maquina.
contains "$REPO_ROOT/deployment/systemd/app-backup.service.j2" \
  "APP_BACKUP_RETENTION_DAYS=7"
contains "$REPO_ROOT/deployment/scripts/backup.sh" \
  "APP_BACKUP_RETENTION_DAYS:-\${APP_BACKUP_RETENTION_DAYS:-7}"
# Y el borrado no puede fallar en silencio: sin limpieza el disco se llena y
# entonces dejan de hacerse respaldos nuevos.
not_contains "$REPO_ROOT/deployment/scripts/backup.sh" \
  "-delete 2>/dev/null"
contains "$REPO_ROOT/deployment/scripts/backup.sh" "purgar_antiguas"
pass "Retencion local de siete dias y limpieza que avisa si falla"

"$TEST_DIR/embedded-snippets.test.sh"
"$TEST_DIR/locale-and-stderr.test.sh"
# ---------------------------------------------------------------------------
# `grep -q` al final de una tubería, con `pipefail`, miente.
#
# grep sale en cuanto encuentra la primera coincidencia; quien escribe muere
# con SIGPIPE; y `pipefail` hace que la tubería devuelva error **habiendo
# encontrado lo que buscaba**. Un temporizador de respaldo instalado y
# habilitado se informó como inexistente por esto.
#
# Todos estos scripts llevan `set -Eeuo pipefail`, así que el patrón está
# prohibido en todos.
# ---------------------------------------------------------------------------
for script in "$DEPLOYMENT_ROOT"/scripts/*.sh "$DEPLOYMENT_ROOT"/scripts/lib/*.sh; do
  grep -qE '^set -[A-Za-z]*e[A-Za-z]*o pipefail|^set -o pipefail' "$script" || continue
  SOSPECHOSAS="$(grep -nE '\|[[:space:]]*grep[^|]*[[:space:]]-[a-zA-Z]*q' "$script" \
    | grep -vE '^[0-9]+:[[:space:]]*#' || true)"
  [[ -z "$SOSPECHOSAS" ]] \
    || fail "$(basename "$script") usa 'grep -q' tras una tubería con pipefail: $SOSPECHOSAS"
done
pass "Ningún script cierra una tubería con grep -q bajo pipefail"

# ---------------------------------------------------------------------------
# Toda función de librería que un script use, tiene que estar cargada.
#
# `install.sh` llamaba a `app_require_consistent_version` sin hacer `source` de
# lib/version.sh: una edición anterior insertó la línea buscando un patrón que
# ese archivo no usa, así que no se aplicó y nadie lo notó. `bash -n` lo da por
# bueno —sintácticamente lo es— y el fallo solo aparece al ejecutarlo.
# ---------------------------------------------------------------------------
for libreria in "$DEPLOYMENT_ROOT"/scripts/lib/*.sh; do
  nombre_lib="$(basename "$libreria")"
  FUNCIONES="$(grep -oE '^[a-z_]+\(\)' "$libreria" | tr -d '()' || true)"
  [[ -n "$FUNCIONES" ]] || continue

  for script in "$DEPLOYMENT_ROOT"/scripts/*.sh; do
    USADAS=""
    while read -r funcion; do
      [[ -n "$funcion" ]] || continue
      if grep -vE '^[[:space:]]*#' "$script" | grep -qE "(^|[^a-z_])${funcion}([^a-z_]|$)"; then
        USADAS="$USADAS $funcion"
      fi
    done <<< "$FUNCIONES"

    [[ -n "$USADAS" ]] || continue
    grep -q "lib/$nombre_lib" "$script" \
      || fail "$(basename "$script") usa$USADAS de $nombre_lib y no hace source de esa librería."
  done
done
pass "Toda librería usada está cargada por quien la usa"

# Layout canónico: backend/, frontend/, database/ y deployment/ en la raíz.
# El layout anterior bajo outputs/ no se soporta; si una ruta vuelve a
# apuntar allí, el despliegue fallaría con ENOENT en el servidor.
for componente in backend frontend database deployment; do
  [[ -d "$REPO_ROOT/$componente" ]] || fail "falta $componente/ en la raíz del proyecto."
done
LAYOUT_ANTERIOR="$(
  grep -rnIE "outputs/(algocredito|prestaflow)-|'outputs', '" \
    "$REPO_ROOT/deployment/scripts" "$REPO_ROOT/deployment/ansible" \
    "$REPO_ROOT/backend/test" 2>/dev/null || true
)"
[[ -z "$LAYOUT_ANTERIOR" ]] || fail "Rutas al layout outputs/ retirado:
$LAYOUT_ANTERIOR"
pass "Scripts, Ansible y pruebas usan el layout canónico backend/frontend/database/deployment"

"$TEST_DIR/clean-install-backup.test.sh"
"$TEST_DIR/backup-role-access.test.sh"
"$TEST_DIR/postgresql-preload-order.test.sh"
"$TEST_DIR/production-readiness-contract.test.sh"

echo
echo "Todos los contratos de despliegue fueron validados."
