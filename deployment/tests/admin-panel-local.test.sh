#!/usr/bin/env bash
# Entrada vigente: base principal179 + administrativa1. El historial178 se prueba por separado.
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
exec bash "$ROOT/deployment/tests/admin-database-separation-local.test.sh" "$@"
