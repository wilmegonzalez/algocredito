#!/usr/bin/env bash
# Integración con el panel independiente; implementación mantenida en algocredito-admin.
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
ADMIN_ROOT="${ALGOCREDITO_ADMIN_SOURCE_ROOT:-$(dirname "$ROOT")/algocredito-admin}"
[[ -f "$ADMIN_ROOT/deployment/tests/upgrade-178-179-independent-admin.test.sh" ]] || { echo 'Falta el checkout algocredito-admin para la integración.' >&2;exit 1; }
ALGOCREDITO_SOURCE_ROOT="$ROOT" exec bash "$ADMIN_ROOT/deployment/tests/upgrade-178-179-independent-admin.test.sh" "$@"
