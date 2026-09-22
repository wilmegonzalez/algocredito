#!/usr/bin/env python3
"""Inventario reproducible de marca. No modifica archivos."""
from __future__ import annotations

import argparse
import os
import re
import sys
from pathlib import Path

PATTERN = re.compile(r"PrestaFlow|prestaflow|PRESTAFLOW")
SKIP_DIRS = {"node_modules", "dist", ".angular", "coverage", ".git", "var"}
SKIP_FILES = {
    "deployment/scripts/audit-rebranding.py",
    "deployment/REBRANDING.md",
    "deployment/tests/rebranding-contract.test.sh",
}
ROOTS = (
    "AGENTS.md",
    "deployment",
    "outputs/algocredito-backend",
    "outputs/algocredito-frontend",
    "outputs/algocredito-database",
)


def source_files(root: Path):
    for item in ROOTS:
        candidate = root / item
        if candidate.is_file():
            yield candidate
            continue
        for current, directories, files in os.walk(candidate):
            directories[:] = [name for name in directories if name not in SKIP_DIRS]
            for name in files:
                path = Path(current) / name
                relative = path.relative_to(root).as_posix()
                if relative in SKIP_FILES or path.suffix in {".map", ".png", ".jpg", ".pdf"}:
                    continue
                yield path


def classify(relative: str, line: str, match: str):
    """Clasifica una aparición del nombre anterior.

    El renombrado a AlgoCredito está hecho. Lo que este auditor vigila ahora
    es que no vuelva a colarse el nombre viejo, salvo donde nombrarlo ES el
    trabajo: detectar una instalación heredada, reproducir un documento ya
    firmado, o conservar el texto exacto de una migración ya aplicada.
    """
    lower = line.lower()

    # Contratos con el pasado. Cambiar cualquiera de estos rompe algo real:
    # una instalación antigua deja de poder actualizarse, un PDF firmado deja
    # de verificar, o una migración aplicada cambia de huella y detiene el
    # despliegue.
    contrato_historico = (
        # Detección de instalaciones anteriores al cambio de nombre.
        relative.endswith("scripts/lib/identity.sh")
        # El texto de las migraciones ya aplicadas está sellado por checksum.
        or re.search(r"algocredito_(upgrade|preflight|verify)_0\d\d", relative)
        # Valor por defecto de contratos emitidos antes del cambio de marca.
        or relative.endswith("contracts/contract-pdf.service.ts")
        # El nombre anterior sigue reservado como nombre de usuario: la
        # restricción de la base que lo prohíbe está sellada por checksum y
        # no se puede reescribir. Ver la migración 095.
        or relative.endswith("src/shared/identity.ts")
        or "normalizeLegacyDisplayName" in line
        or "'PrestaFlow'" in line and "applicationName" in line
        # Pruebas que comprueban precisamente esa compatibilidad.
        or relative.startswith("deployment/tests/")
        or "/test/" in relative
        or relative.endswith(".spec.ts")
        # Documentación que narra el cambio de nombre.
        or "nombre anterior" in lower
        or "heredad" in lower
        or "compatibilidad" in lower
        or relative.endswith("REBRANDING.md")
    )
    if contrato_historico:
        return "C", "conservar; contrato histórico o dato compatible", "alto"
    if match in {"PrestaFlow", "PRESTAFLOW"}:
        return "A", "reemplazar por APP_DISPLAY_NAME", "bajo"
    return "B", "derivar de APP_SLUG", "alto"


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--root", type=Path, default=Path(__file__).resolve().parents[2])
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()
    root = args.root.resolve()
    findings = []
    for path in sorted(source_files(root)):
        relative = path.relative_to(root).as_posix()
        try:
            text = path.read_text(encoding="utf-8")
        except (UnicodeDecodeError, OSError):
            continue
        for line_number, line in enumerate(text.splitlines(), 1):
            for found in PATTERN.finditer(line):
                category, decision, risk = classify(relative, line, found.group(0))
                findings.append((relative, line_number, found.start() + 1,
                                 found.group(0), category, decision, risk))

    print("archivo\tlinea\tcolumna\tocurrencia\tcategoria\tdecision\triesgo")
    for finding in findings:
        print("\t".join(map(str, finding)))
    counts = {category: 0 for category in "ABCD"}
    for finding in findings:
        counts[finding[4]] += 1
    print(
        f"RESUMEN\tA={counts['A']}\tB={counts['B']}\tC={counts['C']}\tD={counts['D']}",
        file=sys.stderr,
    )
    if args.check and (counts["A"] or counts["B"]):
        print("Marca literal nueva encontrada en categoría A/B.", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
