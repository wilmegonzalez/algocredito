#!/usr/bin/env python3
"""Contrato de orquestación: funciones reales, efectos sustituidos por recibos temporales."""
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
SOURCE = (ROOT / 'deployment/admin/scripts/admin-deploy.sh').read_text()
INSTALL = 'cmd_install() {' + SOURCE.split('cmd_install() {', 1)[1].split('\ncmd_update() {', 1)[0]
UPDATE = 'cmd_update() {' + SOURCE.split('cmd_update() {', 1)[1].split('\ncmd_rollback() {', 1)[0]


class InstallFlow(unittest.TestCase):
    def run_flow(self, options='', current='', failure=False, action='cmd_install'):
        with tempfile.TemporaryDirectory() as work:
            script = r'''
set -Eeuo pipefail
source "$ROOT/deployment/admin/scripts/lib/admin-network-install.sh"
CONFIGURE_NETWORK=false DEFER_NETWORK=false CREATE_LOCAL_CERT=false
LISTEN_ARGS='' TLS_CERT='' TLS_KEY='' PUBLIC_ORIGIN='' PUBLIC_WEB_URL='' ALLOWED_CIDRS='' SERVER_NAME=''
VPN_VALIDATED=false APPLY=true SKIP_PROVISION=false
ADMIN_NAME=algocredito-admin ADMIN_UNIT=algocredito-admin.service
ADMIN_USER=algocredito-admin ADMIN_GROUP=algocredito-admin
ADMIN_OPT_DIR="$WORK/opt" ADMIN_ETC_DIR="$WORK/etc" ADMIN_STATE_DIR="$WORK/state"
ADMIN_RELEASES_DIR="$WORK/releases" ADMIN_CURRENT_LINK="$WORK/current"
ADMIN_ENV_FILE="$WORK/admin.env" PKG="$WORK/package"
say() { echo "$1" >> "$WORK/trace"; }
admin_fail() { echo "$1" >&2; exit 42; }
load_package() { say package; }
admin_json_field() { echo '1.4.8-admin-aaaaaaaaaaaa'; }
admin_current_release() { echo "$CURRENT"; }
admin_require_root() { :; }
admin_require_confirmation() { :; }
admin_network_options() { CONFIGURE_NETWORK=true; say options; }
preflight() { say preflight; }
ensure_user() { say user; }
create_env_file() { say env; }
provision_db() { say provision; }
migrate_db() { say migrate; }
install_release_files() { RELEASE_DIR="$ADMIN_RELEASES_DIR/1.4.8-admin-aaaaaaaaaaaa"; say release; }
render_unit() { say unit; }
admin_swap_link() { echo "$2" > "$WORK/active"; say activate; }
service() { say "service:$1"; }
health() { say health; }
record() { say "record:$1:$2"; }
cmd_configure_network() { say configure-network; [[ "$FAILURE" != 1 ]] || admin_fail pending; }
'''
            result = subprocess.run(['bash', '-c', script + INSTALL + UPDATE + '\n' + options + '\n' + action],
                                    env={**os.environ, 'ROOT': str(ROOT), 'WORK': work, 'CURRENT': current,
                                         'FAILURE': '1' if failure else '0'},
                                    capture_output=True, text=True, timeout=10)
            trace = (Path(work) / 'trace').read_text().splitlines() if (Path(work) / 'trace').exists() else []
            return result, trace, (Path(work) / 'active').exists()

    def test_full_install_configures_network_after_api_health(self):
        result, trace, active = self.run_flow('CONFIGURE_NETWORK=true; PUBLIC_WEB_URL=https://credito.example.test')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertTrue(active)
        self.assertLess(trace.index('health'), trace.index('configure-network'))
        self.assertIn('record:install:PASS', trace)

    def test_api_only_reports_pending(self):
        result, trace, _ = self.run_flow('DEFER_NETWORK=true')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn('ACCESO PRIVADO PENDIENTE', result.stdout)
        self.assertNotIn('configure-network', trace)

    def test_invalid_public_url_stops_before_provisioning(self):
        result, trace, active = self.run_flow('CONFIGURE_NETWORK=true; PUBLIC_WEB_URL=http://credito.example.test')
        self.assertNotEqual(result.returncode, 0)
        self.assertFalse(active)
        self.assertNotIn('provision', trace)
        self.assertNotIn('migrate', trace)

    def test_network_failure_is_not_install_success(self):
        result, trace, active = self.run_flow('CONFIGURE_NETWORK=true; PUBLIC_WEB_URL=https://credito.example.test', failure=True)
        self.assertNotEqual(result.returncode, 0)
        self.assertTrue(active, 'API instalado queda disponible para retomar la fase de red')
        self.assertNotIn('record:install:PASS', trace)

    def test_resume_does_not_provision_or_migrate(self):
        result, trace, _ = self.run_flow('CONFIGURE_NETWORK=true', current='/opt/algocredito-admin/releases/1.4.8-admin-aaaaaaaaaaaa')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn('configure-network', trace)
        self.assertNotIn('provision', trace)
        self.assertNotIn('migrate', trace)

    def test_upgrade_rejects_network_mutations_before_effects(self):
        for options in ['CONFIGURE_NETWORK=true', 'CREATE_LOCAL_CERT=true', "LISTEN_ARGS=10.32.200.1", "ALLOWED_CIDRS=10.50.0.0/24"]:
            with self.subTest(options=options):
                result, trace, _ = self.run_flow(options, action='cmd_update')
                self.assertNotEqual(result.returncode, 0)
                self.assertEqual(trace, [])


if __name__ == '__main__':
    unittest.main()
