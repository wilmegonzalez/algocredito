#!/usr/bin/env bash
# Produces a reviewed database candidate in a separate directory. No package or persistent DB.
set -Eeuo pipefail
ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)"
DB="$ROOT/database"
SOURCES=144,217
[[ ! -e "$DB/algocredito_baseline_v233.backup" ]] || { echo 'Ya existe un original 233. Revísalo antes de generar otro.' >&2; exit 65; }
STAGE="$(mktemp -d /tmp/ac233-release.XXXXXX)"
printf 'Directorio de evidencia: %s\n' "$STAGE"
mkdir "$STAGE/generated" "$STAGE/test-database" "$STAGE/intermediate" "$STAGE/validated"
export PGGSSENCMODE=disable PGCONNECT_TIMEOUT=5
BASELINE_TARGET_VERSION=233 CLEAN_INSTALL_BACKUP_PATH="$STAGE/generated/algocredito_baseline_v233.backup" \
  bash "$ROOT/deployment/scripts/build-baseline-from-history.sh" 2>&1 | tee "$STAGE/build.log"

python3 -B - "$ROOT" "$STAGE" "$SOURCES" <<'PY'
import importlib.util
import json
import re
import sys
from pathlib import Path

root, stage = map(Path, sys.argv[1:3])
sources = [int(version) for version in sys.argv[3].split(",")]
original = root / "database"
test = stage / "test-database"
load = lambda p: json.loads(p.read_text())
spec = importlib.util.spec_from_file_location("compat", root / "deployment/scripts/lib/baseline-compatibility.py")
compat = importlib.util.module_from_spec(spec)
spec.loader.exec_module(compat)
manifest = load(stage / "generated/algocredito_baseline.json")
registry = load(original / "algocredito_baseline_fingerprints.json")
policy = load(original / "algocredito_baseline_compatibility.json")
if len(set(sources)) != len(sources) or not set(sources) <= set(policy["validationCandidates"]):
    raise SystemExit("Los orígenes deben ser únicos y pertenecer al inventario de validación.")
for path in original.iterdir():
    if path.is_file() and path.name not in ("algocredito_baseline.json", "algocredito_baseline_fingerprints.json",
                                            "algocredito_baseline_compatibility.json"):
        (test / path.name).symlink_to(path)
# Certifica el ledger real 144 con 231 ya aplicado, usando la evidencia
# publicada de 231 y exclusivamente su inventario histórico.
middle = stage / "intermediate"
for path in original.iterdir():
    migration = re.match(r"algocredito_(?:upgrade|preflight|verify)_(\d+)", path.name)
    if path.is_file() and (not migration or int(migration[1]) <= 231):
        (middle / path.name).symlink_to(path)
previous, _, registered = compat.context(middle)
if previous["baselineVersion"] != 231 or compat.digest(middle / previous["artifact"]) != previous["sha256"]:
    raise SystemExit("Hace falta el baseline 231 original y verificado para el paso intermedio.")
compat.guard(middle, "baseline", 144, 144, registered["144"]["schemaSha256"])
for path in (stage / "generated").iterdir():
    (test / path.name).symlink_to(path)
target = {key: manifest[key] for key in ("baselineVersion", "schemaSha256", "dataSha256")}
if target["baselineVersion"] != 233:
    raise SystemExit("Generador devolvió otro destino.")
fingerprint = {key: target[key] for key in ("schemaSha256", "dataSha256")}
if registry["baselines"].get("233", fingerprint) != fingerprint:
    raise SystemExit("La huella 233 registrada es distinta.")
registry["baselines"]["233"] = fingerprint
(test / "algocredito_baseline_fingerprints.json").write_text(json.dumps(registry, indent=2) + "\n")
# Test authorization only. This directory is never published, never used to create packages
# and is used by the official harnesses solely against their own disposable PostgreSQL.
test_policy = dict(policy, target=target, migrationInventorySha256=compat.migration_inventory_digest(test),
                   historyRoutes={}, freshInstall="PASS", evidence="FIXTURE ONLY — NOT RELEASE EVIDENCE")
test_policy["baselines"] = {
    key: dict(value, upgrade="PASS" if int(key) in sources or key == "233" else "NOT VERIFIED")
    for key, value in policy["baselines"].items()
}
test_policy["baselines"]["233"] = {"upgrade": "PASS", "reconstruction": "REPRODUCIBLE"}
(test / "algocredito_baseline_compatibility.json").write_text(json.dumps(test_policy, indent=2) + "\n")
PY

APP_TEST_DATABASE_DIR="$STAGE/test-database" BASELINE_COMPATIBILITY_SOURCES=144 \
  BASELINE_COMPATIBILITY_INTERMEDIATE_DIR="$STAGE/intermediate" \
  BASELINE_COMPATIBILITY_EVIDENCE="$STAGE/upgrade-144.json" \
  bash "$ROOT/deployment/tests/baseline-compatibility.test.sh" 2>&1 | tee "$STAGE/upgrade-144.log"
grep -Fxq 'PASS: original baseline 144 advanced to 231 with its ledger origin intact' "$STAGE/upgrade-144.log"
APP_TEST_DATABASE_DIR="$STAGE/test-database" BASELINE_COMPATIBILITY_SOURCES=217 \
  BASELINE_COMPATIBILITY_EVIDENCE="$STAGE/upgrade-217.json" \
  bash "$ROOT/deployment/tests/baseline-compatibility.test.sh" 2>&1 | tee "$STAGE/upgrade-217.log"
APP_TEST_DATABASE_DIR="$STAGE/test-database" \
  bash "$ROOT/deployment/tests/migrate-empty-database.test.sh" 2>&1 | tee "$STAGE/fresh.log"
for source in 144 217; do
  grep -Fxq 'PASS: compatibility negatives, verified original routes, RLS/runtime and idempotency' \
    "$STAGE/upgrade-$source.log"
done
grep -Fqx 'OK: base vacía restaura baseline v233 una sola vez y no se confunde con fallo de conexión.' "$STAGE/fresh.log"

python3 -B - "$ROOT" "$STAGE" "$SOURCES" <<'PY'
import hashlib
import importlib.util
import json
import shutil
import sys
from datetime import datetime, timezone
from pathlib import Path

root, stage = map(Path, sys.argv[1:3])
sources = {int(version) for version in sys.argv[3].split(",")}
test, validated = stage / "test-database", stage / "validated"
spec = importlib.util.spec_from_file_location("compat", root / "deployment/scripts/lib/baseline-compatibility.py")
compat = importlib.util.module_from_spec(spec)
spec.loader.exec_module(compat)
load = lambda p: json.loads(p.read_text())
policy = load(test / "algocredito_baseline_compatibility.json")
results = [row for source in sorted(sources) for row in load(stage / f"upgrade-{source}.json")]
if {row["source"] for row in results} != sources or len(results) != len(sources) or any(
    row["target"] != 233 or row["kind"] != "baseline" or row["status"] != "PASS"
    or not all(row[field] is True for field in ("dataPreserved", "runtimeNonOwner", "rls")) for row in results
):
    raise SystemExit("Evidencia incompleta o inválida.")
for row in results:
    row["idempotent"] = True
    if row["source"] == 144:
        row["intermediateAppliedSchema"] = 231
inventory = compat.migration_inventory_digest(root / "database")
if policy["migrationInventorySha256"] != inventory:
    raise SystemExit("El inventario del checkout cambió durante las pruebas.")
for key, entry in policy["baselines"].items():
    entry["upgrade"] = "PASS" if int(key) in sources or key == "233" else "NOT VERIFIED"
    if key == "233":
        entry["reason"] = "Instalación limpia y segunda ejecución sin cambios verificadas."
        continue
    entry["reason"] = ("Upgrade oficial validado con PostgreSQL desechable para 233."
                       if int(key) in sources else "Sin prueba de upgrade hacia 233 en este expediente.")
policy["priorTargetEvidence"] = load(root / "database/algocredito_baseline_compatibility.json")["evidence"]
policy["evidence"] = "deployment/reports/baseline-compatibility-evidence-v233.json"
policy["assessedAt"] = datetime.now(timezone.utc).date().isoformat()
policy["evidenceTests"] = ["build-baseline-from-history.sh", "build-clean-install-backup.sh",
                           "baseline-compatibility.test.sh", "migrate-empty-database.test.sh"]
for name in ("algocredito_baseline.json", "algocredito_baseline_fingerprints.json",
             "algocredito_baseline_v233.backup", "algocredito_baseline_v233.backup.version",
             "algocredito_baseline_v233.backup.sha256"):
    shutil.copy2(test / name, validated / name)
for sql in test.glob("algocredito_*.sql"):
    (validated / sql.name).symlink_to(sql.resolve())
(validated / "algocredito_baseline_compatibility.json").write_text(json.dumps(policy, indent=2, ensure_ascii=False) + "\n")
evidence = {"target": policy["target"], "migrationInventorySha256": inventory,
            "freshInstall": "PASS", "baselineUpgrades": results,
            "logsSha256": {name: hashlib.sha256((stage / name).read_bytes()).hexdigest()
                           for name in ("build.log", "upgrade-144.log", "upgrade-217.log", "fresh.log")}}
(validated / "baseline-compatibility-evidence-v233.json").write_text(json.dumps(evidence, indent=2) + "\n")
PY
python3 "$ROOT/deployment/scripts/lib/baseline-compatibility.py" guard "$STAGE/validated" --kind empty --source 0 --applied 0
checksum144="$(python3 -B -c 'import json,sys; print(json.load(open(sys.argv[1]))["baselines"]["144"]["schemaSha256"])' "$STAGE/validated/algocredito_baseline_fingerprints.json")"
python3 "$ROOT/deployment/scripts/lib/baseline-compatibility.py" guard "$STAGE/validated" \
  --kind baseline --source 144 --applied 231 --checksum "$checksum144"
(cd "$STAGE/validated" && sha256sum -c algocredito_baseline_v233.backup.sha256)
printf 'Candidato validado: %s/validated\n' "$STAGE"
