#!/usr/bin/env python3
"""Read-only evidence and compatibility check; migrate.sh remains the SQL authority."""
import argparse
import hashlib
import json
from pathlib import Path
import re
import sys


def load(path):
    with path.open(encoding="utf-8") as stream:
        return json.load(stream)


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def migration_inventory_digest(directory):
    files = sorted(path for path in directory.glob("algocredito_*.sql")
                   if re.match(r"algocredito_(upgrade|preflight|verify)_", path.name))
    return hashlib.sha256("".join(f"{path.name}|{digest(path)}\n" for path in files).encode()).hexdigest()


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
    sql_versions = [int(match[1]) for path in directory.glob("algocredito_upgrade_*.sql")
                    if (match := re.match(r"algocredito_upgrade_([0-9]+)", path.name))]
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
        raise ValueError(f"NOT VERIFIED/BLOCKED: {kind} {source} -> {target}; no demonstrated upgrade route")
    print(f"Compatibility PASS: {kind} {source} (applied {applied}) -> {target}")


def inventory(directory):
    manifest, policy, registry = context(directory)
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
    parser.add_argument("mode", choices=("guard", "inventory"))
    parser.add_argument("directory", type=Path)
    parser.add_argument("--kind", choices=("empty", "history", "baseline"))
    parser.add_argument("--source", type=int)
    parser.add_argument("--applied", type=int)
    parser.add_argument("--checksum", default="")
    args = parser.parse_args()
    try:
        if args.mode == "inventory":
            inventory(args.directory)
        else:
            if args.kind is None or args.source is None or args.applied is None:
                parser.error("guard requires --kind, --source and --applied")
            guard(args.directory, args.kind, args.source, args.applied, args.checksum)
    except (OSError, ValueError, KeyError, TypeError) as error:
        print(f"BASELINE COMPATIBILITY: BLOCKED: {error}", file=sys.stderr)
        return 65
    return 0


if __name__ == "__main__":
    sys.exit(main())
