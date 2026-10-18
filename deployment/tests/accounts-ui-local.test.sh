#!/usr/bin/env bash
# Cuentas de Clientes (160) in the canonical disposable browser harness.
# Real app/auth/DPoP/RLS, synthetic data, development simulator only for the
# commercial key; no provider, production or persistent database.
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
export ACCOUNTS_UI_E2E=1 LOCAL_UI_PLAYWRIGHT_CONFIG=playwright.accounts.config.ts
exec bash "$ROOT/deployment/tests/onboarding-local-e2e.test.sh"
