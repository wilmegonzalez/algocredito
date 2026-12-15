#!/usr/bin/env python3
"""Metadata simulations only; real PostgreSQL upgrades are tested separately."""
import hashlib
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location('compat', ROOT / 'deployment/scripts/lib/baseline-compatibility.py')
compat = importlib.util.module_from_spec(spec)
spec.loader.exec_module(compat)


class CompatibilityTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.path = Path(self.temp.name)
        self.manifest = json.loads((ROOT / 'database/algocredito_baseline.json').read_text())
        self.version = self.manifest['baselineVersion']
        (self.path/f'algocredito_upgrade_{self.version:03d}_fixture.sql').write_text('SELECT 1;')
        self.fingerprint = {key: self.manifest[key] for key in ('schemaSha256','dataSha256')}
        self.registry = {'baselines': {str(self.version): self.fingerprint}}
        self.policy = {'formatVersion':1,'target':{**self.fingerprint,'baselineVersion':self.version},
                       'migrationInventorySha256': compat.migration_inventory_digest(self.path),
                       'freshInstall':'PASS','historyRoutes':{},
                       'baselines':{str(self.version):{'reconstruction':'REQUIRES ORIGINAL ARTIFACT','upgrade':'PASS'}}}
        self.save()

    def save(self):
        for name, data in [('algocredito_baseline.json',self.manifest),
                           ('algocredito_baseline_fingerprints.json',self.registry),
                           ('algocredito_baseline_compatibility.json',self.policy)]:
            (self.path/name).write_text(json.dumps(data))

    def test_valid_empty_and_baseline_are_readonly(self):
        before={p.name:p.read_bytes() for p in self.path.iterdir()}
        compat.guard(self.path,'empty',0,0,'')
        compat.guard(self.path,'baseline',self.version,self.version,self.fingerprint['schemaSha256'])
        self.assertEqual(before,{p.name:p.read_bytes() for p in self.path.iterdir()})

    def test_unverified_route_is_blocked(self):
        self.policy['baselines'][str(self.version)]['upgrade']='NOT VERIFIED';self.save()
        with self.assertRaisesRegex(ValueError,'NOT VERIFIED/BLOCKED'):
            compat.guard(self.path,'baseline',self.version,self.version,self.fingerprint['schemaSha256'])

    def test_wrong_ledger_fingerprint_is_blocked(self):
        with self.assertRaisesRegex(ValueError,'ledger fingerprint'):
            compat.guard(self.path,'baseline',self.version,self.version,'0'*64)

    def test_future_and_downgrade_are_blocked(self):
        with self.assertRaisesRegex(ValueError,'incompatible source'):
            compat.guard(self.path,'history',self.version+1,self.version+1,'')

    def test_missing_policy_is_blocked(self):
        (self.path/'algocredito_baseline_compatibility.json').unlink()
        with self.assertRaises(FileNotFoundError):compat.context(self.path)

    def test_target_fingerprint_is_bound_to_evidence(self):
        self.manifest['dataSha256']='0'*64;self.save()
        with self.assertRaisesRegex(ValueError,'target dataSha256'):compat.context(self.path)

    def test_registry_fingerprint_is_bound_to_manifest(self):
        self.registry['baselines'][str(self.version)]['schemaSha256']='0'*64;self.save()
        with self.assertRaisesRegex(ValueError,'canonical registry'):compat.context(self.path)

    def test_changed_sql_invalidates_route_evidence(self):
        (self.path/'algocredito_upgrade_fixture.sql').write_text('SELECT 1;')
        with self.assertRaisesRegex(ValueError,'inventory changed'):compat.context(self.path)

    def test_unknown_history_is_not_implicitly_supported(self):
        with self.assertRaisesRegex(ValueError,'NOT VERIFIED/BLOCKED'):
            compat.guard(self.path,'history',self.version,self.version,'')

    def test_unknown_reconstruction_does_not_claim_original_is_unnecessary(self):
        from contextlib import redirect_stdout
        from io import StringIO
        self.policy['baselines'][str(self.version)]['reconstruction']='NOT VERIFIED';self.save()
        output=StringIO()
        with redirect_stdout(output):compat.inventory(self.path)
        row=json.loads(output.getvalue())['baselines'][0]
        self.assertIsNone(row['originalRequired'])
        self.assertEqual(row['supported'],'BLOCKED')

    def test_release_requires_inherited_origins_and_checkpoint_evidence(self):
        reports = self.path / 'reports'
        reports.mkdir()
        (reports / 'baseline-compatibility-policy-v234.json').write_text(json.dumps({
            'target': {'baselineVersion': 234},
            'baselines': {'144': {'upgrade': 'PASS'}, '234': {'upgrade': 'PASS'}},
            'historyRoutes': {}
        }))
        self.policy.update(releaseEvidenceFormat=1, evidence='deployment/reports/evidence.json')
        evidence = {key: self.policy[key] for key in ('target', 'migrationInventorySha256', 'freshInstall')}
        evidence['logsSha256'] = {'test.log': 'f' * 64}
        report = reports / 'evidence.json'
        def save_evidence():
            report.write_text(json.dumps(evidence))
            self.policy['releaseEvidenceSha256'] = compat.digest(report)
            self.save()
        save_evidence()
        with self.assertRaisesRegex(ValueError, 'routes omitted'):
            compat.validate_release(self.path, reports)
        for origin in (144, 234):
            self.registry['baselines'][str(origin)] = self.fingerprint
            self.policy['baselines'][str(origin)] = {'upgrade': 'PASS'}
        self.save()
        with self.assertRaisesRegex(ValueError, 'missing tested baseline routes'):
            compat.validate_release(self.path, reports)
        evidence['baselineUpgrades'] = [
            dict(source=source, target=self.version, kind='baseline', status='PASS',
                 dataPreserved=True, runtimeNonOwner=True, rls=True, idempotent=True,
                 sourceSchemaSha256=self.fingerprint['schemaSha256'], sourceDataSha256=self.fingerprint['dataSha256'])
            for source in (144, 234)]
        save_evidence()
        with self.assertRaisesRegex(ValueError, 'checkpoint'):
            compat.validate_release(self.path, reports)
        evidence['baselineUpgrades'].append(dict(evidence['baselineUpgrades'][0], intermediateAppliedSchema=234))
        save_evidence()
        compat.validate_release(self.path, reports)
        with self.assertRaises(FileNotFoundError):
            compat.validate_release(self.path)
        (self.path / compat.EVIDENCE_NAME).write_bytes(report.read_bytes())
        compat.validate_release(self.path)
        (self.path / compat.EVIDENCE_NAME).write_bytes(report.read_bytes() + b' ')
        with self.assertRaisesRegex(ValueError, 'evidence checksum'):
            compat.validate_release(self.path)
        (self.path / compat.EVIDENCE_NAME).write_bytes(report.read_bytes())
        compat.guard(self.path, 'baseline', 144, 234, self.fingerprint['schemaSha256'])
        with self.assertRaisesRegex(ValueError, 'ledger fingerprint'):
            compat.guard(self.path, 'baseline', 144, 234, '0' * 64)
        self.registry['baselines']['144'] = dict(self.fingerprint, schemaSha256='0' * 64)
        self.save()
        with self.assertRaisesRegex(ValueError, 'source fingerprint differs'):
            compat.validate_release(self.path, reports)
        (self.path / f'algocredito_upgrade_{self.version + 1}_fixture.sql').write_text('SELECT 1;')
        next_plan = compat.route_plan(self.path, reports)
        self.assertEqual(next_plan['target'], self.version + 1)
        self.assertIn(self.version, next_plan['baselines'])
        with self.assertRaisesRegex(ValueError, 'inventory changed'):
            compat.validate_release(self.path, reports)

    def test_present_modified_and_missing_originals(self):
        artifact=f'algocredito_baseline_v{self.version:03d}.backup'
        original=b'synthetic binary checksum fixture, NOT a PostgreSQL baseline'
        self.manifest['sha256']=hashlib.sha256(original).hexdigest();self.save()
        (self.path/artifact).write_bytes(original)
        (self.path/(artifact+'.sha256')).write_text(hashlib.sha256(original).hexdigest()+'  '+artifact+'\n')
        from contextlib import redirect_stdout
        from io import StringIO
        def inventory():
            output=StringIO()
            with redirect_stdout(output):compat.inventory(self.path)
            return json.loads(output.getvalue())['baselines'][0]
        self.assertEqual(inventory()['supported'],'SUPPORTED')
        (self.path/artifact).write_bytes(original+b' changed')
        self.assertFalse(inventory()['originalChecksumVerified'])
        self.assertEqual(inventory()['supported'],'BLOCKED')
        self.policy['baselines'][str(self.version)]['reconstruction']='REPRODUCIBLE';self.save()
        self.assertEqual(inventory()['supported'],'BLOCKED')
        self.policy['baselines'][str(self.version)]['reconstruction']='REQUIRES ORIGINAL ARTIFACT';self.save()
        (self.path/artifact).unlink()
        self.assertFalse(inventory()['artifactAvailable'])
        self.assertEqual(inventory()['supported'],'BLOCKED')


if __name__=='__main__':unittest.main()
