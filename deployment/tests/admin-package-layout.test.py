#!/usr/bin/env python3
"""Ejecuta el extractor real con archivos sintéticos; no requiere base ni secretos."""
import hashlib
import io
import os
from pathlib import Path
import subprocess
import sys
import tarfile
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
source = (ROOT / 'deployment/admin/scripts/admin-deploy.sh').read_text()
EXTRACTOR = source.split('import hashlib, os, re, sys, tarfile\n', 1)[1].split('\nPY\n', 1)[0]
EXTRACTOR = 'import hashlib, os, re, sys, tarfile\n' + EXTRACTOR


class PackageLayout(unittest.TestCase):
    def test_legacy_tls_backup_parser(self):
        code = source.split("<<'PYTLS'\n", 1)[1].split('\nPYTLS', 1)[0]
        with tempfile.TemporaryDirectory() as directory:
            site = Path(directory) / 'admin.conf'
            site.write_text('server {\n ssl_certificate "/etc/ssl/admin.crt";\n ssl_certificate_key /etc/ssl/admin.key;\n}\n')
            result = subprocess.run([sys.executable, '-c', code, str(site)], capture_output=True, text=True)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertIn('/etc/ssl/admin.key', result.stdout)
            site.write_text('ssl_certificate /first.crt;\nssl_certificate /other.crt;\nssl_certificate_key /key;\n')
            self.assertNotEqual(subprocess.run([sys.executable, '-c', code, str(site)], capture_output=True).returncode, 0)

    def test_packages_nginx_validator_dependency(self):
        script = (ROOT / 'deployment/admin/scripts/package-admin.sh').read_text()
        block = script.split('for lib in identity.sh ', 1)[1].split('cat > "$STAGE/admin-deploy.sh"', 1)[0]
        block = 'for lib in identity.sh ' + block
        with tempfile.TemporaryDirectory() as directory:
            stage = Path(directory)
            (stage / 'deployment/scripts/lib').mkdir(parents=True)
            result = subprocess.run(['bash', '-euc', block], env={
                **os.environ, 'SOURCE_ROOT': str(ROOT), 'STAGE': directory
            }, capture_output=True, text=True, timeout=10)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual((stage / 'deployment/scripts/platform/validate-nginx-site.sh').read_bytes(),
                             (ROOT / 'deployment/scripts/platform/validate-nginx-site.sh').read_bytes())

    def extract(self, names):
        with tempfile.TemporaryDirectory() as directory:
            archive = Path(directory) / 'algocredito-admin-1.4.8.tar.gz'
            with tarfile.open(archive, 'w:gz') as tar:
                for name in names:
                    info = tarfile.TarInfo(name)
                    info.size = 2
                    tar.addfile(info, io.BytesIO(b'{}'))
            digest = hashlib.sha256(archive.read_bytes()).hexdigest()
            archive.with_name(archive.name + '.sha256').write_text(f'{digest}  {archive.name}\n')
            return subprocess.run([sys.executable, '-c', EXTRACTOR, str(archive), str(Path(directory) / 'out')],
                                  capture_output=True, text=True, timeout=10)

    def test_version_only(self):
        result = self.extract(['algocredito-admin-1.4.8/ADMIN-RELEASE.json'])
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_legacy_identifier(self):
        result = self.extract(['algocredito-admin-1.4.8-admin-644514c3977b/ADMIN-RELEASE.json'])
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_reject_unsafe_or_unexpected(self):
        for names in [['algocredito-admin-1.4.8/../outside'],
                      ['algocredito-admin-1.4.8/ok', 'other/ok'],
                      ['algocredito-admin-1.4.8-arbitrary/ok']]:
            with self.subTest(names=names):
                self.assertNotEqual(self.extract(names).returncode, 0)


if __name__ == '__main__':
    unittest.main()
