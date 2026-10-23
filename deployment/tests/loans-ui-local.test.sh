#!/usr/bin/env bash
# Préstamos (acceso, recibo y pantallas) en el harness desechable canónico: compilación de
# producción, API real y PostgreSQL temporal. Nunca localhost:3000 ni la base persistente.
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
export LOCAL_UI_PLAYWRIGHT_CONFIG=playwright.loans-local.config.ts
exec bash "$ROOT/deployment/tests/onboarding-local-e2e.test.sh"
