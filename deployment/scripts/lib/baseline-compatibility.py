#!/usr/bin/env python3
"""Read-only evidence and compatibility check; migrate.sh remains the SQL authority."""
import argparse
import hashlib
import json
from pathlib import Path
import re
import sys


EVIDENCE_NAME = "algocredito_baseline_release_evidence.json"
# 234 is the oldest released destination in the supported upgrade window.
# Later archived policies extend this window's inventory automatically.
FIRST_SUPPORTED_RELEASE_SCHEMA = 234


def load(path):
    with path.open(encoding="utf-8") as stream:
        return json.load(stream)


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def migration_inventory_digest(directory):
    files = sorted(path for path in directory.glob("algocredito_*.sql")
                   if re.match(r"algocredito_(upgrade|preflight|verify)_", path.name))
    return hashlib.sha256("".join(f"{path.name}|{digest(path)}\n" for path in files).encode()).hexdigest()


def upgrade_versions(directory):
    return [int(match[1]) for path in directory.glob("algocredito_upgrade_*.sql")
            if (match := re.match(r"algocredito_upgrade_([0-9]+)", path.name))]


def context(directory):
    manifest = load(directory / "algocredito_baseline.json")
    policy = load(directory / "algocredito_baseline_compatibility.json")
    registry = load(directory / "algocredito_baseline_fingerprints.json")["baselines"]
    if policy.get("formatVersion") != 1:
        raise ValueError("unsupported compatibility format")
    if policy.get("migrationInventorySha256") != migration_inventory_digest(directory):
        raise ValueError("stale compatibility evidence: migration/preflight/verify inventory changed")
    target = policy.get("target", {})
    for key in ("baselineVersion", "schemaSha256", "dataSha256"):
        if target.get(key) != manifest.get(key):
            raise ValueError(f"stale compatibility evidence: target {key} differs from manifest")
    version = manifest["baselineVersion"]
    sql_versions = upgrade_versions(directory)
    if not sql_versions or max(sql_versions) != version:
        raise ValueError("target does not match latest available migration")
    if type(version) is not int or version < 1:
        raise ValueError("invalid target version")
    for key in ("schemaSha256", "dataSha256"):
        if not re.fullmatch(r"[a-f0-9]{64}", str(manifest.get(key, ""))):
            raise ValueError(f"invalid target {key}")
    if registry.get(str(version)) != {key: manifest[key] for key in ("schemaSha256", "dataSha256")}:
        raise ValueError("target fingerprint differs from canonical registry")
    return manifest, policy, registry


def guard(directory, kind, source, applied, checksum):
    manifest, policy, registry = context(directory)
    if policy.get("releaseEvidenceFormat") == 1:
        evaluate_evidence(policy, registry, load_release_evidence(policy, runtime_evidence(directory, policy)))
    target = manifest["baselineVersion"]
    if source < 0 or applied < source or applied > target:
        raise ValueError("incompatible source/target range; downgrade is not supported")
    if kind == "empty":
        allowed = source == applied == 0 and policy.get("freshInstall") == "PASS"
    elif kind == "history":
        allowed = source == applied and policy.get("historyRoutes", {}).get(str(source)) == "PASS"
    else:
        registered = registry.get(str(source), {})
        if not checksum or checksum != registered.get("schemaSha256"):
            raise ValueError("baseline ledger fingerprint does not match canonical source")
        allowed = policy.get("baselines", {}).get(str(source), {}).get("upgrade") == "PASS"
    if not allowed:
        raise ValueError(f"NOT VERIFIED/BLOCKED: {kind} {source} (applied {applied}) -> {target}; no demonstrated upgrade route")
    print(f"Compatibility PASS: {kind} {source} (applied {applied}) -> {target}")


def supported_baselines(policy):
    return {int(version) for version, entry in policy["baselines"].items() if entry["upgrade"] == "PASS"}


def source_report(policy, reports):
    reference = Path(policy["evidence"])
    if reference.parent != Path("deployment/reports") or reference.suffix != ".json":
        raise ValueError("invalid release evidence reference")
    return reports / reference.name


def runtime_evidence(directory, policy):
    packaged = directory / EVIDENCE_NAME
    return packaged if packaged.exists() else source_report(policy, directory.parent / "deployment/reports")


def load_release_evidence(policy, path):
    if policy.get("releaseEvidenceSha256") != digest(path):
        raise ValueError("release evidence checksum differs from policy")
    return load(path)


def route_plan(directory, reports):
    policy = load(directory / "algocredito_baseline_compatibility.json")
    target = max(upgrade_versions(directory))
    registry = load(directory / "algocredito_baseline_fingerprints.json")["baselines"]
    baselines = supported_baselines(policy) | {
        int(version) for version in registry if FIRST_SUPPORTED_RELEASE_SCHEMA <= int(version) < target
    }
    histories = {int(version) for version, status in policy["historyRoutes"].items() if status == "PASS"}
    archived = {}
    for path in reports.glob("baseline-compatibility-policy-v*.json"):
        version = int(path.stem.rsplit("-v", 1)[1])
        if FIRST_SUPPORTED_RELEASE_SCHEMA <= version < target:
            previous = load(path)
            if previous["target"]["baselineVersion"] != version:
                raise ValueError(f"archived policy version mismatch: {path.name}")
            archived[version] = previous
            baselines |= supported_baselines(previous) | {version}
            histories |= {int(v) for v, status in previous["historyRoutes"].items() if status == "PASS"}
    if target > FIRST_SUPPORTED_RELEASE_SCHEMA and FIRST_SUPPORTED_RELEASE_SCHEMA not in archived:
        raise ValueError("missing supported predecessor policy for schema 234")
    # Rehearse the upgrades that originated the installed 234 ledgers as well
    # as the direct paths. An origin may be much older than the applied schema.
    checkpoints = sorted((source, FIRST_SUPPORTED_RELEASE_SCHEMA)
                         for source in supported_baselines(archived[FIRST_SUPPORTED_RELEASE_SCHEMA])
                         if source < FIRST_SUPPORTED_RELEASE_SCHEMA) if archived else []
    return {"target": target, "baselines": sorted(baselines - {target}),
            "histories": sorted(histories), "checkpoints": checkpoints}


def evaluate_evidence(policy, registry, evidence, plan=None):
    if any(evidence.get(key) != policy.get(key) for key in ("target", "migrationInventorySha256")):
        raise ValueError("release evidence target or SQL inventory does not match policy")
    if evidence.get("freshInstall") != "PASS" or policy.get("freshInstall") != "PASS":
        raise ValueError("missing fresh-install evidence")
    hashes = evidence.get("logsSha256", {})
    if not hashes or not all(re.fullmatch(r"[0-9a-f]{64}", str(value)) for value in hashes.values()):
        raise ValueError("missing or invalid test log fingerprints")
    target = policy["target"]["baselineVersion"]
    declared = {"baseline": supported_baselines(policy) - {target},
                "history": {int(v) for v, status in policy["historyRoutes"].items() if status == "PASS"}}
    tested = {"baseline": set(), "history": set()}
    checkpoints = set()
    for key, kind in (("baselineUpgrades", "baseline"), ("historyUpgrades", "history")):
        for row in evidence.get(key, []):
            origin = row["source"]
            if (type(origin) is not int or not 0 < origin < target or row["target"] != target or row["kind"] != kind
                    or row["status"] != "PASS" or origin not in declared[kind]
                    or not all(row.get(field) is True for field in
                               ("dataPreserved", "runtimeNonOwner", "rls", "idempotent"))):
                raise ValueError(f"invalid release evidence for {kind} {origin}")
            if kind == "baseline":
                fingerprint = registry.get(str(origin), {})
                for recorded, canonical in (("sourceSchemaSha256", "schemaSha256"),
                                            ("sourceDataSha256", "dataSha256")):
                    value = row.get(recorded)
                    if not re.fullmatch(r"[0-9a-f]{64}", str(value)) or value != fingerprint.get(canonical):
                        raise ValueError(f"source fingerprint differs from evidence for baseline {origin}")
            applied = row.get("intermediateAppliedSchema")
            if applied is not None:
                pair = (origin, applied)
                if kind != "baseline" or type(applied) is not int or not origin < applied < target or pair in checkpoints:
                    raise ValueError(f"invalid or duplicate checkpoint evidence: {pair}")
                checkpoints.add(pair)
            else:
                if origin in tested[kind]:
                    raise ValueError(f"duplicate release evidence for {kind} {origin}")
                tested[kind].add(origin)
    for kind, origins in declared.items():
        if plan:
            required = set(plan["baselines" if kind == "baseline" else "histories"])
            if required - origins:
                raise ValueError(f"supported {kind} routes omitted from policy: {sorted(required - origins)}")
        if origins - tested[kind]:
            raise ValueError(f"missing tested {kind} routes: {sorted(origins - tested[kind])}")
    if plan and (missing := set(plan["checkpoints"]) - checkpoints):
        raise ValueError(f"missing tested baseline/applied checkpoints: {sorted(missing)}")


def validate_release(directory, reports=None):
    _, policy, registry = context(directory)
    if policy.get("releaseEvidenceFormat") != 1:
        raise ValueError("release policy does not require route evidence")
    evidence = source_report(policy, reports) if reports else directory / EVIDENCE_NAME
    evaluate_evidence(policy, registry, load_release_evidence(policy, evidence),
                      route_plan(directory, reports) if reports else None)


def inventory(directory):
    manifest, policy, registry = context(directory)
    if policy.get("releaseEvidenceFormat") == 1:
        evaluate_evidence(policy, registry, load_release_evidence(policy, runtime_evidence(directory, policy)))
    versions = set(map(int, registry))
    for path in directory.glob("algocredito_baseline_v*.backup.version"):
        match = re.fullmatch(r"algocredito_baseline_v([0-9]+)\.backup\.version", path.name)
        if match:
            versions.add(int(match[1]))
    rows = []
    for version in sorted(versions):
        artifact = f"algocredito_baseline_v{version:03d}.backup"
        path = directory / artifact
        checksum_path = directory / (artifact + ".sha256")
        available = path.is_file()
        expected = manifest.get("sha256") if version == manifest["baselineVersion"] else None
        if checksum_path.is_file():
            fields = checksum_path.read_text().split()
            if len(fields) == 2 and re.fullmatch(r"[a-f0-9]{64}", fields[0]) and fields[1].lstrip("*") == artifact:
                expected = fields[0]
        original = available and expected is not None and digest(path) == expected
        entry = policy.get("baselines", {}).get(str(version), {})
        reconstruction = entry.get("reconstruction", "NOT VERIFIED")
        upgrade = entry.get("upgrade", "NOT VERIFIED")
        registered = registry.get(str(version))
        usable = original if available else reconstruction == "REPRODUCIBLE"
        rows.append({"schema": version, "baseline": artifact,
                     "reproducible": reconstruction,
                     "originalRequired": (True if reconstruction == "REQUIRES ORIGINAL ARTIFACT"
                                          else False if reconstruction == "REPRODUCIBLE" else None),
                     "artifactAvailable": available, "originalChecksumVerified": original,
                     "canonicalFingerprintAvailable": registered is not None,
                     "upgradeTested": upgrade, "target": manifest["baselineVersion"],
                     "supported": "SUPPORTED" if usable and registered and upgrade == "PASS" else "BLOCKED",
                     "reason": entry.get("reason", "No semantic/upgrade evidence for this baseline"),
                     "limitation": "Artifact restoration requires verified original or validated reconstruction; existing installations use canonical ledger identity, not an archived dump"})
    print(json.dumps({"formatVersion": 1, "target": policy["target"], "baselines": rows,
                      "historyRoutes": policy.get("historyRoutes", {}), "freshInstall": policy.get("freshInstall")}, indent=2))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=("guard", "inventory", "routes", "release"))
    parser.add_argument("directory", type=Path)
    parser.add_argument("--kind", choices=("empty", "history", "baseline"))
    parser.add_argument("--source", type=int)
    parser.add_argument("--applied", type=int)
    parser.add_argument("--checksum", default="")
    parser.add_argument("--reports", type=Path)
    args = parser.parse_args()
    try:
        if args.mode == "inventory":
            inventory(args.directory)
        elif args.mode == "routes":
            if args.reports is None:
                parser.error("routes requires --reports")
            print(json.dumps(route_plan(args.directory, args.reports), indent=2))
        elif args.mode == "release":
            validate_release(args.directory, args.reports)
            print("Compatibility PASS: release evidence and upgrade routes")
        else:
            if args.kind is None or args.source is None or args.applied is None:
                parser.error("guard requires --kind, --source and --applied")
            guard(args.directory, args.kind, args.source, args.applied, args.checksum)
    except (OSError, ValueError, KeyError, TypeError, AttributeError) as error:
        print(f"BASELINE COMPATIBILITY: BLOCKED: {error}", file=sys.stderr)
        return 65
    return 0


if __name__ == "__main__":
    sys.exit(main())
