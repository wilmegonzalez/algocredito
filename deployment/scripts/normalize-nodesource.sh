#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

# Elimina definiciones heredadas de NodeSource. Después, el rol nodejs instala
# una única definición canónica con un solo Signed-By.
APT_ROOT="${NODESOURCE_APT_ROOT:-/}"
DRY_RUN=false
KEEP_MAJOR=""
while (($#)); do
  case "$1" in
    --dry-run) DRY_RUN=true; shift ;;
    --node-major)
      [[ $# -ge 2 && "$2" =~ ^[0-9]+$ ]] || { echo "Major Node.js inválido." >&2; exit 64; }
      KEEP_MAJOR="$2"
      shift 2
      ;;
    *) echo "Uso: normalize-nodesource.sh [--dry-run] [--node-major N]" >&2; exit 64 ;;
  esac
done

case "$APT_ROOT" in
  /*) ;;
  *) echo "NODESOURCE_APT_ROOT debe ser una ruta absoluta." >&2; exit 64 ;;
esac

changed=0
temporary_files=()
cleanup() {
  local status=$?
  ((${#temporary_files[@]} == 0)) || rm -f -- "${temporary_files[@]}"
  exit "$status"
}
trap cleanup EXIT INT TERM

rewrite_list_file() {
  local file="$1" temporary
  grep -Eiq 'deb\.nodesource\.com|nodesource-repo' "$file" || return 0
  if [[ "$DRY_RUN" == "true" ]]; then
    echo "PLAN: retirar entradas NodeSource de $file"
    changed=1
    return 0
  fi
  temporary="$(mktemp "${file}.XXXXXX")"
  temporary_files+=("$temporary")
  awk -v major="$KEEP_MAJOR" '
    {
      lower=tolower($0)
      if (lower ~ /deb\.nodesource\.com|nodesource-repo/) {
        canonical=(major != "" &&
          lower ~ ("https://deb.nodesource.com/node_" major "\\.x") &&
          lower ~ /signed-by=\/etc\/apt\/keyrings\/nodesource\.asc/ &&
          lower ~ /nodistro[[:space:]]+main/)
        if (canonical && !kept) { print; kept=1 }
        next
      }
      print
    }
  ' "$file" >"$temporary"
  if [[ "$(sha256sum "$file" | awk '{print $1}')" == "$(sha256sum "$temporary" | awk '{print $1}')" ]]; then
    rm -f -- "$temporary"
    temporary_files=("${temporary_files[@]:0:${#temporary_files[@]}-1}")
    return 0
  fi
  chmod 0644 "$temporary"
  [[ "$APT_ROOT" != "/" ]] || chown root:root "$temporary"
  mv -f -- "$temporary" "$file"
  temporary_files=("${temporary_files[@]:0:${#temporary_files[@]}-1}")
  changed=1
}

rewrite_deb822_file() {
  local file="$1" temporary
  grep -Eiq 'deb\.nodesource\.com|nodesource-repo' "$file" || return 0
  if [[ "$DRY_RUN" == "true" ]]; then
    echo "PLAN: retirar bloques NodeSource de $file"
    changed=1
    return 0
  fi
  temporary="$(mktemp "${file}.XXXXXX")"
  temporary_files+=("$temporary")
  awk 'BEGIN { RS=""; ORS="\n\n" }
       tolower($0) !~ /deb\.nodesource\.com|nodesource-repo/ { print }' \
    "$file" >"$temporary"
  if [[ "$(sha256sum "$file" | awk '{print $1}')" == "$(sha256sum "$temporary" | awk '{print $1}')" ]]; then
    rm -f -- "$temporary"
    temporary_files=("${temporary_files[@]:0:${#temporary_files[@]}-1}")
    return 0
  fi
  chmod 0644 "$temporary"
  [[ "$APT_ROOT" != "/" ]] || chown root:root "$temporary"
  mv -f -- "$temporary" "$file"
  temporary_files=("${temporary_files[@]:0:${#temporary_files[@]}-1}")
  changed=1
}

sources_list="$APT_ROOT/etc/apt/sources.list"
[[ -f "$sources_list" ]] && rewrite_list_file "$sources_list"

sources_dir="$APT_ROOT/etc/apt/sources.list.d"
if [[ -d "$sources_dir" ]]; then
  while IFS= read -r -d '' source_file; do
    case "$source_file" in
      *.sources) rewrite_deb822_file "$source_file" ;;
      *)         rewrite_list_file "$source_file" ;;
    esac
  done < <(find "$sources_dir" -maxdepth 1 -type f \( -name '*.list' -o -name '*.sources' \) -print0)
fi

# Se conserva solo el keyring canónico que instalará Ansible.
for obsolete_key in \
  "$APT_ROOT/etc/apt/keyrings/nodesource.gpg" \
  "$APT_ROOT/etc/apt/keyrings/nodesource-repo.gpg" \
  "$APT_ROOT/usr/share/keyrings/nodesource.gpg" \
  "$APT_ROOT/usr/share/keyrings/nodesource-repo.gpg"; do
  [[ -e "$obsolete_key" ]] || continue
  if [[ "$DRY_RUN" == "true" ]]; then
    echo "PLAN: retirar keyring NodeSource obsoleto $obsolete_key"
  else
    rm -f -- "$obsolete_key"
  fi
  changed=1
done

if ((changed)); then
  echo "CAMBIO: configuración NodeSource normalizada."
else
  echo "OK: configuración NodeSource ya normalizada."
fi
