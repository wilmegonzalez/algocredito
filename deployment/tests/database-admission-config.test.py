"""Render only the admission fragment with the project's existing Jinja environment."""
from pathlib import Path
import unittest
from jinja2 import Environment, StrictUndefined

ROOT = Path(__file__).resolve().parents[2]
FRAGMENT = '\n'.join(line for line in (ROOT/'deployment/env/app.env.j2').read_text().splitlines()
                     if line.startswith('DB_ADMISSION_'))

class AdmissionConfig(unittest.TestCase):
    def render(self, **values):
        text = Environment(undefined=StrictUndefined).from_string(FRAGMENT).render(app_db_pool_max=20, **values)
        return dict(line.split('=', 1) for line in text.splitlines())

    def test_default_remains_opt_in_and_bounded(self):
        values = self.render()
        self.assertEqual(values['DB_ADMISSION_ENABLED'], 'false')
        self.assertEqual(values['DB_ADMISSION_MAX_ACTIVE'], '20')
        self.assertEqual(values['DB_ADMISSION_MAX_QUEUED'], '128')

    def test_boolean_and_string_false_never_enable_admission(self):
        for value in (False, 'false', 'False'):
            self.assertEqual(self.render(app_db_admission_enabled=value)['DB_ADMISSION_ENABLED'], 'false')
        self.assertEqual(self.render(app_db_admission_enabled=True)['DB_ADMISSION_ENABLED'], 'true')

    def test_explicit_zero_queue_and_tuning_are_preserved(self):
        values = self.render(app_db_admission_max_queued=0, app_db_admission_max_active=16)
        self.assertEqual(values['DB_ADMISSION_MAX_QUEUED'], '0')
        self.assertEqual(values['DB_ADMISSION_MAX_ACTIVE'], '16')

if __name__ == '__main__':
    unittest.main()
