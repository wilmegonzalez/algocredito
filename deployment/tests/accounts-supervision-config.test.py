from pathlib import Path
import unittest
from jinja2 import Environment,StrictUndefined
ROOT=Path(__file__).resolve().parents[2]
class SupervisionConfig(unittest.TestCase):
    def render(self,name):
        return Environment(undefined=StrictUndefined).from_string((ROOT/'deployment/systemd'/name).read_text()).render(
            app_display_name='AlgoCrédito',app_scripts_root='/opt/algocredito/scripts',app_port=3000,
            app_expected_schema_version=173,app_storage_root='/var/lib/algocredito/files',app_slug='algocredito')
    def test_timer_runs_independently_of_api(self):
        unit=self.render('app-supervision.service.j2');timer=self.render('app-supervision.timer.j2')
        actual='\n'.join(x for x in unit.splitlines() if not x.startswith('#'))
        for directive in ('Requires=','PartOf=','BindsTo='):self.assertNotIn(directive,actual)
        self.assertIn('OnUnitActiveSec=60s',timer);self.assertIn('Unit=algocredito-supervision.service',timer)
        self.assertIn('--expected-schema 173',unit);self.assertIn('http://127.0.0.1:3000',unit)
        self.assertNotIn('DATABASE_URL',unit);self.assertNotIn('Authorization',unit)
    def test_root_owned_code_private_state_and_sandbox(self):
        unit=self.render('app-supervision.service.j2')
        for directive in ('UMask=0077','NoNewPrivileges=true','ProtectSystem=strict','StateDirectoryMode=0700','TimeoutStartSec=20s'):
            self.assertIn(directive,unit)
        tasks=(ROOT/'deployment/ansible/roles/algocredito/tasks/main.yml').read_text()
        self.assertIn('app-supervision.{{ item }}.j2',tasks);self.assertIn('name: "{{ app_slug }}-supervision.timer"',tasks)
    def test_production_gate_requires_worker_signals_not_only_http(self):
        gate=(ROOT/'deployment/scripts/production-readiness.sh').read_text()
        for value in ('is-enabled --quiet "$APP_SLUG-supervision.timer"','accounts-readiness-probe.py','--signal "$OPERATIONAL_SNAPSHOT_PATH"'):
            self.assertIn(value,gate)
if __name__=='__main__':unittest.main()
