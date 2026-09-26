# shellcheck shell=bash
# Layout de la aplicación en /opt/<slug>, por componente.
#
#   /opt/<slug>/
#     frontend/releases/<id>/        estáticos que sirve Nginx
#     frontend/releases/<id>.json    metadata (fuera de lo que se sirve)
#     frontend/current, previous     -> releases/<id>
#     backend/releases/<id>/         dist, package*.json, node_modules, .release.json
#     backend/current, previous      -> releases/<id>
#     database/artifacts/<id>/       migraciones y baseline con que se migró
#     database/applied               -> artifacts/<id> (no es un release: no hay rollback)
#     database/history.jsonl
#     deployment/releases/<id>/      scripts, Ansible y plantillas
#     deployment/current, previous
#     shared/legacy-current/         backend, frontend y database -> los de arriba
#     current                        -> shared/legacy-current (compatibilidad)
#     releases/                      layout anterior, intacto
#
# `current` sigue existiendo para lo que se instaló con el layout anterior: la
# unidad systemd arranca en current/backend y Nginx sirve current/frontend.
# Con el directorio de compatibilidad esas rutas llegan a backend/current y
# frontend/current sin reinstalar nada; las plantillas nuevas ya apuntan
# directamente a los componentes.
#
# Requiere lib/identity.sh. APP_ROOT permite un prefijo en pruebas.

APP_LAYOUT_ROOT="${APP_ROOT:-$APP_OPT_DIR}"
APP_LAYOUT_COMPONENTS=(frontend backend deployment)
APP_KEEP_RELEASES="${APP_KEEP_RELEASES:-5}"

app_layout_component_root() { printf '%s/%s' "$APP_LAYOUT_ROOT" "$1"; }
app_layout_releases() { printf '%s/%s/releases' "$APP_LAYOUT_ROOT" "$1"; }
app_layout_current_link() { printf '%s/%s/current' "$APP_LAYOUT_ROOT" "$1"; }
app_layout_previous_link() { printf '%s/%s/previous' "$APP_LAYOUT_ROOT" "$1"; }
app_layout_database_artifacts() { printf '%s/database/artifacts' "$APP_LAYOUT_ROOT"; }
app_layout_database_applied() { printf '%s/database/applied' "$APP_LAYOUT_ROOT"; }

# Ruta real del release activo de un componente, o vacío.
app_layout_current() {
  local link
  link="$(app_layout_current_link "$1")"
  [[ -L "$link" ]] || return 0
  readlink -f "$link"
}

app_layout_previous() {
  local link
  link="$(app_layout_previous_link "$1")"
  [[ -L "$link" ]] || return 0
  readlink -f "$link"
}

# Metadata de un release: dentro para el backend (la lee runtime-info), fuera
# para el frontend (Nginx no debe servirla) y el deployment.
app_layout_metadata_path() {
  local component="$1" release="$2"
  case "$component" in
    backend) printf '%s/.release.json' "$release" ;;
    *) printf '%s.json' "$release" ;;
  esac
}

# Un release está completo cuando su metadata existe: se escribe lo último.
app_layout_release_ready() {
  local component="$1" release="$2"
  [[ -d "$release" && -f "$(app_layout_metadata_path "$component" "$release")" ]] || return 1
  [[ "$component" != backend || -f "$release/.ready" ]]
}

# Estado del servidor: component (layout nuevo), legacy (current -> releases/)
# o empty (instalación sin aplicación).
app_layout_state() {
  if [[ -L "$(app_layout_current_link backend)" && -L "$(app_layout_current_link frontend)" ]]; then
    printf 'component'
    return 0
  fi
  local legacy="$APP_LAYOUT_ROOT/current" target
  if [[ -L "$legacy" ]]; then
    target="$(readlink -f "$legacy")"
    case "$target" in
      "$APP_LAYOUT_ROOT"/releases/*) printf 'legacy'; return 0 ;;
    esac
  fi
  printf 'empty'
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

# Activa un release de un componente: previous pasa a ser el actual y current
# el nuevo. Si ya estaba activo no cambia nada.
app_layout_activate() {
  local component="$1" release="$2" current
  release="$(readlink -f "$release")"
  case "$release" in
    "$(app_layout_releases "$component")"/*) ;;
    *) echo "Release fuera de $(app_layout_releases "$component"): $release" >&2; return 65 ;;
  esac
  app_layout_release_ready "$component" "$release" || {
    echo "El release $release no está completo; no se activa." >&2
    return 66
  }
  current="$(app_layout_current "$component")"
  [[ "$current" == "$release" ]] && return 0
  if [[ -n "$current" && -d "$current" ]]; then
    app_layout_swap_link "$(app_layout_previous_link "$component")" "$current"
  fi
  app_layout_swap_link "$(app_layout_current_link "$component")" "$release"
}

# Vuelve a apuntar current a un release concreto sin tocar previous (lo usa la
# recuperación tras un fallo, que debe dejar las cosas exactamente como estaban).
app_layout_restore() {
  local component="$1" release="$2"
  app_layout_swap_link "$(app_layout_current_link "$component")" "$release"
}

app_layout_ensure_dirs() {
  local component
  for component in "${APP_LAYOUT_COMPONENTS[@]}"; do
    install -d -o root -g "$APP_GROUP" -m 0755 \
      "$(app_layout_component_root "$component")" "$(app_layout_releases "$component")"
  done
  install -d -o root -g "$APP_GROUP" -m 0750 \
    "$APP_LAYOUT_ROOT/database" "$(app_layout_database_artifacts)"
  install -d -o root -g "$APP_GROUP" -m 0755 "$APP_LAYOUT_ROOT/shared"
}

# `current` del layout anterior como directorio de compatibilidad.
app_layout_link_compat() {
  local compat="$APP_LAYOUT_ROOT/shared/legacy-current"
  install -d -o root -g "$APP_GROUP" -m 0755 "$compat"
  app_layout_swap_link "$compat/backend" "$(app_layout_current_link backend)"
  app_layout_swap_link "$compat/frontend" "$(app_layout_current_link frontend)"
  app_layout_swap_link "$compat/database" "$(app_layout_database_applied)"
  app_layout_swap_link "$APP_LAYOUT_ROOT/current" "$compat"
}

app_layout_history() {
  local file="$APP_LAYOUT_ROOT/database/history.jsonl"
  touch "$file"
  chmod 0640 "$file"
  chown "root:$APP_GROUP" "$file" 2>/dev/null || true
  printf '%s\n' "$1" >> "$file"
}

# ---------------------------------------------------------------------------
# Adopción de una release del layout anterior (releases/<id> con backend/,
# frontend/ y database/). Copia, no mueve: el API en marcha tiene cargados
# módulos con rutas de la release antigua y los que cargue más tarde tienen
# que seguir ahí hasta que se reinicie. La release antigua no se toca.
#
# `activate`: current de backend y frontend pasan a esta release (lo que hace
# la instalación, que acaba de construirla) o solo se completa lo que falte.
# ---------------------------------------------------------------------------
app_layout_import_release() {
  local legacy="$1" activate="$2" id metadata
  legacy="$(readlink -f "$legacy")"
  id="${legacy##*/}"
  [[ -f "$legacy/.ready" && -f "$legacy/backend/dist/server.js" && -d "$legacy/backend/node_modules" \
     && -f "$legacy/frontend/index.html" && -f "$legacy/database/algocredito_baseline.json" ]] || {
    echo "La release $legacy no está completa; no se adopta." >&2
    return 66
  }
  metadata="$legacy/.release.json"

  local backend frontend database
  backend="$(app_layout_releases backend)/$id"
  frontend="$(app_layout_releases frontend)/$id"
  database="$(app_layout_database_artifacts)/$id"

  if [[ ! -d "$backend" ]]; then
    rm -rf -- "$backend.adopting"
    cp -a "$legacy/backend" "$backend.adopting"
    [[ -f "$legacy/.permissions.json" ]] && cp -p "$legacy/.permissions.json" "$backend.adopting/.permissions.json"
    app_layout_write_adopted_metadata "$metadata" backend "$id" "$backend.adopting/.release.json"
    chown "root:$APP_GROUP" "$backend.adopting/.release.json"
    chmod 0640 "$backend.adopting/.release.json"
    touch "$backend.adopting/.ready"
    mv -- "$backend.adopting" "$backend"
  fi
  if [[ ! -d "$frontend" ]]; then
    rm -rf -- "$frontend.adopting"
    cp -a "$legacy/frontend" "$frontend.adopting"
    mv -- "$frontend.adopting" "$frontend"
  fi
  [[ -f "$frontend.json" ]] \
    || app_layout_write_adopted_metadata "$metadata" frontend "$id" "$frontend.json"
  if [[ ! -d "$database" ]]; then
    rm -rf -- "$database.adopting"
    cp -a "$legacy/database" "$database.adopting"
    mv -- "$database.adopting" "$database"
  fi

  if [[ "$activate" == "true" ]]; then
    app_layout_activate backend "$backend"
    app_layout_activate frontend "$frontend"
    app_layout_swap_link "$(app_layout_database_applied)" "$database"
  else
    [[ -L "$(app_layout_current_link backend)" ]] || app_layout_swap_link "$(app_layout_current_link backend)" "$backend"
    [[ -L "$(app_layout_current_link frontend)" ]] || app_layout_swap_link "$(app_layout_current_link frontend)" "$frontend"
    [[ -L "$(app_layout_database_applied)" ]] || app_layout_swap_link "$(app_layout_database_applied)" "$database"
  fi
}

app_layout_write_adopted_metadata() {
  local legacy_metadata="$1" component="$2" id="$3" output="$4"
  python3 - "$legacy_metadata" "$component" "$id" "$output" <<'PY'
import json, os, sys
from datetime import datetime, timezone

source, component, release_id, output = sys.argv[1:5]
try:
    with open(source, encoding="utf-8") as stream:
        legacy = json.load(stream)
except (OSError, json.JSONDecodeError):
    legacy = {}
payload = {
    "component": component,
    "version": release_id,
    "releaseId": release_id,
    "packageVersion": legacy.get("packageVersion") if component == "backend" else legacy.get("frontendVersion") or legacy.get("packageVersion"),
    "sourceHash": legacy.get(f"{component}SourceHash"),
    "schemaVersion": legacy.get("schemaVersion") if component == "backend" else None,
    "adoptedFrom": f"releases/{release_id}",
    "adoptedAt": datetime.now(timezone.utc).isoformat(),
    "builtAt": legacy.get("builtAt"),
    "permissionsHash": legacy.get("permissionsHash") if component == "backend" else None,
    "permissionsCount": legacy.get("permissionsCount") if component == "backend" else None,
}
with open(output, "w", encoding="utf-8") as stream:
    json.dump(payload, stream, ensure_ascii=False, indent=2)
    stream.write("\n")
PY
}

# Adopta el layout anterior si hace falta. Idempotente: con el layout nuevo no
# hace nada. Importa la release activa y, si existe, la anterior (para que
# rollback.sh tenga a dónde volver desde el primer día).
app_layout_adopt_legacy() {
  local state legacy_current legacy_previous
  state="$(app_layout_state)"
  [[ "$state" == "legacy" ]] || return 0
  legacy_current="$(readlink -f "$APP_LAYOUT_ROOT/current")"
  legacy_previous=""
  if [[ -L "$APP_LAYOUT_ROOT/previous" ]]; then
    legacy_previous="$(readlink -f "$APP_LAYOUT_ROOT/previous")"
  fi
  echo "Adoptando el layout por componente desde $legacy_current (sin modificarla)."
  app_layout_ensure_dirs
  if [[ -n "$legacy_previous" && "$legacy_previous" != "$legacy_current" \
        && "$legacy_previous" == "$APP_LAYOUT_ROOT"/releases/* ]] \
     && app_layout_import_release "$legacy_previous" true 2>/dev/null; then
    :
  fi
  app_layout_import_release "$legacy_current" true
  app_layout_link_compat
  echo "Layout adoptado: backend y frontend en $APP_LAYOUT_ROOT/{backend,frontend}/current."
}

# ---------------------------------------------------------------------------
# Retención: se conservan current, previous y los APP_KEEP_RELEASES más
# recientes; el resto se borra. Nunca se borra algo a lo que apunte un enlace
# activo, ni nada fuera del directorio del componente.
# ---------------------------------------------------------------------------
app_layout_prune() {
  local component="$1" keep="${2:-$APP_KEEP_RELEASES}" directory protected=() release kept=0
  if [[ "$component" == database ]]; then
    directory="$(app_layout_database_artifacts)"
    protected+=("$(readlink -f "$(app_layout_database_applied)" 2>/dev/null || true)")
  else
    directory="$(app_layout_releases "$component")"
    protected+=("$(app_layout_current "$component")" "$(app_layout_previous "$component")")
  fi
  [[ -d "$directory" && "$keep" =~ ^[0-9]+$ && "$keep" -ge 1 ]] || return 0
  while IFS= read -r release; do
    [[ -n "$release" ]] || continue
    local is_protected=false candidate
    for candidate in "${protected[@]}"; do
      [[ -n "$candidate" && "$candidate" == "$release" ]] && is_protected=true
    done
    if [[ "$is_protected" == "true" ]]; then continue; fi
    kept=$((kept + 1))
    ((kept <= keep)) && continue
    case "$release" in
      "$directory"/*)
        echo "Retención: se elimina $component ${release##*/}."
        rm -rf -- "$release"
        rm -f -- "$release.json"
        ;;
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

# ---------------------------------------------------------------------------
# Lo activo, con el layout que haya: por componente o, antes de adoptarlo, la
# release compuesta anterior. Para verify, preflight, status y el gate.
# ---------------------------------------------------------------------------
app_layout_legacy_release() {
  readlink -f "$APP_LAYOUT_ROOT/current" 2>/dev/null || true
}

app_layout_active_backend() {
  case "$(app_layout_state)" in
    component) app_layout_current backend ;;
    legacy) printf '%s/backend' "$(app_layout_legacy_release)" ;;
  esac
}

app_layout_active_frontend() {
  case "$(app_layout_state)" in
    component) app_layout_current frontend ;;
    legacy) printf '%s/frontend' "$(app_layout_legacy_release)" ;;
  esac
}

app_layout_active_database() {
  case "$(app_layout_state)" in
    component) readlink -f "$(app_layout_database_applied)" 2>/dev/null || true ;;
    legacy) printf '%s/database' "$(app_layout_legacy_release)" ;;
  esac
}

app_layout_active_backend_metadata() {
  case "$(app_layout_state)" in
    component) printf '%s/.release.json' "$(app_layout_current backend)" ;;
    legacy) printf '%s/.release.json' "$(app_layout_legacy_release)" ;;
  esac
}

# Aplicación completa: backend y frontend listos (o la release compuesta).
app_layout_active_ready() {
  case "$(app_layout_state)" in
    component)
      app_layout_release_ready backend "$(app_layout_current backend)" \
        && app_layout_release_ready frontend "$(app_layout_current frontend)"
      ;;
    legacy) [[ -f "$(app_layout_legacy_release)/.ready" ]] ;;
    *) return 1 ;;
  esac
}
