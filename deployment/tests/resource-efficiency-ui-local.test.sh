#!/usr/bin/env bash
# Reuse the canonical isolated app/PG/runtime. No persistent credentials or load.
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
export ACCOUNTS_UI_E2E=1 ACCOUNTS_INTEGRATION_UI_E2E=1
export LOCAL_UI_PLAYWRIGHT_CONFIG=playwright.resources.config.ts
exec bash "$ROOT/deployment/tests/onboarding-local-e2e.test.sh"
