# shellcheck shell=bash
# Componente database (esquema PostgreSQL). Lo usa deploy.sh; no se ejecuta solo.
#
# Desplegar solo la base respalda PostgreSQL y la configuración, aplica las
# migraciones pendientes con migrate.sh (que además reaplica y verifica los
# privilegios del rol runtime), comprueba el esquema final y que el rol de
# respaldo pueda leerlo, y publica un release nuevo cuyo backend y frontend son
# copia del activo. No compila nada.
#
# Es el único componente que exige el baseline binario: migrate.sh lo valida
# siempre (checksum y legibilidad) porque también es el que inicializa una base
# vacía. frontend y backend no lo necesitan y no lo piden.

database_source_hash() {
  app_release_component_hash "$PROJECT_ROOT/database"
}

database_require_baseline() {
  local manifest="$PROJECT_ROOT/database/algocredito_baseline.json" artifact
  [[ -f "$manifest" ]] || fail "Fuente incompleta: $manifest"
  artifact="$(python3 - "$manifest" <<'PY'
import json
import sys
with open(sys.argv[1], encoding='utf-8') as stream:
    print(json.load(stream)['artifact'])
PY
)"
  [[ "$artifact" =~ ^algocredito_baseline_v[0-9]{3,}\.backup$ \
     && -f "$PROJECT_ROOT/database/$artifact" ]] \
    || fail "El manifiesto apunta a un baseline ausente o inválido."
}

# Migraciones, verificaciones, manifiesto y baseline, en el área de
# compilación. `archive/` guarda volcados históricos que no forman parte del
# esquema y no tienen por qué salir de la máquina de quien despliega.
database_stage() {
  install -d -o "$BUILD_USER" -g "$BUILD_GROUP" -m 0750 "$STAGING_ROOT/database"
  rsync -a --delete \
    --include 'algocredito_baseline_v*.backup' \
    --exclude '*.backup' --exclude 'archive/' --exclude '*.dump' \
    --exclude .DS_Store --exclude .git \
    "$PROJECT_ROOT/database/" \
    "$STAGING_ROOT/database/"
}

# Instala un artifact de base en database/artifacts/<id>. No es un release: no
# se «activa» ni se vuelve atrás. Es el directorio con el que migrate.sh migra
# y queda como registro de con qué se migró.
database_install_artifact() {
  local artifact="$1" artifact_id="$2" directory
  directory="$(app_layout_database_artifacts)/$artifact_id"
  if [[ -f "$directory/algocredito_baseline.json" ]]; then
    COMPONENT_RELEASE="$directory"
    return 0
  fi
  rm -rf -- "$directory"
  INCOMING_DIR="$(app_layout_database_artifacts)/.incoming-$artifact_id-$$"
  app_artifact_extract "$artifact" database "$INCOMING_DIR"
  [[ -f "$INCOMING_DIR/algocredito_baseline.json" ]] \
    || fail "El artifact de base no trae algocredito_baseline.json."
  chown -R "root:$APP_GROUP" "$INCOMING_DIR"
  chmod 0750 "$INCOMING_DIR"
  find "$INCOMING_DIR" -type f -exec chmod 0640 {} +
  mv -- "$INCOMING_DIR" "$directory"
  INCOMING_DIR=""
  COMPONENT_RELEASE="$directory"
}

# Registra con qué artifact quedó migrada la base.
database_mark_applied() {
  local directory="$1" schema="$2"
  app_layout_swap_link "$(app_layout_database_applied)" "$directory"
  app_layout_history "$(
    ARTIFACT_VALUE="${directory##*/}" SCHEMA_VALUE="$schema" OPERATOR_VALUE="$OPERATOR" \
    DEPLOYMENT_VALUE="$DEPLOYMENT_ID" python3 -c 'import json,os
from datetime import datetime,timezone
print(json.dumps({"appliedAt":datetime.now(timezone.utc).isoformat(),"artifact":os.environ["ARTIFACT_VALUE"],
"schemaVersion":int(os.environ["SCHEMA_VALUE"]),"deployment":os.environ["DEPLOYMENT_VALUE"],
"operator":os.environ["OPERATOR_VALUE"]},separators=(",",":")))'
  )"
}

# ---------------------------------------------------------------------------
# Respaldo previo a migrar.
#
# Con qué rol se vuelca la base: no sirve el rol de migraciones. La base fuerza
# seguridad por fila y `FORCE ROW LEVEL SECURITY` alcanza también al dueño:
# PostgreSQL rechaza el volcado con «query would be affected by row-level
# security policy». Es la protección funcionando —sin ella el respaldo saldría
# vacío y nadie lo notaría hasta el día de restaurarlo—, pero el respaldo
# necesita un rol que sí pueda leerlo todo.
#
# Se prueban dos, en orden, y se comprueba antes de volcar que el elegido
# puede evitar RLS. Si ninguno sirve, se detiene: es preferible no desplegar a
# migrar sin respaldo.
# ---------------------------------------------------------------------------
puede_evitar_rls() {
  local url="$1"
  [[ -n "$url" ]] || return 1
  local respuesta
  respuesta="$(
    psql "$url" -X -Atqc \
      "SELECT rolbypassrls FROM pg_roles WHERE rolname = current_user" \
      2>/dev/null || true
  )"
  [[ "$respuesta" == "t" ]]
}

database_backup() {
  BACKUP_DIR="$BACKUP_ROOT/$DEPLOYMENT_ID"
  install -d -o root -g root -m 0700 "$BACKUP_DIR"

  local BACKUP_DATABASE_URL="" BACKUP_ROLE_ORIGIN="" candidato
  local BACKUP_ENV_FILE="$APP_ETC_DIR/backup.env"
  if [[ -r "$BACKUP_ENV_FILE" ]]; then
    candidato="$(
      grep -E '^DATABASE_URL=' "$BACKUP_ENV_FILE" | head -1 | cut -d= -f2- || true
    )"
    candidato="${candidato%\"}"; candidato="${candidato#\"}"
    candidato="${candidato%\'}"; candidato="${candidato#\'}"
    if puede_evitar_rls "$candidato"; then
      BACKUP_DATABASE_URL="$candidato"
      BACKUP_ROLE_ORIGIN="rol de respaldo de $BACKUP_ENV_FILE"
    fi
  fi

  if [[ -z "$BACKUP_DATABASE_URL" ]] && command -v pg_dump >/dev/null \
    && id postgres >/dev/null 2>&1 \
    && sudo -u postgres psql -X -Atqc "SELECT 1" >/dev/null 2>&1; then
    BACKUP_ROLE_ORIGIN="superusuario postgres por socket local"
  fi

  if [[ -z "$BACKUP_DATABASE_URL" && -z "$BACKUP_ROLE_ORIGIN" ]]; then
    fail "No hay ningún rol capaz de respaldar la base completa.

La base fuerza seguridad por fila, así que el rol de migraciones no puede
volcarla: el respaldo saldría incompleto o PostgreSQL lo rechazaría.

Crea un rol de respaldo y su archivo de entorno:

  CREATE ROLE ${APP_DB_BACKUP_ROLE} LOGIN PASSWORD '<clave-larga>' BYPASSRLS;
  GRANT CONNECT ON DATABASE ${APP_DB_NAME} TO ${APP_DB_BACKUP_ROLE};
  GRANT USAGE ON SCHEMA public TO ${APP_DB_BACKUP_ROLE};
  GRANT SELECT ON ALL TABLES IN SCHEMA public TO ${APP_DB_BACKUP_ROLE};
  ALTER DEFAULT PRIVILEGES IN SCHEMA public
    GRANT SELECT ON TABLES TO ${APP_DB_BACKUP_ROLE};

Y escribe su DATABASE_URL en $BACKUP_ENV_FILE."
  fi

  echo "Respaldo con $BACKUP_ROLE_ORIGIN."
  if [[ -n "$BACKUP_DATABASE_URL" ]]; then
    pg_dump \
      --format=custom \
      --compress=6 \
      --file="$BACKUP_DIR/postgresql.dump" \
      "$BACKUP_DATABASE_URL"
  else
    # La salida se redirige en lugar de usar `--file`: el directorio es
    # root:root 0700 y el usuario postgres no puede escribir dentro. Con la
    # redirección el archivo lo crea root, que es de quien debe ser.
    sudo -u postgres pg_dump \
      --format=custom \
      --compress=6 \
      "$APP_DB_NAME" >"$BACKUP_DIR/postgresql.dump"
  fi
  chmod 0600 "$BACKUP_DIR/postgresql.dump"
  tar --acls --xattrs --numeric-owner \
    -C "$(dirname "$APP_ETC_DIR")" -czf "$BACKUP_DIR/configuration.tar.gz" "$(basename "$APP_ETC_DIR")"
  chmod 0600 "$BACKUP_DIR/configuration.tar.gz"

  # -------------------------------------------------------------------------
  # Este archivo lleva secretos en claro.
  #
  # `/etc/<slug>` contiene la credencial de PostgreSQL, el secreto de firma de
  # los tokens y la clave con la que se cifran los segundos factores. Aquí, en
  # el propio servidor y en 0600 de root, eso es razonable: quien pueda leerlo
  # ya tiene la máquina.
  #
  # Lo que no es razonable es que salga de aquí tal cual. APP_BACKUP_ENCRYPT_CMD
  # recibe el archivo por la entrada estándar y escribe el resultado cifrado
  # por la salida. Sirve cualquier herramienta:
  #
  #   age -r age1...            gpg --encrypt -r ...            un cliente de KMS
  #
  # Sin configurar, no se cifra y se deja dicho. No se elige una herramienta
  # por el operador: la gestión de claves es suya.
  # -------------------------------------------------------------------------
  local BACKUP_ENCRYPT_CMD="${APP_BACKUP_ENCRYPT_CMD:-}"
  if [[ -n "$BACKUP_ENCRYPT_CMD" ]]; then
    if "$SHELL" -c "$BACKUP_ENCRYPT_CMD" \
         < "$BACKUP_DIR/configuration.tar.gz" \
         > "$BACKUP_DIR/configuration.tar.gz.enc" 2>/dev/null \
       && [[ -s "$BACKUP_DIR/configuration.tar.gz.enc" ]]; then
      chmod 0600 "$BACKUP_DIR/configuration.tar.gz.enc"
      shred -u "$BACKUP_DIR/configuration.tar.gz" 2>/dev/null \
        || rm -f "$BACKUP_DIR/configuration.tar.gz"
      echo "Configuración cifrada: configuration.tar.gz.enc"
    else
      # Un cifrado que falla en silencio deja el archivo en claro creyendo que
      # está protegido. Eso es peor que no cifrar, así que se detiene.
      rm -f "$BACKUP_DIR/configuration.tar.gz.enc"
      fail "APP_BACKUP_ENCRYPT_CMD falló; no se deja la configuración en claro creyendo que está cifrada."
    fi
  else
    echo "AVISO: configuration.tar.gz lleva secretos SIN CIFRAR."
    echo "  Es aceptable dentro del servidor (root, 0600). NO lo copies fuera así."
    echo "  Para cifrarlo, define APP_BACKUP_ENCRYPT_CMD (age, gpg, KMS...)."
  fi
  RELEASE_ID_VALUE="${DATABASE_ARTIFACT_ID:-}" \
  PREVIOUS_RELEASE_VALUE="$(basename "$(readlink -f "$(app_layout_database_applied)" 2>/dev/null || true)")" \
  BACKEND_VALUE="$(basename "$(app_layout_current backend)")" \
  OPERATOR_VALUE="$OPERATOR" \
  CREATED_AT_VALUE="$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
    python3 - "$BACKUP_DIR/metadata.json" <<'PY'
import json
import os
import sys

payload = {
    "createdAt": os.environ["CREATED_AT_VALUE"],
    "operator": os.environ["OPERATOR_VALUE"],
    "targetDatabaseArtifact": os.environ["RELEASE_ID_VALUE"] or None,
    "databaseAppliedAtBackup": os.environ["PREVIOUS_RELEASE_VALUE"] or None,
    "backendAtBackup": os.environ["BACKEND_VALUE"] or None,
}
with open(sys.argv[1], "w", encoding="utf-8") as stream:
    json.dump(payload, stream, ensure_ascii=False, indent=2)
    stream.write("\n")
PY
  chmod 0600 "$BACKUP_DIR/metadata.json"
  # Nombres relativos, no rutas absolutas: el respaldo entero se puede llevar
  # a otro disco o a otra máquina y comprobarse desde su propio directorio.
  ( cd "$BACKUP_DIR" \
    && sha256sum postgresql.dump metadata.json \
         "$(
           # La configuración puede estar cifrada o no. Se firma la que exista.
           [[ -f configuration.tar.gz.enc ]] \
             && printf 'configuration.tar.gz.enc' \
             || printf 'configuration.tar.gz'
         )" > SHA256SUMS )
  chmod 0600 "$BACKUP_DIR/SHA256SUMS"
  pg_restore --list "$BACKUP_DIR/postgresql.dump" >/dev/null \
    || fail "El backup PostgreSQL no se puede leer."
  if [[ -f "$BACKUP_DIR/configuration.tar.gz" ]]; then
    tar -tzf "$BACKUP_DIR/configuration.tar.gz" >/dev/null \
      || fail "El backup de configuración no se puede leer."
  fi
}

# ---------------------------------------------------------------------------
# Migraciones pendientes, privilegios y esquema final.
#
# migrate.sh aplica solo lo pendiente, reaplica los privilegios del rol
# runtime (lib/runtime-privileges.sql) aunque no haya migraciones y verifica lo
# aplicado. Después se exige que el esquema quede exactamente en la versión que
# trae el release y que el rol de respaldo pueda leerlo entero.
# ---------------------------------------------------------------------------
database_migrate() {
  local database_dir="$1" migration_mode_args=() migration_check_status latest_schema_version actual_schema_version
  if [[ "$MAINTENANCE_WINDOW" == "true" ]]; then
    systemctl stop "$APP_API_UNIT"
    systemctl is-active --quiet "$APP_API_UNIT" \
      && fail "El API no se detuvo para la ventana de mantenimiento."
    API_STOPPED_FOR_MAINTENANCE=true
    migration_mode_args+=(--maintenance-window)
  fi
  SCHEMA_VERSION_BEFORE="$(platform_postgresql_schema_version)"
  if "$SCRIPT_DIR/migrate.sh" "${migration_mode_args[@]}" \
       --check-pending "$database_dir"; then
    "$SCRIPT_DIR/migrate.sh" "${migration_mode_args[@]}" "$database_dir"
  else
    migration_check_status=$?
    [[ "$migration_check_status" -eq 3 ]] \
      || fail "No se pudo determinar si existen migraciones pendientes."
    echo "Sin migraciones nuevas; reconciliando privilegios y verificando runtime."
    "$SCRIPT_DIR/migrate.sh" "${migration_mode_args[@]}" "$database_dir"
  fi

  latest_schema_version="$(app_release_schema_version "$database_dir")"
  [[ "$latest_schema_version" =~ ^[0-9]+$ ]] \
    || fail "No se pudo determinar la versión de esquema del release."
  actual_schema_version="$(psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 -Atqc \
    'SELECT coalesce(max(version),0) FROM schema_migrations')"
  [[ "$actual_schema_version" == "$latest_schema_version" ]] \
    || fail "Esquema PostgreSQL $actual_schema_version; release requiere $latest_schema_version."

  # Las migraciones pueden crear tablas o secuencias nuevas. Los privilegios
  # por defecto del migrador deben hacerlas legibles inmediatamente para el rol
  # de respaldo; comprobarlo aquí evita activar un release cuya base ya no
  # puede respaldarse. Este control usa backup.env y nunca el rol
  # runtime/migrador.
  STAGE="verificacion_acceso_respaldo"
  APP_BACKUP_ENV_FILE="$APP_BACKUP_ENV_FILE" \
    "$SCRIPT_DIR/verify-backup-access.sh" \
    || fail "El rol de respaldo no puede leer íntegramente el esquema migrado. El release no fue activado."

  database_record_expected_schema "$latest_schema_version"
  database_mark_applied "$database_dir" "$latest_schema_version"
}

# EXPECTED_SCHEMA_VERSION del entorno sigue a la base: escritura atómica que
# conserva dueño y permisos del archivo.
database_record_expected_schema() {
  APP_ENV_PATH="$APP_ENV" APP_SLUG_VALUE="$APP_SLUG" \
  EXPECTED_VERSION_VALUE="$1" python3 - <<'PY'
import os
import re
import tempfile

path = os.environ['APP_ENV_PATH']
expected = os.environ['EXPECTED_VERSION_VALUE']
stat = os.stat(path)
with open(path, encoding='utf-8') as stream:
    content = stream.read()
replacement = f'EXPECTED_SCHEMA_VERSION={expected}'
if re.search(r'^EXPECTED_SCHEMA_VERSION=.*$', content, flags=re.MULTILINE):
    content = re.sub(r'^EXPECTED_SCHEMA_VERSION=.*$', replacement, content, flags=re.MULTILINE)
else:
    content = content.rstrip('\n') + '\n' + replacement + '\n'
directory = os.path.dirname(path)
fd, temporary = tempfile.mkstemp(prefix=f'.{os.environ["APP_SLUG_VALUE"]}.env.', dir=directory, text=True)
try:
    with os.fdopen(fd, 'w', encoding='utf-8') as stream:
        stream.write(content)
        stream.flush()
        os.fsync(stream.fileno())
    os.chmod(temporary, stat.st_mode & 0o777)
    os.chown(temporary, stat.st_uid, stat.st_gid)
    os.replace(temporary, path)
finally:
    if os.path.exists(temporary):
        os.unlink(temporary)
PY
}
