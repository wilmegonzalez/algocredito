#!/usr/bin/env bash
# Local certification tooling. PostgreSQL and sockets live inside Docker's Linux VM.
set -Eeuo pipefail
ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)"
docker info --format '{{.ServerVersion}}' >/dev/null
OUT="$(mktemp -d /tmp/ac234-docker.XXXXXX)"
IMAGE="algocredito-baseline-tools:postgres17"
CONTAINER=''
cleanup() {
  if [[ -n "$CONTAINER" ]]; then docker rm -f "$CONTAINER" >/dev/null || true; fi
}
trap cleanup EXIT
printf 'Logs y salida local: %s\n' "$OUT"
if ! docker image inspect "$IMAGE" >/dev/null 2>&1; then
  docker build --tag "$IMAGE" - <<'DOCKERFILE'
FROM postgres:17-bookworm
RUN apt-get update && apt-get install -y --no-install-recommends python3 \
    && rm -rf /var/lib/apt/lists/*
DOCKERFILE
fi
CONTAINER="$(docker create --network none --user postgres --workdir /repo \
  --mount "type=bind,source=$ROOT,target=/repo,readonly" \
  --entrypoint bash "$IMAGE" deployment/tests/prepare-baseline-234.sh)"
docker start -a "$CONTAINER" 2>&1 | tee "$OUT/run.log"
[[ "$(docker inspect --format '{{.State.ExitCode}}' "$CONTAINER")" == 0 ]]
stage="$(sed -n 's/^Candidato validado: \(\/tmp\/ac234-release\.[A-Za-z0-9]*\)\/validated$/\1/p' "$OUT/run.log")"
[[ "$stage" =~ ^/tmp/ac234-release\.[A-Za-z0-9]+$ ]]
mkdir "$OUT/validated"
for file in algocredito_baseline.json algocredito_baseline_fingerprints.json \
            algocredito_baseline_compatibility.json algocredito_baseline_v234.backup \
            algocredito_baseline_v234.backup.sha256 algocredito_baseline_v234.backup.version \
            baseline-compatibility-evidence-v234.json; do
  docker cp "$CONTAINER:$stage/validated/$file" "$OUT/validated/$file"
done
for log in build upgrade-144 upgrade-217-233 fresh; do
  docker cp "$CONTAINER:$stage/$log.log" "$OUT/$log.log"
done
for file in "$ROOT"/database/algocredito_*.sql; do
  ln -s "$file" "$OUT/validated/${file##*/}"
done
python3 -B "$ROOT/deployment/scripts/lib/baseline-compatibility.py" guard "$OUT/validated" \
  --kind empty --source 0 --applied 0
(cd "$OUT/validated" && shasum -a 256 -c algocredito_baseline_v234.backup.sha256)
printf 'Candidato validado: %s/validated\n' "$OUT"
