#!/usr/bin/env bash
set -Eeuo pipefail

ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)"

python3 "$ROOT/deployment/scripts/audit-rebranding.py" --root "$ROOT" --check >/dev/null

grep -Fq 'Description={{ app_display_name }} API' \
  "$ROOT/deployment/systemd/app-api.service.j2"
grep -Fq 'app_slug: algocredito' "$ROOT/deployment/ansible/site.yml"
grep -Fq 'app_display_name: AlgoCredito' "$ROOT/deployment/ansible/site.yml"
grep -Fq 'APP_DISPLAY_NAME={{ app_display_name | quote }}' \
  "$ROOT/deployment/env/app.env.j2"
grep -Fq "default('AlgoCredito')" \
  "$ROOT/outputs/algocredito-backend/src/core/config/environment.ts"
grep -Fq "normalized === 'AlgoCredito' ? 'AlgoCredito'" \
  "$ROOT/outputs/algocredito-backend/src/core/config/environment.ts"
grep -Fq "signal('AlgoCredito')" \
  "$ROOT/outputs/algocredito-frontend/src/app/core/brand.service.ts"

# Una instalación nueva resuelve el nombre real de unidad que verá systemctl.
TEMP_ROOT="$(mktemp -d)"
trap 'rm -rf -- "$TEMP_ROOT"' EXIT
APP_ROOT_PREFIX="$TEMP_ROOT"
APP_INSTANCE_ANCHOR="$TEMP_ROOT/etc/app-instance.conf"
unset APP_SLUG APP_DISPLAY_NAME
# shellcheck source=../scripts/lib/identity.sh
source "$ROOT/deployment/scripts/lib/identity.sh"
app_identity_load
[[ "$APP_SLUG" == "algocredito" ]]
[[ "$APP_DISPLAY_NAME" == "AlgoCredito" ]]
[[ "$APP_API_UNIT" == "algocredito-api.service" ]]

echo "Contrato de rebranding: OK"
