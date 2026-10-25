#!/usr/bin/env bash
# Solo presentación y permisos existentes; PostgreSQL desechable, sin cargar .env.
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
export ACCOUNTS_UI_E2E=1
export LOCAL_UI_PLAYWRIGHT_CONFIG=playwright.accounts-configuration.config.ts
exec bash "$ROOT/deployment/tests/onboarding-local-e2e.test.sh"
