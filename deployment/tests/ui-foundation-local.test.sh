#!/usr/bin/env bash
# Reuse the isolated real-app/DB harness; no operator .env or external providers.
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
export LOCAL_UI_PLAYWRIGHT_CONFIG=playwright.design-system.config.ts
exec bash "$ROOT/deployment/tests/onboarding-local-e2e.test.sh"
