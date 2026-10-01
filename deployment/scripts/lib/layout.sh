# shellcheck shell=bash
# Layout de la aplicación en /opt/<slug>: un release es una carpeta completa.
#
#   /opt/<slug>/
#     releases/<id>/            un release: lo que trae el paquete, sin compilar nada
#       backend/                dist, package*.json, node_modules (de producción)
#       frontend/               estáticos de Angular que sirve Nginx
#       database/               migraciones, verificaciones y baseline
#       .release.json           versión, esquema y origen (la lee el backend)
#       .ready                  el release está completo
#     current  -> releases/<id> lo que está en servicio
#     previous -> releases/<id> a donde vuelve rollback.sh
#     history.jsonl             una línea por activación
#
# systemd arranca en current/backend y Nginx sirve current/frontend. Cambiar de
# versión es mover `current`, de forma atómica, y reiniciar el API. Nada más.
#
# Instalaciones anteriores (layout por componente: backend/current,
# frontend/current, database/applied) se adoptan una sola vez con
# app_layout_adopt_components: se compone el release activo como carpeta
# completa y los enlaces antiguos pasan a seguir a `current`, así que la
# unidad systemd y Nginx instalados siguen funcionando hasta que install.sh
# vuelva a renderizarlos con las rutas nuevas.
#
# Requiere lib/identity.sh. APP_ROOT permite un prefijo en pruebas.

APP_LAYOUT_ROOT="${APP_ROOT:-$APP_OPT_DIR}"
APP_KEEP_RELEASES="${APP_KEEP_RELEASES:-3}"

app_layout_releases_dir() { printf '%s/releases' "$APP_LAYOUT_ROOT"; }
app_layout_current_release_link() { printf '%s/current' "$APP_LAYOUT_ROOT"; }
app_layout_previous_release_link() { printf '%s/previous' "$APP_LAYOUT_ROOT"; }

# Ruta real de un enlace de release si apunta dentro de releases/, o vacío.
app_layout_resolve_release() {
  local link="$1" target
  [[ -L "$link" ]] || return 0
  target="$(readlink -f "$link" 2>/dev/null || true)"
  case "$target" in
    "$(app_layout_releases_dir)"/*) printf '%s' "$target" ;;
  esac
}

app_layout_current_release() { app_layout_resolve_release "$(app_layout_current_release_link)"; }
app_layout_previous_release() { app_layout_resolve_release "$(app_layout_previous_release_link)"; }

# Estado del servidor:
#   unified    current -> releases/<id> (el layout de este archivo)
#   component  layout por componente de versiones anteriores, pendiente de adoptar
#   empty      sin aplicación instalada
app_layout_state() {
  if [[ -n "$(app_layout_current_release)" ]]; then
    printf 'unified'
  elif [[ -L "$APP_LAYOUT_ROOT/backend/current" && -L "$APP_LAYOUT_ROOT/frontend/current" ]]; then
    printf 'component'
  else
    printf 'empty'
  fi
}

# --- API por componente, la que leen status, verify, preflight y el gate -----
# `current`/`previous` de un componente son su carpeta dentro del release.
app_layout_current() {
  local release
  release="$(app_layout_current_release)"
  [[ -n "$release" ]] && printf '%s/%s' "$release" "$1"
  return 0
}
app_layout_previous() {
  local release
  release="$(app_layout_previous_release)"
  [[ -n "$release" ]] && printf '%s/%s' "$release" "$1"
  return 0
}
# Ruta estable, a través del enlace: la que usan systemd y Nginx.
app_layout_current_link() { printf '%s/current/%s' "$APP_LAYOUT_ROOT" "$1"; }

# La metadata es del release entero y vive en su raíz.
app_layout_metadata_path() {
  local release="$2"
  case "$release" in
    */backend|*/frontend|*/database) release="${release%/*}" ;;
  esac
  printf '%s/.release.json' "$release"
}

# Un release está completo cuando tiene sus tres partes, su metadata y `.ready`
# (lo último que se escribe al instalarlo).
app_layout_release_complete() {
  local release="$1"
  [[ -d "$release" && -f "$release/.ready" && -f "$release/.release.json" \
     && -f "$release/backend/dist/server.js" && -d "$release/backend/node_modules" \
     && -f "$release/frontend/index.html" \
     && -f "$release/database/algocredito_baseline.json" ]]
}

app_layout_release_ready() {
  local component="$1" path="$2"
  [[ -n "$path" ]] || return 1
  app_layout_release_complete "${path%/*}" && [[ -d "$path" ]]
}

# Lo activo, con el layout que haya: el release único o, antes de adoptarlo,
# el layout por componente de versiones anteriores.
app_layout_active_component() {
  case "$(app_layout_state)" in
    unified) app_layout_current "$1" ;;
    component)
      case "$1" in
        backend|frontend) readlink -f "$APP_LAYOUT_ROOT/$1/current" ;;
        database) readlink -f "$APP_LAYOUT_ROOT/database/applied" 2>/dev/null || true ;;
      esac ;;
  esac
  return 0
}
app_layout_active_backend() { app_layout_active_component backend; }
app_layout_active_frontend() { app_layout_active_component frontend; }
app_layout_active_database() { app_layout_active_component database; }
app_layout_active_backend_metadata() {
  case "$(app_layout_state)" in
    unified) printf '%s/.release.json' "$(app_layout_current_release)" ;;
    component) printf '%s/.release.json' "$(readlink -f "$APP_LAYOUT_ROOT/backend/current")" ;;
  esac
  return 0
}
app_layout_active_ready() {
  case "$(app_layout_state)" in
    unified) app_layout_release_complete "$(app_layout_current_release)" ;;
    component)
      [[ -f "$(app_layout_active_backend)/dist/server.js" && -d "$(app_layout_active_backend)/node_modules" \
         && -f "$(app_layout_active_frontend)/index.html" ]] ;;
    *) return 1 ;;
  esac
}

# Cambia un symlink de forma atómica: rename(2) sobre el enlace nuevo. Un
# lector ve el destino anterior o el nuevo, nunca un enlace a medias.
app_layout_swap_link() {
  local link="$1" target="$2" temporary
  temporary="$(dirname "$link")/.$(basename "$link").next.$$"
  rm -f -- "$temporary"
  ln -s "$target" "$temporary"
  python3 -c 'import os, sys; os.replace(sys.argv[1], sys.argv[2])' "$temporary" "$link"
}

app_layout_ensure_dirs() {
  install -d -o root -g "$APP_GROUP" -m 0755 "$APP_LAYOUT_ROOT" "$(app_layout_releases_dir)"
}

# Activa un release: previous pasa a ser el que estaba y current el nuevo. Si
# ya estaba activo no cambia nada.
app_layout_activate() {
  local release current
  release="$(readlink -f "$1")"
  case "$release" in
    "$(app_layout_releases_dir)"/*) ;;
    *) echo "Release fuera de $(app_layout_releases_dir): $release" >&2; return 65 ;;
  esac
  app_layout_release_complete "$release" || {
    echo "El release $release no está completo; no se activa." >&2
    return 66
  }
  current="$(app_layout_current_release)"
  [[ "$current" == "$release" ]] && return 0
  [[ -z "$current" ]] || app_layout_swap_link "$(app_layout_previous_release_link)" "$current"
  app_layout_swap_link "$(app_layout_current_release_link)" "$release"
}

# Vuelve a poner current en un release concreto sin tocar previous: la
# recuperación tras un fallo deja las cosas exactamente como estaban.
app_layout_restore() {
  app_layout_swap_link "$(app_layout_current_release_link)" "$1"
}

app_layout_history() {
  local file="$APP_LAYOUT_ROOT/history.jsonl"
  touch "$file"
  chmod 0640 "$file"
  chown "root:$APP_GROUP" "$file" 2>/dev/null || true
  printf '%s\n' "$1" >> "$file"
}

# ---------------------------------------------------------------------------
# Adopción del layout por componente (versiones anteriores a este archivo).
#
# Se copia —no se mueve— lo activo a releases/<id> como un release completo:
# el API en marcha tiene módulos cargados desde las rutas antiguas. Después
# `current` apunta a ese release y backend/current y frontend/current pasan a
# seguir a `current`, así que systemd y Nginx, todavía con las rutas antiguas,
# sirven siempre lo mismo que current. Idempotente.
# ---------------------------------------------------------------------------
app_layout_adopt_components() {
  [[ "$(app_layout_state)" == "component" ]] || return 0
  local backend frontend database id release metadata
  backend="$(readlink -f "$APP_LAYOUT_ROOT/backend/current")"
  frontend="$(readlink -f "$APP_LAYOUT_ROOT/frontend/current")"
  database="$(readlink -f "$APP_LAYOUT_ROOT/database/applied" 2>/dev/null || true)"
  [[ -f "$backend/dist/server.js" && -d "$backend/node_modules" && -f "$frontend/index.html" ]] || {
    echo "El layout anterior está incompleto ($backend, $frontend); no se adopta." >&2
    return 66
  }
  id="${backend##*/}"
  release="$(app_layout_releases_dir)/$id"
  echo "Adoptando la instalación anterior como release $id (sin modificarla)."
  app_layout_ensure_dirs
  if ! app_layout_release_complete "$release"; then
    rm -rf -- "$release.adopting"
    install -d -o root -g "$APP_GROUP" -m 0755 "$release.adopting"
    cp -a "$backend" "$release.adopting/backend"
    cp -a "$frontend" "$release.adopting/frontend"
    if [[ -n "$database" && -f "$database/algocredito_baseline.json" ]]; then
      cp -a "$database" "$release.adopting/database"
    else
      echo "Sin artifact de base aplicado: el release adoptado no trae migraciones." >&2
      return 66
    fi
    metadata="$backend/.release.json"
    if [[ -f "$metadata" ]]; then
      cp -p "$metadata" "$release.adopting/.release.json"
    else
      printf '{"releaseId": "%s", "version": "%s", "origin": "adopted"}\n' "$id" "$id" \
        > "$release.adopting/.release.json"
    fi
    [[ ! -f "$backend/.permissions.json" ]] || cp -p "$backend/.permissions.json" "$release.adopting/.permissions.json"
    touch "$release.adopting/.ready"
    rm -rf -- "$release"
    mv -- "$release.adopting" "$release"
  fi
  app_layout_swap_link "$(app_layout_current_release_link)" "$release"
  app_layout_swap_link "$APP_LAYOUT_ROOT/backend/current" "$(app_layout_current_link backend)"
  app_layout_swap_link "$APP_LAYOUT_ROOT/frontend/current" "$(app_layout_current_link frontend)"
  echo "Layout adoptado: current -> releases/$id."
}

# ---------------------------------------------------------------------------
# Retención: se conservan current, previous y los APP_KEEP_RELEASES más
# recientes; el resto se borra. Nunca algo a lo que apunte un enlace activo.
# ---------------------------------------------------------------------------
app_layout_prune() {
  local keep="${1:-$APP_KEEP_RELEASES}" directory current previous release kept=0
  directory="$(app_layout_releases_dir)"
  current="$(app_layout_current_release)"
  previous="$(app_layout_previous_release)"
  [[ -d "$directory" && "$keep" =~ ^[0-9]+$ && "$keep" -ge 1 ]] || return 0
  while IFS= read -r release; do
    [[ -n "$release" && "$release" != "$current" && "$release" != "$previous" ]] || continue
    kept=$((kept + 1))
    ((kept <= keep)) && continue
    case "$release" in
      "$directory"/*) echo "Retención: se elimina el release ${release##*/}."; rm -rf -- "$release" ;;
    esac
  done < <(
    python3 - "$directory" <<'PY'
import os, sys
root = sys.argv[1]
entries = []
for name in os.listdir(root):
    path = os.path.join(root, name)
    if name.startswith(".") or not os.path.isdir(path) or os.path.islink(path):
        continue
    entries.append((os.stat(path).st_mtime, os.path.realpath(path)))
for _, path in sorted(entries, reverse=True):
    print(path)
PY
  )
}
