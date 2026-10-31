#!/usr/bin/env bash
# Pure primitives only. No .env, DB, network listener, storage mounts or real evidence.
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
WORK="$(mktemp -d /tmp/ac-evidence-primitives.XXXXXX)"
trap 'rm -rf "$WORK"' EXIT
mkdir -p "$WORK/dist/institution-evidence" "$WORK/test"
(cd "$ROOT/backend" && npm run build && node --import tsx --test test/institution-evidence-protocol.test.ts)
cp "$ROOT/backend/dist/institution-evidence/confined-reader.js" "$WORK/dist/institution-evidence/"
cp "$ROOT/backend/test/institution-evidence-reader.linux.mjs" "$WORK/test/"
printf '{"type":"module"}\n' > "$WORK/package.json"
docker run --rm --network none --read-only --tmpfs /tmp:rw,nosuid,nodev,noexec,size=64m \
 --cap-drop ALL --cap-add SETUID --cap-add SETGID --pids-limit 64 --memory 256m \
 -v "$WORK:/proof:ro" node:24-bookworm-slim node --test /proof/test/institution-evidence-reader.linux.mjs
