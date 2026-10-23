#!/usr/bin/env bash
# Cuentas de Clientes 2H: validación integral de la interfaz (producción compilada) en el
# harness desechable canónico. Proceso propio: sus límites de API y autenticación no se
# comparten con el E2E de Cuentas. Datos sintéticos; nunca .env ni bases persistentes.
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
export ACCOUNTS_UI_E2E=1 ACCOUNTS_INTEGRATION_UI_E2E=1 LOCAL_UI_PLAYWRIGHT_CONFIG=playwright.accounts-integration.config.ts
exec bash "$ROOT/deployment/tests/onboarding-local-e2e.test.sh"
