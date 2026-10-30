#!/usr/bin/env python3
"""Contrato local del validador; fixtures de manifiestos, nunca paquetes productivos."""
import copy
import hashlib
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest

ROOT=Path(__file__).resolve().parents[2]
spec=importlib.util.spec_from_file_location('pair',ROOT/'deployment/admin/scripts/verify-release-pair.py')
pair=importlib.util.module_from_spec(spec);spec.loader.exec_module(pair)

class PairTest(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.addCleanup(self.temp.cleanup)
        self.public=Path(self.temp.name)/'public';self.admin=Path(self.temp.name)/'admin'
        self.main={'gitCommit':'a'*40,'gitDirty':False,'version':'1.4.7','schemaVersion':179,'baselineVersion':179,'nodeMajor':24}
        self.panel={'gitCommit':'a'*40,'gitDirty':False,'productVersion':'1.4.7','requiredPrincipalSchema':{'minimum':179,'maximum':179},'nodeMajor':24,'adminSchemaVersion':1,'adminMigrationChecksums':{}}
        self.write()
    def write(self):
        for root,name,data,relative,content in [(self.public,'RELEASE.json',self.main,'database/algocredito_baseline.json',{'baselineVersion':179}),(self.admin,'ADMIN-RELEASE.json',self.panel,'database-admin/manifest.json',{'schemaVersion':1,'files':{}})]:
            target=root/relative;target.parent.mkdir(parents=True,exist_ok=True);target.write_text(json.dumps(content))
            sums=f'{hashlib.sha256(target.read_bytes()).hexdigest()}  {relative}\n'.encode();(root/'SHA256SUMS').write_bytes(sums)
            data['contentSha256']=hashlib.sha256(sums).hexdigest();(root/name).write_text(json.dumps(data))
    def test_compatible(self):self.assertIn('PASS:',pair.verify(self.public,self.admin))
    def test_rejects_mismatches(self):
        for field,value in [('gitCommit','b'*40),('gitDirty',True),('productVersion','1.4.6'),('nodeMajor',22),('requiredPrincipalSchema',{'minimum':178,'maximum':178}),('adminSchemaVersion',2),('adminMigrationChecksums',{'changed':'0'*64})]:
            with self.subTest(field=field):
                original=copy.deepcopy(self.panel);self.panel[field]=value;self.write()
                with self.assertRaises(ValueError):pair.verify(self.public,self.admin)
                self.panel=original
    def test_changed_file(self):
        (self.admin/'database-admin/manifest.json').write_text('{}')
        with self.assertRaises(ValueError):pair.verify(self.public,self.admin)
    def test_rejects_public_schema175_with_same_clean_commit(self):
        self.main['schemaVersion']=175
        self.main['baselineVersion']=175
        self.write()
        with self.assertRaisesRegex(ValueError,'schema principal no es compatible'):
            pair.verify(self.public,self.admin)

if __name__=='__main__':unittest.main()
