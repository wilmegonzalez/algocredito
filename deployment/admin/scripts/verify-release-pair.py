#!/usr/bin/env python3
"""Compatibilidad del par extraído. No sustituye SHA-256 de descarga ni firmas del paquete."""
import argparse
import hashlib
import json
from pathlib import Path
import re


def verify(public: Path, admin: Path):
    def sealed(root, name):
        data = json.loads((root / name).read_text())
        sums = (root / 'SHA256SUMS').read_bytes()
        if hashlib.sha256(sums).hexdigest() != data.get('contentSha256'):
            raise ValueError(f'{name}: manifiesto/huella de contenido no coinciden')
        for line in sums.decode().splitlines():
            digest, relative = line.split('  ', 1)
            target = root / relative
            if Path(relative).is_absolute() or '..' in Path(relative).parts or target.is_symlink() or not target.resolve().is_relative_to(root.resolve()):
                raise ValueError('Ruta de paquete insegura')
            if not target.is_file() or hashlib.sha256(target.read_bytes()).hexdigest() != digest:
                raise ValueError(f'Archivo no íntegro: {relative}')
        if data.get('gitDirty') is not False or not re.fullmatch(r'[0-9a-f]{40}', str(data.get('gitCommit', ''))):
            raise ValueError(f'{name}: se exige una revisión Git limpia y verificable')
        return data
    public_release = sealed(public, 'RELEASE.json')
    admin_release = sealed(admin, 'ADMIN-RELEASE.json')
    if public_release['gitCommit'] != admin_release['gitCommit']:
        raise ValueError('Público y Admin provienen de revisiones diferentes')
    if public_release.get('version') != admin_release.get('productVersion'):
        raise ValueError('Las versiones del producto no coinciden')
    bounds = admin_release.get('requiredPrincipalSchema', {})
    schema = public_release.get('schemaVersion')
    if not isinstance(schema, int) or not bounds.get('minimum', 0) <= schema <= bounds.get('maximum', -1):
        raise ValueError('El schema principal no es compatible con Admin')
    if public_release.get('nodeMajor') != admin_release.get('nodeMajor'):
        raise ValueError('Los paquetes exigen versiones Node diferentes')
    manifest = json.loads((admin / 'database-admin/manifest.json').read_text())
    if manifest.get('schemaVersion') != admin_release.get('adminSchemaVersion') or manifest.get('files') != admin_release.get('adminMigrationChecksums'):
        raise ValueError('Schema/checksums administrativos incoherentes')
    baseline = json.loads((public / 'database/algocredito_baseline.json').read_text())
    if baseline.get('baselineVersion') != schema or public_release.get('baselineVersion') != schema:
        raise ValueError('Baseline y schema principal no coinciden')
    return f'PASS: par compatible; producto {public_release["version"]}, principal{schema}/Admin{manifest["schemaVersion"]}, revisión {public_release["gitCommit"]}'


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('public', type=Path)
    parser.add_argument('admin', type=Path)
    args = parser.parse_args()
    try:
        print(verify(args.public, args.admin))
    except (ValueError, KeyError, OSError, TypeError) as error:
        parser.exit(1, f'BLOCKED: {error}\n')
