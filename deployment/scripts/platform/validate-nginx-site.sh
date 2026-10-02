#!/usr/bin/env bash
# Validate a rendered site in the complete active Nginx configuration before
# Ansible installs it at sites-available/sites-enabled.
set -Eeuo pipefail

candidate="${1:?rendered Nginx site required}"
site_name="${2:?managed Nginx site name required}"
main_config=/etc/nginx/nginx.conf

[[ -f "$candidate" ]] || { echo "Rendered Nginx site is missing." >&2; exit 1; }
[[ "$site_name" =~ ^[A-Za-z0-9._-]+$ ]] \
  || { echo "Invalid managed Nginx site name." >&2; exit 1; }
[[ -r "$main_config" ]] || { echo "Nginx main config is unreadable." >&2; exit 1; }

staging="$(mktemp -d /tmp/algocredito-nginx-check.XXXXXX)"
cleanup() { rm -rf -- "$staging"; }
trap cleanup EXIT
mkdir -m 0700 "$staging/sites-enabled"

python3 - "$main_config" "$staging/nginx.conf" "$staging/sites-enabled" <<'PY'
import pathlib
import re
import sys

source = pathlib.Path(sys.argv[1]).read_text(encoding="utf-8")
staging_sites = sys.argv[3]
pattern = re.compile(
    r"(?m)^(?P<indent>[ \t]*)include[ \t]+['\"]?/etc/nginx/sites-enabled/\*['\"]?[ \t]*;[ \t]*(?:#.*)?$"
)
replacement = lambda match: (
    f'{match.group("indent")}include "{staging_sites}/*";'
)
rendered, count = pattern.subn(replacement, source)
if count != 1:
    raise SystemExit(
        "Expected exactly one /etc/nginx/sites-enabled/* include in nginx.conf."
    )
pathlib.Path(sys.argv[2]).write_text(rendered, encoding="utf-8")
PY

shopt -s nullglob
for enabled_site in /etc/nginx/sites-enabled/*; do
  name="${enabled_site##*/}"
  [[ "$name" == "$site_name" ]] && continue
  ln -s "$enabled_site" "$staging/sites-enabled/$name"
done
ln -s "$candidate" "$staging/sites-enabled/$site_name"

# Keep Debian's real prefix so relative module, mime and log paths continue to
# resolve as they do in production. The live config and enabled sites stay put.
nginx -t -p /etc/nginx/ -c "$staging/nginx.conf"
