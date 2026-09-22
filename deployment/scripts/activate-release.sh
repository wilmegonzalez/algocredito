#!/usr/bin/env bash
set -Eeuo pipefail

# La identidad de la instancia —nombre, rutas, usuario, base de datos— se
# resuelve en un solo sitio. Sin ella, cambiar el nombre de la aplicación
# obligaba a editar este archivo y una docena más.
# shellcheck source=lib/identity.sh
source "$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)/lib/identity.sh"

RELEASE_DIR="${1:-}"
APP_ROOT="${APP_ROOT:-$APP_OPT_DIR}"
NEXT_LINK="$APP_ROOT/.current.next"
PREVIOUS_NEXT="$APP_ROOT/.previous.next"

cleanup() {
  local status=$?
  rm -f -- "$NEXT_LINK" "$PREVIOUS_NEXT"
  exit "$status"
}
trap cleanup EXIT INT TERM

[[ $EUID -eq 0 ]] || {
  echo "activate-release.sh debe ejecutarse como root." >&2
  exit 77
}
[[ -n "$RELEASE_DIR" && -f "$RELEASE_DIR/.ready" ]] || {
  echo "Release incompleto o inexistente." >&2
  exit 66
}

# ---------------------------------------------------------------------------
# La marca `.ready` dice que la compilación terminó. No dice que arranque.
#
# Un release puede llevar su `.ready` y aun así no servir: si `node_modules`
# quedó incompleto, el API muere al arrancar con «Cannot find module» y systemd
# lo reintenta en bucle —se contaron 806 reintentos— con el symlink ya movido y
# la versión anterior fuera de servicio.
#
# Aquí se comprueba lo mínimo que hace falta para que el proceso pueda
# arrancar, **antes** de mover el symlink. Es el último punto en el que no
# hacerlo todavía no cuesta nada.
#
# No sustituye al healthcheck posterior: eso comprueba que la aplicación
# responde. Esto comprueba que puede llegar a intentarlo.
# ---------------------------------------------------------------------------
[[ -f "$RELEASE_DIR/backend/dist/server.js" ]] || {
  echo "El release no tiene backend/dist/server.js: no hay nada que arrancar." >&2
  exit 66
}
[[ -d "$RELEASE_DIR/backend/node_modules" ]] || {
  echo "El release no tiene backend/node_modules: el API no arrancaría." >&2
  echo "  Reconstrúyelo. Activarlo dejaría el servicio caído en bucle." >&2
  exit 66
}

# Cada dependencia declarada, presente. Que el directorio exista no basta: se
# crea en cuanto npm empieza, y un árbol a medias tiene el mismo aspecto.
faltantes="$(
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
  ' "$RELEASE_DIR/backend" 2>/dev/null || true
)"
if [[ -n "$faltantes" ]]; then
  echo "El release está incompleto y no se activa." >&2
  echo "  Dependencias que faltan: $faltantes" >&2
  echo "  El API arrancaría y moriría en bucle. La versión actual sigue activa." >&2
  exit 66
fi

current_target="$(readlink -f "$APP_ROOT/current" 2>/dev/null || true)"
release_target="$(readlink -f "$RELEASE_DIR")"
if [[ "$current_target" == "$release_target" ]]; then
  echo "Release ya activo: $(basename "$RELEASE_DIR")"
  exit 0
fi

if [[ -n "$current_target" && -d "$current_target" ]]; then
  ln -s "$current_target" "$PREVIOUS_NEXT"
  mv -Tf "$PREVIOUS_NEXT" "$APP_ROOT/previous"
fi

ln -s "$release_target" "$NEXT_LINK"
mv -Tf "$NEXT_LINK" "$APP_ROOT/current"
echo "Release activo: $(basename "$RELEASE_DIR")"
