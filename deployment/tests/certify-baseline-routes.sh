#!/usr/bin/env bash
# Rehearse the supported lineage in PostgreSQL 17. Writes only to a temporary directory.
set -Eeuo pipefail
ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)"
DB="$ROOT/database"
REPORTS="$ROOT/deployment/reports"
TOOL="$ROOT/deployment/scripts/lib/baseline-compatibility.py"
[[ "$(initdb --version)" =~ PostgreSQL\)\ 17\. ]] || { echo 'Se requiere initdb de PostgreSQL 17.' >&2; exit 1; }
work="$(mktemp -d "${TMPDIR:-/tmp}/ac-baseline-routes.XXXXXX")"
echo "Ensayo desechable: $work"
python3 "$TOOL" routes "$DB" --reports "$REPORTS" > "$work/routes.json"
python3 -B - "$DB" "$REPORTS" "$work" "$TOOL" <<'PY'
import importlib.util
import json
import re
import sys
from pathlib import Path

db, reports, work, tool = map(Path, sys.argv[1:])
spec = importlib.util.spec_from_file_location("compatibility", tool)
compat = importlib.util.module_from_spec(spec)
spec.loader.exec_module(compat)
def load(path):
    return json.loads(path.read_text())

plan = load(work / "routes.json")
manifest = load(db / "algocredito_baseline.json")
policy = load(db / "algocredito_baseline_compatibility.json")
target = plan["target"]
if target != manifest["baselineVersion"]:
    raise SystemExit(f"Prepare primero el baseline canónico candidato {target}.")
if plan["histories"]:
    raise SystemExit("El contrato declara rutas de historial completo. Valídelas con upgrade-001-current antes de emitir evidencia.")
registry = db / "algocredito_baseline_fingerprints.json"
fingerprint = {field: manifest[field] for field in ("schemaSha256", "dataSha256")}
if load(registry)["baselines"].get(str(target)) != fingerprint:
    raise SystemExit(f"Falta la huella canónica registrada para {target}.")
policy["target"] = dict(fingerprint, baselineVersion=target)
policy["migrationInventorySha256"] = compat.migration_inventory_digest(db)
origins = set(plan["baselines"])
for version in origins:
    policy["baselines"][str(version)].update(upgrade="PASS", reason="Ruta validada hacia el destino vigente.")
policy["baselines"][str(target)] = {
    "upgrade": "PASS", "reconstruction": "REPRODUCIBLE",
    "reason": "Instalación limpia y repetición verificadas."
}
policy["validationCandidates"] = sorted(set(policy["validationCandidates"]) | origins | {target})
negative_origin = max(int(v) for v in policy["baselines"] if int(v) < min(policy["validationCandidates"]))

def stage(directory, version):
    directory.mkdir()
    for path in db.glob("algocredito_*.sql"):
        match = re.match(r"algocredito_(?:upgrade|preflight|verify)_(\d+)_", path.name)
        if not match or int(match[1]) <= version:
            (directory / path.name).symlink_to(path)
    (directory / registry.name).symlink_to(registry)
    catalog = db / "algocredito_verify_legacy_modes.json"
    (directory / catalog.name).symlink_to(catalog)
    for source in origins | {version, negative_origin}:
        prefix = f"algocredito_baseline_v{source:03d}.backup"
        for folder in [db, *sorted((db / "staged").glob("*"))]:
            if (folder / prefix).is_file():
                for artifact in folder.glob(prefix + "*"):
                    (directory / artifact.name).symlink_to(artifact)
                break
        else:
            raise SystemExit(f"Falta {prefix} para el ensayo. Localice el original con su SHA-256.")

candidate = work / "candidate"
stage(candidate, target)
# A staging manifest uses a provisional policy to run the official migrator.
# The release guard requires the real test output before it will package.
trial_policy = dict(policy, evidence="FIXTURE ONLY")
trial_policy.pop("releaseEvidenceFormat", None)
trial_policy.pop("releaseEvidenceSha256", None)
(candidate / "algocredito_baseline_compatibility.json").write_text(json.dumps(trial_policy))
(candidate / "algocredito_baseline.json").symlink_to(db / "algocredito_baseline.json")
for checkpoint in {applied for _, applied in plan["checkpoints"]}:
    directory = work / f"applied-{checkpoint}"
    stage(directory, checkpoint)
    (directory / "algocredito_baseline.json").symlink_to(db / "archive" / f"algocredito_baseline_v{checkpoint}.json")
    previous = reports / f"baseline-compatibility-policy-v{checkpoint}.json"
    (directory / "algocredito_baseline_compatibility.json").symlink_to(previous)
    if load(previous).get("releaseEvidenceFormat") == 1:
        (directory / "algocredito_baseline_release_evidence.json").symlink_to(previous.parent / Path(load(previous)["evidence"]).name)
(work / "policy.json").write_text(json.dumps(policy))
PY

run_routes() {
  local name="$1" origins="$2" intermediate="${3:-}"
  APP_TEST_DATABASE_DIR="$work/candidate" BASELINE_COMPATIBILITY_SOURCES="$origins" \
    BASELINE_COMPATIBILITY_INTERMEDIATE_DIR="$intermediate" BASELINE_COMPATIBILITY_EVIDENCE="$work/$name.json" \
    bash "$ROOT/deployment/tests/baseline-compatibility.test.sh" > "$work/$name.log" 2>&1 \
    || { tail -30 "$work/$name.log" >&2; exit 1; }
}
origins="$(python3 -c 'import json,sys;print(",".join(map(str,json.load(open(sys.argv[1]))["baselines"])))' "$work/routes.json")"
run_routes direct "$origins"
while read -r source applied; do
  run_routes "origin-$source-applied-$applied" "$source" "$work/applied-$applied"
done < <(python3 -c 'import json,sys; [print(*pair) for pair in json.load(open(sys.argv[1]))["checkpoints"]]' "$work/routes.json")
APP_TEST_DATABASE_DIR="$work/candidate" bash "$ROOT/deployment/tests/migrate-empty-database.test.sh" > "$work/fresh.log" 2>&1 \
  || { tail -30 "$work/fresh.log" >&2; exit 1; }
grep -q 'OK: base vacía restaura baseline' "$work/fresh.log"

python3 -B - "$work" "$TOOL" "$DB" "$REPORTS" <<'PY'
import importlib.util
import json
import sys
from pathlib import Path

work, tool, db, reports = map(Path, sys.argv[1:])
spec = importlib.util.spec_from_file_location("compatibility", tool)
compat = importlib.util.module_from_spec(spec)
spec.loader.exec_module(compat)
candidate = work / "candidate"
manifest, _, registry = compat.context(candidate)
plan = compat.route_plan(db, reports)
policy = compat.load(work / "policy.json")
target = manifest["baselineVersion"]
report_name = f"baseline-compatibility-evidence-v{target}-lineage.json"
policy.update(releaseEvidenceFormat=1, evidence=f"deployment/reports/{report_name}")
rows = compat.load(work / "direct.json")
for origin, applied in plan["checkpoints"]:
    checkpoint = compat.load(work / f"origin-{origin}-applied-{applied}.json")
    assert len(checkpoint) == 1 and checkpoint[0]["source"] == origin
    assert f"baseline {origin} advanced to {applied} with its ledger origin intact" in (
        work / f"origin-{origin}-applied-{applied}.log").read_text()
    rows.append(dict(checkpoint[0], intermediateAppliedSchema=applied))
for row in rows:
    row["idempotent"] = True
    source = registry[str(row["source"])]
    row.update(sourceSchemaSha256=source["schemaSha256"], sourceDataSha256=source["dataSha256"])
evidence = {
    "target": policy["target"], "migrationInventorySha256": compat.migration_inventory_digest(db),
    "freshInstall": "PASS", "baselineUpgrades": rows,
    "logsSha256": {log.name: compat.digest(log) for log in sorted(work.glob("*.log"))},
}
compat.evaluate_evidence(policy, registry, evidence, plan)
out = work / "validated"
out.mkdir()
(out / report_name).write_text(json.dumps(evidence, indent=2, ensure_ascii=False) + "\n")
policy["releaseEvidenceSha256"] = compat.digest(out / report_name)
(out / "algocredito_baseline_compatibility.json").write_text(json.dumps(policy, indent=2, ensure_ascii=False) + "\n")
print(f"Evidencia validada: {out}")
PY
