#!/usr/bin/env bash
# Produces a reviewed database candidate in a separate directory. No package or persistent DB.
set -Eeuo pipefail
ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)"
DB="$ROOT/database"
SOURCES="${BASELINE_COMPATIBILITY_SOURCES:-217}"
[[ "$SOURCES" =~ ^[0-9]+(,[0-9]+)*$ ]] || { echo 'Lista de orígenes inválida.' >&2; exit 64; }
[[ ! -e "$DB/algocredito_baseline_v230.backup" ]] || { echo 'Ya existe un original 230. Revísalo antes de generar otro.' >&2; exit 65; }
STAGE="$(mktemp -d /tmp/ac230-release.XXXXXX)"
printf 'Directorio de evidencia: %s\n' "$STAGE"
mkdir "$STAGE/generated" "$STAGE/test-database" "$STAGE/validated"
export PGGSSENCMODE=disable PGCONNECT_TIMEOUT=5
BASELINE_TARGET_VERSION=230 CLEAN_INSTALL_BACKUP_PATH="$STAGE/generated/algocredito_baseline_v230.backup" \
  bash "$ROOT/deployment/scripts/build-baseline-from-history.sh" 2>&1 | tee "$STAGE/build.log"

python3 -B - "$ROOT" "$STAGE" "$SOURCES" <<'PY'
import importlib.util
import json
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
for path in (stage / "generated").iterdir():
    (test / path.name).symlink_to(path)
target = {key: manifest[key] for key in ("baselineVersion", "schemaSha256", "dataSha256")}
if target["baselineVersion"] != 230:
    raise SystemExit("Generador devolvió otro destino.")
fingerprint = {key: target[key] for key in ("schemaSha256", "dataSha256")}
if registry["baselines"].get("230", fingerprint) != fingerprint:
    raise SystemExit("La huella 230 registrada es distinta.")
registry["baselines"]["230"] = fingerprint
(test / "algocredito_baseline_fingerprints.json").write_text(json.dumps(registry, indent=2) + "\n")
# Test authorization only. This directory is never published, never used to create packages
# and is used by the official harnesses solely against their own disposable PostgreSQL.
test_policy = dict(policy, target=target, migrationInventorySha256=compat.migration_inventory_digest(test),
                   historyRoutes={}, freshInstall="PASS", evidence="FIXTURE ONLY — NOT RELEASE EVIDENCE")
test_policy["baselines"] = {
    key: dict(value, upgrade="PASS" if int(key) in sources or key == "230" else "NOT VERIFIED")
    for key, value in policy["baselines"].items()
}
test_policy["baselines"]["230"] = {"upgrade": "PASS", "reconstruction": "REPRODUCIBLE"}
(test / "algocredito_baseline_compatibility.json").write_text(json.dumps(test_policy, indent=2) + "\n")
PY

APP_TEST_DATABASE_DIR="$STAGE/test-database" BASELINE_COMPATIBILITY_SOURCES="$SOURCES" \
  BASELINE_COMPATIBILITY_EVIDENCE="$STAGE/upgrade-results.json" \
  bash "$ROOT/deployment/tests/baseline-compatibility.test.sh" 2>&1 | tee "$STAGE/upgrade.log"
APP_TEST_DATABASE_DIR="$STAGE/test-database" \
  bash "$ROOT/deployment/tests/migrate-empty-database.test.sh" 2>&1 | tee "$STAGE/fresh.log"
grep -q 'PASS: compatibility negatives' "$STAGE/upgrade.log"
grep -Fqx 'OK: base vacía restaura baseline v230 una sola vez y no se confunde con fallo de conexión.' "$STAGE/fresh.log"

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
results = load(stage / "upgrade-results.json")
if {row["source"] for row in results} != sources or len(results) != len(sources) or any(
    row["target"] != 230 or row["kind"] != "baseline" or row["status"] != "PASS"
    or not all(row[field] is True for field in ("dataPreserved", "runtimeNonOwner", "rls")) for row in results
):
    raise SystemExit("Evidencia incompleta o inválida.")
inventory = compat.migration_inventory_digest(root / "database")
if policy["migrationInventorySha256"] != inventory:
    raise SystemExit("El inventario del checkout cambió durante las pruebas.")
for key, entry in policy["baselines"].items():
    entry["upgrade"] = "PASS" if int(key) in sources or key == "230" else "NOT VERIFIED"
    if key == "230":
        entry["reason"] = "Instalación limpia y segunda ejecución sin cambios verificadas."
        continue
    entry["reason"] = ("Upgrade oficial validado con PostgreSQL desechable para 230."
                       if int(key) in sources else "Sin prueba de upgrade hacia 230 en este expediente.")
policy["priorTargetEvidence"] = load(root / "database/algocredito_baseline_compatibility.json")["evidence"]
policy["evidence"] = "deployment/reports/baseline-compatibility-evidence-v230.json"
policy["assessedAt"] = datetime.now(timezone.utc).date().isoformat()
policy["evidenceTests"] = ["build-baseline-from-history.sh", "build-clean-install-backup.sh",
                           "baseline-compatibility.test.sh", "migrate-empty-database.test.sh"]
for name in ("algocredito_baseline.json", "algocredito_baseline_fingerprints.json",
             "algocredito_baseline_v230.backup", "algocredito_baseline_v230.backup.version",
             "algocredito_baseline_v230.backup.sha256"):
    shutil.copy2(test / name, validated / name)
for sql in test.glob("algocredito_*.sql"):
    (validated / sql.name).symlink_to(sql.resolve())
(validated / "algocredito_baseline_compatibility.json").write_text(json.dumps(policy, indent=2, ensure_ascii=False) + "\n")
evidence = {"target": policy["target"], "migrationInventorySha256": inventory,
            "freshInstall": "PASS", "baselineUpgrades": results,
            "logsSha256": {name: hashlib.sha256((stage / name).read_bytes()).hexdigest()
                           for name in ("build.log", "upgrade.log", "fresh.log")}}
(validated / "baseline-compatibility-evidence-v230.json").write_text(json.dumps(evidence, indent=2) + "\n")
PY
python3 "$ROOT/deployment/scripts/lib/baseline-compatibility.py" guard "$STAGE/validated" --kind empty --source 0 --applied 0
(cd "$STAGE/validated" && sha256sum -c algocredito_baseline_v230.backup.sha256)
printf 'Candidato validado: %s/validated\n' "$STAGE"
