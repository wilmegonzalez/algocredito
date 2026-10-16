#!/usr/bin/env bash
# Same isolated app/DB harness; never reads the operator environment or production.
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
export LOCAL_UI_PLAYWRIGHT_CONFIG=playwright.numbering.config.ts
exec bash "$ROOT/deployment/tests/onboarding-local-e2e.test.sh"
