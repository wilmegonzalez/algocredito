#!/usr/bin/env bash
# Fase 3B, datos sintéticos y PostgreSQL desechable; jamás carga .env.
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
export ACCOUNTS_UI_E2E=1
export MEMBER_COMPLIANCE_UI_E2E=1
export LOCAL_UI_PLAYWRIGHT_CONFIG=playwright.accounts-opening.config.ts
exec bash "$ROOT/deployment/tests/onboarding-local-e2e.test.sh"
