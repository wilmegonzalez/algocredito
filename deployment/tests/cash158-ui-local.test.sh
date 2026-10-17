#!/usr/bin/env bash
# Real app/auth/RLS in the canonical disposable browser harness.
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
export CASH158_UI_E2E=1 LOCAL_UI_PLAYWRIGHT_CONFIG=playwright.cash158.config.ts
exec bash "$ROOT/deployment/tests/onboarding-local-e2e.test.sh"
