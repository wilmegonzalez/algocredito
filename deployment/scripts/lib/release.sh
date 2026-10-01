# shellcheck shell=bash
# Utilidades de release compartidas por deploy.sh y sus componentes.
#
# Un release es un directorio inmutable en releases/ con tres partes:
# backend/, frontend/ y database/. `current` apunta a uno completo. Un
# despliegue de un solo componente construye un release nuevo con esa parte
# recién compilada y las otras dos copiadas del release activo, y lo activa con
# el mismo symlink atómico: rollback.sh, status.sh y verify.sh no distinguen
# entre un release completo y uno compuesto, porque no hay diferencia.

# Lo que NO viaja al servidor desde el árbol de fuentes.
#
# Antes se excluían node_modules, dist, .env y var. Todo lo demás subía: los
# `.DS_Store` que deja macOS en cada carpeta, `coverage/` de la última
# ejecución de pruebas, `.git` con el historial entero, y —lo que de verdad
# importa— `archive/` con treinta volcados históricos de la base, 9 MB de
# datos que no pintan nada en un servidor de producción.
#
# Las claves y certificados están aquí por si acaso, no porque se hayan visto:
# el día que alguien deje un `.pem` en el árbol de fuentes, que no acabe
# copiado a un directorio de compilación.
APP_SOURCE_RSYNC_EXCLUDES=(
  --exclude node_modules --exclude dist --exclude .env --exclude var
  --exclude .git --exclude .DS_Store --exclude coverage --exclude .angular
  --exclude '*.backup' --exclude 'archive/' --exclude '*.dump'
  --exclude '*.pem' --exclude '*.key' --exclude '.env.*'
)

# Huella completa del código de un componente (sin dependencias ni artefactos).
#
# Rutas relativas al componente: con la ruta absoluta, los filtros `*/var/*` y
# compañía se aplicaban también a donde vive el árbol de fuentes, y un proyecto
# bajo /var/... daba siempre la misma huella —vacía— cambiara lo que cambiara.
app_release_component_hash() {
  local component_path="$1"
  # Corre en subshell para no intentar regresar al directorio llamador. En una
  # instalación limpia ese cwd puede ser el checkout privado del operador,
  # inaccesible para el usuario aislado de compilación.
  (
    cd -- "$component_path" || exit 1
    find . \
      -type f \
      ! -path '*/node_modules/*' \
      ! -path '*/dist/*' \
      ! -path '*/.angular/*' \
      ! -path '*/var/*' \
      ! -name '.env' \
      ! -name '*.backup' \
      -print0 |
      LC_ALL=C sort -z |
      xargs -0 sha256sum |
      sha256sum |
      awk '{print $1}'
  )
}

# Un campo de .release.json, o `-` si no existe. Releases anteriores a un
# campo lo leen como ausente, no como error.
app_release_json_field() {
  python3 - "$1/.release.json" "$2" <<'PY'
import json
import sys

try:
    with open(sys.argv[1], encoding="utf-8") as stream:
        value = json.load(stream).get(sys.argv[2])
except (FileNotFoundError, json.JSONDecodeError, OSError):
    value = None
print("-" if value in (None, "") else value)
PY
}

# Commit del que salió un paquete fuente (build-source-package.sh), para un
# árbol que no es repositorio Git. Lo escribió Git al empaquetar; aquí solo se
# lee. Vacío si no hay paquete o el valor no es un commit completo.
app_source_package_commit() {
  python3 - "$1/deployment/SOURCE_PACKAGE.json" <<'PY' 2>/dev/null || true
import json
import re
import sys

try:
    with open(sys.argv[1], encoding="utf-8") as stream:
        value = json.load(stream).get("gitCommit") or ""
except (FileNotFoundError, json.JSONDecodeError, OSError, AttributeError):
    value = ""
print(value if isinstance(value, str) and re.fullmatch(r"[0-9a-f]{40}", value) else "")
PY
}

# Migración más alta que trae un directorio database/. Sin `find -printf`.
app_release_schema_version() {
  local file name latest=0 version
  shopt -s nullglob
  for file in "$1"/algocredito_upgrade_*.sql; do
    name="${file##*/}"
    [[ "$name" =~ ^algocredito_upgrade_([0-9]+) ]] || continue
    version=$((10#${BASH_REMATCH[1]}))
    ((version > latest)) && latest=$version
  done
  shopt -u nullglob
  ((latest > 0)) && printf '%s\n' "$latest"
}

# ---------------------------------------------------------------------------
# Endurecimiento de permisos, sin tocar node_modules.
#
# Antes esto era `find "$RELEASE_DIR/backend" -type f -exec chmod 0640`, y
# dentro de backend vive el node_modules que acaba de instalar `npm ci`.
# Ese chmod le quitaba el bit de ejecución a todos los binarios y scripts que
# npm había dejado ejecutables a propósito. Una dependencia que se invoque
# como programa deja de funcionar, y el fallo aparece en ejecución, no aquí.
#
# npm ya crea sus archivos con modos correctos. Lo que hay que endurecer es lo
# que pone la aplicación, que es esto y nada más. El aislamiento de node_modules
# lo da el directorio que lo contiene: 0750 de root:<grupo-app>, así que nadie
# de fuera entra aunque los archivos de dentro sean 0644.
# ---------------------------------------------------------------------------
endurecer_release() {
  local raiz="$1"
  app_release_harden_backend "$raiz/backend"
  chmod 0750 "$raiz/database"
  find "$raiz/database" -type d -exec chmod 0750 {} +
  find "$raiz/database" -type f -exec chmod 0640 {} +
}

# El mismo endurecimiento para un backend suelto (backend/releases/<id>).
app_release_harden_backend() {
  local backend="$1"
  chmod 0750 "$backend"

  # Directorios y archivos controlados por la aplicación: dist/ y la metadata
  # del release. `-prune` sobre node_modules es lo que impide entrar.
  find "$backend" -name node_modules -prune -o -type d -exec chmod 0750 {} +
  find "$backend" -name node_modules -prune -o -type f -exec chmod 0640 {} +

  # ------------------------------------------------------------------------
  # node_modules: legible para el grupo, sin tocar los bits de ejecución.
  #
  # Aquí hubo dos errores encadenados, y el segundo lo causó arreglar el
  # primero.
  #
  # Antes esto era un `chmod 0750` recursivo sobre todo el backend. Eso le
  # quitaba el bit de ejecución a los binarios que npm deja ejecutables a
  # propósito, así que lo excluí. Lo que no vi es que ese mismo chmod era lo
  # único que hacía `node_modules` legible para el grupo: npm crea los
  # directorios de cada paquete en 0700, y el usuario de la aplicación no está
  # en el grupo de quien compila. El API arrancaba y moría con
  # «Cannot find module .../dotenv/config» —que es lo que Node dice cuando no
  # puede leer, no solo cuando no existe— y systemd lo reintentaba en bucle.
  #
  # `g+rX` con X mayúscula es exactamente lo que hace falta: añade lectura al
  # grupo, y ejecución **solo donde ya la había o es un directorio**. Ni quita
  # los bits que npm puso, ni se los da a un archivo que no debe tenerlos.
  # `o-rwx` deja fuera a todos los demás.
  # ------------------------------------------------------------------------
  if [[ -d "$backend/node_modules" ]]; then
    chmod 0750 "$backend/node_modules"
    chmod -R g+rX,o-rwx "$backend/node_modules"
  fi
}

# ---------------------------------------------------------------------------
# Dependencias de producción de un backend, desde su package-lock.
#
# Un release sin dependencias no es un release. `npm ci` puede terminar con
# código 0 y dejar el árbol incompleto: un registro que responde a medias, un
# `.npmrc` heredado que apunta a otro sitio, un disco que se llena entre la
# descarga y la escritura. El fallo aparecería mucho después —al arrancar—
# con «Cannot find module .../node_modules/dotenv/config» y el release ya
# activado. Se comprueba que cada dependencia declarada esté instalada.
# ---------------------------------------------------------------------------
app_release_install_backend_dependencies() {
  local backend="$1" faltantes instaladas
  (
    cd "$backend"
    npm ci --omit=dev --ignore-scripts --no-audit --no-fund
  )
  faltantes="$(app_release_missing_backend_dependencies "$backend")"
  if [[ -n "$faltantes" ]]; then
    echo "El release quedó sin dependencias de producción instaladas." >&2
    echo "  Faltan: $faltantes" >&2
    echo "  npm ci terminó sin error y aun así el árbol está incompleto. Comprueba el" >&2
    echo "  acceso al registro npm, el espacio libre y que no haya un .npmrc ajeno." >&2
    echo "  No se marca el release como listo: activarlo dejaría el API caído." >&2
    return 73
  fi
  instaladas="$(ls -1 "$backend/node_modules" 2>/dev/null | grep -vc '^\.' || true)"
  echo "Dependencias de producción: $instaladas paquetes, todas las declaradas presentes."
}

app_release_missing_backend_dependencies() {
  node -e '
    const fs = require("node:fs");
    const path = require("node:path");
    const raiz = process.argv[1];
    let paquete;
    try {
      paquete = JSON.parse(fs.readFileSync(path.join(raiz, "package.json"), "utf8"));
    } catch {
      process.stdout.write("__sin_package_json__");
      process.exit(0);
    }
    const faltan = Object.keys(paquete.dependencies || {}).filter(
      (nombre) => !fs.existsSync(path.join(raiz, "node_modules", nombre))
    );
    process.stdout.write(faltan.join(" "));
  ' "$1" 2>/dev/null || printf '__no_verificable__'
}

# ---------------------------------------------------------------------------
# Huella de la plataforma: lo que aplica install.sh (Ansible, plantillas de
# Nginx y systemd, entornos). install.sh la registra al terminar en
# /opt/<slug>/shared/platform.json; `deploy.sh --plan` la compara con la del
# árbol que se va a desplegar para decir si hay cambios de plataforma
# pendientes. Nunca aplica nada: la plataforma solo la cambia install.sh.
# ---------------------------------------------------------------------------
app_platform_hash() {
  local deployment_dir="$1" part
  for part in ansible nginx systemd env; do
    [[ -d "$deployment_dir/$part" ]] || continue
    printf '%s %s\n' "$part" "$(app_release_component_hash "$deployment_dir/$part")"
  done | sha256sum | awk '{ print $1 }'
}

app_platform_record() {
  local deployment_dir="$1" output="$2"
  PLATFORM_HASH_VALUE="$(app_platform_hash "$deployment_dir")" python3 - "$output" <<'PY'
import json, os, sys
from datetime import datetime, timezone
with open(sys.argv[1] + ".next", "w", encoding="utf-8") as stream:
    json.dump({"platformHash": os.environ["PLATFORM_HASH_VALUE"],
               "appliedAt": datetime.now(timezone.utc).isoformat(),
               "appliedBy": "install.sh"}, stream)
    stream.write("\n")
os.replace(sys.argv[1] + ".next", sys.argv[1])
PY
}
