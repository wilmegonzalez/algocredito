#!/usr/bin/env bash
set -Eeuo pipefail

# shellcheck source=lib/identity.sh
source "$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)/lib/identity.sh"

SOURCE_ROOT="${1:-}"
RELEASE_DIR="${2:-}"
WORK_DIR=""
PREVIOUS_RELEASE="${PREVIOUS_RELEASE:-}"
REUSE_FRONTEND="${REUSE_FRONTEND:-false}"
REUSE_DATABASE="${REUSE_DATABASE:-false}"

cleanup() {
  local status=$?
  if [[ -n "$WORK_DIR" && -d "$WORK_DIR" ]]; then
    rm -rf -- "$WORK_DIR"
  fi
  exit "$status"
}
trap cleanup EXIT INT TERM

[[ -n "$SOURCE_ROOT" && -n "$RELEASE_DIR" ]] || {
  echo "Uso: build-release.sh RUTA_FUENTE RUTA_RELEASE" >&2
  exit 64
}
# ---------------------------------------------------------------------------
# Quién puede compilar, y sobre todo quién no.
#
# `npm ci` ejecuta los scripts de ciclo de vida de cada dependencia. Como root
# eso sería arbitrario; como el usuario de la aplicación era casi tan malo, que
# es lo que había: ese usuario lee el entorno con la credencial de PostgreSQL,
# el secreto JWT y los documentos privados de todos los clientes.
#
# Se comprueba aquí y no solo en quien invoca, porque este script también lo
# lanza el playbook y un descuido en cualquiera de los dos sitios pasaría
# inadvertido hasta que hiciera falta.
# ---------------------------------------------------------------------------
QUIEN_COMPILA="$(id -un)"
[[ "$QUIEN_COMPILA" == "$APP_BUILD_USER" ]] || {
  echo "build-release.sh debe ejecutarse como usuario $APP_BUILD_USER." >&2
  if [[ "$QUIEN_COMPILA" == "$APP_USER" ]]; then
    echo "  Se invocó como $APP_USER, que puede leer el entorno de la" >&2
    echo "  aplicación y los documentos privados. Compilar no necesita nada" >&2
    echo "  de eso: usa la identidad de compilación." >&2
  fi
  exit 77
}
# Y que esa identidad esté de verdad fuera del grupo de la aplicación: crearla
# no basta si alguien la añadió al grupo después.
GRUPOS_DE_QUIEN_COMPILA="$(id -nG "$QUIEN_COMPILA" 2>/dev/null || true)"
if grep -qx "$APP_GROUP" <<< "$(tr ' ' '\n' <<< "$GRUPOS_DE_QUIEN_COMPILA")"; then
  echo "$APP_BUILD_USER pertenece al grupo $APP_GROUP." >&2
  echo "  Eso anula la separación: podría leer el entorno de la aplicación." >&2
  exit 77
fi
[[ -f "$SOURCE_ROOT/outputs/algocredito-backend/package-lock.json" ]] || {
  echo "No se encontró el backend en la fuente." >&2
  exit 66
}
[[ "$REUSE_FRONTEND" == "true" || -f "$SOURCE_ROOT/outputs/algocredito-frontend/package-lock.json" ]] || {
  echo "No se encontró el frontend en la fuente." >&2
  exit 66
}
[[ "$REUSE_DATABASE" == "true" \
  || -f "$SOURCE_ROOT/outputs/algocredito-database/algocredito_baseline.json" ]] || {
  echo "No se encontró el baseline PostgreSQL." >&2
  exit 66
}
if [[ "$REUSE_DATABASE" != "true" ]]; then
  BASELINE_ARTIFACT="$(python3 - \
    "$SOURCE_ROOT/outputs/algocredito-database/algocredito_baseline.json" <<'PY'
import json
import sys
with open(sys.argv[1], encoding='utf-8') as stream:
    print(json.load(stream)['artifact'])
PY
)"
  [[ "$BASELINE_ARTIFACT" =~ ^algocredito_baseline_v[0-9]{3,}\.backup$ \
     && -f "$SOURCE_ROOT/outputs/algocredito-database/$BASELINE_ARTIFACT" ]] || {
    echo "El manifiesto PostgreSQL apunta a un baseline ausente o inválido." >&2
    exit 66
  }
fi
if [[ "$REUSE_FRONTEND" == "true" || "$REUSE_DATABASE" == "true" ]]; then
  [[ -n "$PREVIOUS_RELEASE" && -f "$PREVIOUS_RELEASE/.ready" ]] || {
    echo "Release anterior inválido para reutilización." >&2
    exit 66
  }
fi

if [[ -f "$RELEASE_DIR/.ready" ]]; then
  echo "Release ya construido: $(basename "$RELEASE_DIR")"
  exit 0
fi

# El área de compilación es la del usuario de build, no la del usuario de la
# aplicación: lo que se compila y lo que se ejecuta no comparten directorio.
WORK_DIR="$(mktemp -d "$APP_BUILD_DIR/tmp/build.XXXXXX")"

# El área de compilación reproduce la estructura del repositorio, no una
# carpeta plana.
#
# Varias pruebas del backend comprueban que el código y el esquema digan lo
# mismo, y para eso leen archivos vecinos: `../../algocredito-database/`,
# el código Angular y `../../../deployment/scripts/migrate.sh`. Con
# el backend copiado en `build.XXXX/backend`, esas rutas apuntaban a un sitio
# que no existía y `npm test` fallaba con ENOENT en veintisiete pruebas: el
# despliegue se detenía sin que nada estuviera mal.
BACKEND_DIR="$WORK_DIR/outputs/algocredito-backend"
FRONTEND_DIR="$WORK_DIR/outputs/algocredito-frontend"
mkdir -p "$BACKEND_DIR"

# `*local-accounts*` no viaja: es el archivo de cuentas de la máquina de
# quien desarrolla. El paquete final no lo incluye —solo lleva dist,
# package.json y package-lock.json— pero el área de compilación sí recibía el
# backend entero, y unas credenciales locales no tienen por qué llegar nunca
# al servidor de producción, ni siquiera de paso.
rsync -a --delete \
  --exclude node_modules --exclude dist --exclude .env --exclude var \
  --exclude '*local-accounts*' \
  "$SOURCE_ROOT/outputs/algocredito-backend/" "$BACKEND_DIR/"

# Solo lectura para las pruebas: nada de esto se compila ni se publica.
if [[ -d "$SOURCE_ROOT/outputs/algocredito-database" ]]; then
  mkdir -p "$WORK_DIR/outputs/algocredito-database"
  rsync -a --delete \
    "$SOURCE_ROOT/outputs/algocredito-database/" \
    "$WORK_DIR/outputs/algocredito-database/"
fi
if [[ -d "$SOURCE_ROOT/deployment" ]]; then
  mkdir -p "$WORK_DIR/deployment"
  rsync -a --delete "$SOURCE_ROOT/deployment/" "$WORK_DIR/deployment/"
fi

if [[ "$REUSE_FRONTEND" != "true" ]]; then
  mkdir -p "$FRONTEND_DIR"
  rsync -a --delete \
    --exclude node_modules --exclude dist --exclude .angular --exclude .env \
    "$SOURCE_ROOT/outputs/algocredito-frontend/" "$FRONTEND_DIR/"
elif [[ -d "$SOURCE_ROOT/outputs/algocredito-frontend/src" ]]; then
  # Aunque no se recompile, una prueba del backend lee el código Angular para
  # comprobar que la interfaz y la API no se contradigan. Se copia solo `src`.
  mkdir -p "$FRONTEND_DIR/src"
  rsync -a --delete \
    "$SOURCE_ROOT/outputs/algocredito-frontend/src/" "$FRONTEND_DIR/src/"
fi

(
  cd "$BACKEND_DIR"
  npm ci --no-audit --no-fund
  # Las pruebas cargan la configuración al importar el código, y el área de
  # compilación no lleva `.env` a propósito: los secretos de producción no
  # tienen por qué pasar por aquí. Se les da una configuración de relleno,
  # válida para el esquema y sin valor fuera de este proceso.
  #
  # No abre ninguna conexión: las pruebas que necesitan PostgreSQL de verdad
  # solo corren con RUN_POSTGRES_TESTS=1, que aquí no se activa.
  DATABASE_URL='postgresql://build:build@127.0.0.1:1/build' \
  JWT_SECRET='solo-para-compilar-no-es-un-secreto-real-0001' \
  npm test
  npm run build
)

if [[ "$REUSE_FRONTEND" != "true" ]]; then
(
  cd "$FRONTEND_DIR"
  if [[ -z "${CHROME_BIN:-}" ]]; then
    for browser in chromium chromium-browser google-chrome; do
      if command -v "$browser" >/dev/null; then
        CHROME_BIN="$(command -v "$browser")"
        export CHROME_BIN
        break
      fi
    done
  fi
  [[ -x "${CHROME_BIN:-}" ]] || {
    echo "Chromium/Chrome es obligatorio para las pruebas Angular." >&2
    exit 69
  }
  NODE_OPTIONS="${NODE_OPTIONS:---max-old-space-size=2048}" \
    npm ci --no-audit --no-fund
  NODE_OPTIONS="${NODE_OPTIONS:---max-old-space-size=2048}" \
    npm test -- \
      --watch=false \
      --browsers=ChromeHeadless \
      --no-progress
  NODE_OPTIONS="${NODE_OPTIONS:---max-old-space-size=2048}" \
    npm run build

  INDEX_FILE="$FRONTEND_DIR/dist/algocredito-frontend/index.html"
  [[ -f "$INDEX_FILE" ]] || {
    echo "El build Angular no produjo index.html." >&2
    exit 70
  }
  grep -Eq '<link[^>]+rel="stylesheet"[^>]+href="styles-[^"]+\.css"' "$INDEX_FILE" || {
    echo "El build Angular no enlaza la hoja global de estilos." >&2
    exit 70
  }
  if grep -Eq 'media="print"|onload=' "$INDEX_FILE"; then
    echo "El build Angular contiene carga diferida de CSS incompatible con la CSP." >&2
    exit 70
  fi
)
fi

mkdir -p "$RELEASE_DIR/backend" "$RELEASE_DIR/frontend" "$RELEASE_DIR/database"
install -m 0644 "$BACKEND_DIR/package.json" "$RELEASE_DIR/backend/package.json"
install -m 0644 "$BACKEND_DIR/package-lock.json" "$RELEASE_DIR/backend/package-lock.json"
rsync -a "$BACKEND_DIR/dist/" "$RELEASE_DIR/backend/dist/"
chmod 0644 \
  "$RELEASE_DIR/backend/package.json" \
  "$RELEASE_DIR/backend/package-lock.json"
[[ -r "$RELEASE_DIR/backend/package.json" \
  && -r "$RELEASE_DIR/backend/package-lock.json" ]] || {
  echo "$APP_BUILD_USER no puede leer package.json o package-lock.json." >&2
  exit 77
}
(
  cd "$RELEASE_DIR/backend"
  npm ci --omit=dev --ignore-scripts --no-audit --no-fund
)

# ---------------------------------------------------------------------------
# Un release sin dependencias no es un release.
#
# `npm ci` puede terminar con código 0 y dejar el árbol incompleto: un registro
# que responde a medias, un `.npmrc` heredado que apunta a otro sitio, un disco
# que se llena entre la descarga y la escritura. Nada de eso da error aquí, y
# el fallo aparece mucho después —al arrancar— con
# «Cannot find module .../node_modules/dotenv/config» y el release ya activado.
#
# Comprobar que el directorio existe no basta: existe en cuanto npm empieza. Se
# comprueba que **cada dependencia declarada en package.json** esté realmente
# instalada. Es la única forma de que «compiló bien» signifique «arranca».
# ---------------------------------------------------------------------------
FALTANTES="$(
  node -e '
    const fs = require("node:fs");
    const path = require("node:path");
    const raiz = process.argv[1];
    const paquete = JSON.parse(
      fs.readFileSync(path.join(raiz, "package.json"), "utf8")
    );
    const declaradas = Object.keys(paquete.dependencies || {});
    const faltan = declaradas.filter(
      (nombre) => !fs.existsSync(path.join(raiz, "node_modules", nombre))
    );
    process.stdout.write(faltan.join(" "));
  ' "$RELEASE_DIR/backend"
)"

if [[ -n "$FALTANTES" ]]; then
  echo "El release quedó sin dependencias de producción instaladas." >&2
  echo "  Faltan: $FALTANTES" >&2
  echo "" >&2
  echo "  npm ci terminó sin error y aun así el árbol está incompleto." >&2
  echo "  Comprueba en el servidor:" >&2
  echo "    - acceso al registro npm desde el usuario $APP_BUILD_USER" >&2
  echo "    - espacio libre en $(dirname "$RELEASE_DIR")" >&2
  echo "    - que no haya un .npmrc apuntando a otro registro" >&2
  echo "" >&2
  echo "  No se marca el release como listo: activarlo dejaría el API caído." >&2
  exit 73
fi

INSTALADAS="$(ls -1 "$RELEASE_DIR/backend/node_modules" 2>/dev/null | grep -vc '^\.' || true)"
echo "Dependencias de producción: $INSTALADAS paquetes, todas las declaradas presentes."

if [[ "$REUSE_FRONTEND" == "true" ]]; then
  rsync -rlpt --delete \
    "$PREVIOUS_RELEASE/frontend/" "$RELEASE_DIR/frontend/"
else
  rsync -a "$FRONTEND_DIR/dist/algocredito-frontend/" "$RELEASE_DIR/frontend/"
fi

if [[ "$REUSE_DATABASE" == "true" ]]; then
  rsync -rlpt --delete \
    "$PREVIOUS_RELEASE/database/" "$RELEASE_DIR/database/"
else
  find "$SOURCE_ROOT/outputs/algocredito-database" -maxdepth 1 -type f \
    \( -name '*.sql' -o -name 'README.md' -o -name 'algocredito_baseline*' \) \
    -exec cp -p {} "$RELEASE_DIR/database/" \;
fi

# ---------------------------------------------------------------------------
# Catálogo de permisos, extraído en la compilación.
#
# `deploy.sh` comparaba `backend/src/core/security/permissions.ts` del release
# nuevo con el del anterior para avisar de permisos nuevos. El problema es que
# la release **no lleva `src/`**: solo package.json, package-lock.json y dist/.
# Las dos lecturas fallaban siempre, la comparación se saltaba entera y el
# aviso no se imprimió nunca. Código muerto que parecía una función.
#
# Aquí sí está el código fuente, así que el catálogo se extrae ahora y viaja
# con la release como dato.
# ---------------------------------------------------------------------------
PERMISOS_FUENTE="$BACKEND_DIR/src/core/security/permissions.ts"
EXTRACTOR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)/lib/extract-permissions.js"
if [[ -r "$PERMISOS_FUENTE" && -r "$EXTRACTOR" ]]; then
  node "$EXTRACTOR" "$PERMISOS_FUENTE" "$RELEASE_DIR/.permissions.json" \
    || { echo "No se pudo extraer el catálogo de permisos." >&2; exit 71; }
  chmod 0644 "$RELEASE_DIR/.permissions.json"
  echo "Catálogo de permisos: $(
    node -p "require(process.argv[1]).count" "$RELEASE_DIR/.permissions.json"
  ) permisos."
else
  echo "AVISO: no se encontró $PERMISOS_FUENTE; la release irá sin catálogo." >&2
fi

touch "$RELEASE_DIR/.ready"
echo "Release construido: $(basename "$RELEASE_DIR")"
