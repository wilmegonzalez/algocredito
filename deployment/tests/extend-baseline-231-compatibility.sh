#!/usr/bin/env bash
# Reproduce the installed 144/196 ledger in disposable PostgreSQL.
# Only the staged compatibility policy and a new evidence report are publishable.
set -Eeuo pipefail
ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)"
DB="$ROOT/database"

if [[ "${1:-}" == --docker ]]; then
  docker info --format '{{.ServerVersion}}' >/dev/null
  image=algocredito-baseline-tools:postgres17
  if ! docker image inspect "$image" >/dev/null 2>&1; then
    docker build --tag "$image" - <<'DOCKERFILE'
FROM postgres:17-bookworm
RUN apt-get update && apt-get install -y --no-install-recommends python3 \
    && rm -rf /var/lib/apt/lists/*
DOCKERFILE
  fi
  out="$(mktemp -d /tmp/ac231-route-docker.XXXXXX)"
  container="$(docker create --network none --user postgres --workdir /repo \
    --mount "type=bind,source=$ROOT,target=/repo,readonly" \
    --entrypoint bash "$image" deployment/tests/extend-baseline-231-compatibility.sh)"
  trap 'docker rm -f "$container" >/dev/null 2>&1 || true' EXIT
  printf 'Directorio de salida: %s\n' "$out"
  docker start -a "$container" 2>&1 | tee "$out/run.log"
  [[ "$(docker inspect --format '{{.State.ExitCode}}' "$container")" == 0 ]]
  stage="$(sed -n 's|^Evidencia validada: \(/tmp/ac231-route\.[A-Za-z0-9]*\)/validated$|\1|p' "$out/run.log")"
  [[ "$stage" =~ ^/tmp/ac231-route\.[A-Za-z0-9]+$ ]]
  docker cp "$container:$stage/validated" "$out/validated"
  docker cp "$container:$stage/upgrade.log" "$out/upgrade.log"
  printf 'Evidencia validada: %s/validated\n' "$out"
  exit 0
fi
[[ $# == 0 ]] || { echo 'Uso: extend-baseline-231-compatibility.sh [--docker]' >&2; exit 64; }

stage="$(mktemp -d /tmp/ac231-route.XXXXXX)"
printf 'Directorio de ensayo: %s\n' "$stage"
mkdir "$stage/intermediate" "$stage/test-database"
python3 -I -B - "$ROOT" "$stage" <<'PY'
import importlib.util
import json
import re
import sys
from pathlib import Path

root, stage = map(Path, sys.argv[1:])
db = root / "database"
spec = importlib.util.spec_from_file_location("compat", root / "deployment/scripts/lib/baseline-compatibility.py")
compat = importlib.util.module_from_spec(spec)
spec.loader.exec_module(compat)
manifest, policy, registry = compat.context(db)
assert manifest["baselineVersion"] == 231 and 144 in policy["validationCandidates"]
assert compat.digest(db / manifest["artifact"]) == manifest["sha256"]
middle = stage / "intermediate"
previous = compat.load(root / "deployment/reports/baseline-compatibility-policy-v196.json")
previous_manifest = dict(formatVersion=1, **previous["target"], artifact="algocredito_baseline_v196.backup")
previous_archive = db / previous_manifest["artifact"]
previous_manifest["sha256"] = (db / (previous_archive.name + ".sha256")).read_text().split()[0]
assert previous_manifest["baselineVersion"] == 196
assert compat.digest(previous_archive) == previous_manifest["sha256"]
test = stage / "test-database"
metadata = {"algocredito_baseline_compatibility.json", "algocredito_baseline.json"}
for p in db.iterdir():
    if not p.is_file():
        continue
    if p.name != "algocredito_baseline_compatibility.json":
        (test / p.name).symlink_to(p)
    if p.name not in metadata:
        migration = re.match(r"algocredito_(?:upgrade|preflight|verify)_(\d+)", p.name)
        if not migration or int(migration[1]) <= 196:
            (middle / p.name).symlink_to(p)
for name, content in (("algocredito_baseline.json", previous_manifest), ("algocredito_baseline_compatibility.json", previous)):
    (middle / name).write_text(json.dumps(content) + "\n")
compat.guard(middle, "baseline", 144, 144, registry["144"]["schemaSha256"])
# Fixture permission only. Production policy remains blocked until the trial succeeds.
policy["baselines"]["144"]["upgrade"] = "PASS"
policy["evidence"] = "FIXTURE ONLY"
(test / "algocredito_baseline_compatibility.json").write_text(json.dumps(policy) + "\n")
PY

APP_TEST_DATABASE_DIR="$stage/test-database" BASELINE_COMPATIBILITY_SOURCES=144 \
  BASELINE_COMPATIBILITY_INTERMEDIATE_DIR="$stage/intermediate" \
  BASELINE_COMPATIBILITY_EVIDENCE="$stage/results.json" \
  bash "$ROOT/deployment/tests/baseline-compatibility.test.sh" 2>&1 | tee "$stage/upgrade.log"
grep -Fxq 'PASS: original baseline 144 advanced to 196 with its ledger origin intact' "$stage/upgrade.log"
grep -Fxq 'PASS: compatibility negatives, verified original routes, RLS/runtime and idempotency' "$stage/upgrade.log"

python3 -I -B - "$ROOT" "$stage" <<'PY'
from datetime import datetime, timezone
import importlib.util
import json
import sys
from pathlib import Path

root, stage = map(Path, sys.argv[1:])
db = root / "database"
spec = importlib.util.spec_from_file_location("compat", root / "deployment/scripts/lib/baseline-compatibility.py")
compat = importlib.util.module_from_spec(spec)
spec.loader.exec_module(compat)
manifest, policy, registry = compat.context(db)
_, tested_policy, _ = compat.context(stage / "test-database")
assert tested_policy["target"] == policy["target"]
assert tested_policy["migrationInventorySha256"] == policy["migrationInventorySha256"]
previous = compat.load(root / policy["evidence"])
assert previous["target"] == policy["target"]
assert previous["migrationInventorySha256"] == policy["migrationInventorySha256"]
results = compat.load(stage / "results.json")
assert results == [{"source": 144, "target": 231, "kind": "baseline", "status": "PASS",
                    "dataPreserved": True, "runtimeNonOwner": True, "rls": True}]
results[0]["intermediateAppliedSchema"] = 196
results[0]["idempotent"] = True
evidence_name = "baseline-compatibility-evidence-v231-origin144-applied196.json"
evidence = dict(previous)
evidence["baselineUpgrades"] = [*previous["baselineUpgrades"], *results]
evidence["priorEvidence"] = policy["evidence"]
evidence["logsSha256"] = {**previous["logsSha256"], "upgrade-origin144-applied196.log": compat.digest(stage / "upgrade.log")}
policy["baselines"]["144"].update(upgrade="PASS", reason="Ensayo desde baseline original 144, checkpoint 196 y actualización a 231; datos, runtime/RLS, idempotencia y controles negativos verificados.")
policy["assessedAt"] = datetime.now(timezone.utc).date().isoformat()
policy["evidence"] = f"deployment/reports/{evidence_name}"
policy["evidenceTests"] = [*policy["evidenceTests"], "extend-baseline-231-compatibility.sh"]
out = stage / "validated"
out.mkdir()
for name, content in (("algocredito_baseline_compatibility.json", policy), (evidence_name, evidence)):
    (out / name).write_text(json.dumps(content, indent=2, ensure_ascii=False) + "\n")
# Exercise both release decisions using the staged policy and immutable files.
test = stage / "test-database"
(test / "algocredito_baseline_compatibility.json").write_bytes((out / "algocredito_baseline_compatibility.json").read_bytes())
compat.guard(test, "baseline", 144, 196, registry["144"]["schemaSha256"])
compat.guard(test, "empty", 0, 0, "")
PY
printf 'Evidencia validada: %s/validated\n' "$stage"
