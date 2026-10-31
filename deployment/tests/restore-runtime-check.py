"""Delegate to real pg_restore, verify its actual result before --test seals it.

Only installed as a temporary PATH wrapper by backup-restore-runtime.test.sh.
No fabricated CLI responses and no production test hooks.
"""
import json
import os
from pathlib import Path
import subprocess
import sys
from urllib.parse import urlparse

work = Path(os.environ['OPS_RESTORE_WORK'])
root = Path(os.environ['OPS_RESTORE_ROOT'])
port = os.environ['OPS_RESTORE_PORT']
expected_schema = json.loads((root / 'database/algocredito_baseline.json').read_text())['baselineVersion']
assert str(work).startswith('/tmp/algocredito-restore-runtime.')


def sql(url, query):
    return subprocess.check_output(['psql', url, '-X', '-v', 'ON_ERROR_STOP=1', '-Atqc', query], text=True).strip()


inventory = """SET app.tenant_id='00000000-0000-4000-8000-000000000001';
SELECT json_build_object(
'schema',(SELECT max(version) FROM schema_migrations),
'tables',(SELECT count(*) FROM pg_tables WHERE schemaname='public'),
'constraints',(SELECT md5(string_agg(conrelid::regclass::text||':'||conname||':'||pg_get_constraintdef(oid)||':'||convalidated::text,'|' ORDER BY conrelid::regclass::text,conname)) FROM pg_constraint WHERE connamespace='public'::regnamespace),
'unvalidated',(SELECT coalesce(json_agg(conname ORDER BY conname),'[]'::json) FROM pg_constraint WHERE connamespace='public'::regnamespace AND NOT convalidated),
'rls',(SELECT md5(string_agg(relname||':'||relrowsecurity::text||':'||relforcerowsecurity::text,'|' ORDER BY relname)) FROM pg_class WHERE relnamespace='public'::regnamespace AND relkind IN ('r','p')),
'policies',(SELECT md5(string_agg(tablename||':'||policyname||':'||coalesce(qual,'')||':'||coalesce(with_check,''),'|' ORDER BY tablename,policyname)) FROM pg_policies WHERE schemaname='public'),
'sequences',(SELECT count(*) FROM pg_sequences WHERE schemaname='public'),
'sequenceState',(SELECT md5(string_agg(sequencename||':'||coalesce(last_value::text,'NULL'),'|' ORDER BY sequencename)) FROM pg_sequences WHERE schemaname='public'),
'organizations',(SELECT count(*) FROM organizations),
'branches',(SELECT count(*) FROM branches),
'plans',(SELECT count(*) FROM plans))"""

if sys.argv[1] == '--snapshot':
    url = sys.argv[2]
    assert urlparse(url).hostname == '127.0.0.1'
    (work / 'expected.json').write_text(sql(url, inventory))
    sys.exit(0)

args = sys.argv[1:]
result = subprocess.run([os.environ['OPS_REAL_PG_RESTORE'], *args])
if result.returncode or '--list' in args:
    sys.exit(result.returncode)
target = next(arg.split('=', 1)[1] for arg in args if arg.startswith('--dbname='))
parsed = urlparse(target)
assert parsed.hostname == '127.0.0.1' and str(parsed.port) == port
assert parsed.path.startswith('/algocredito_restore_test_')
actual = json.loads(sql(target, inventory))
assert actual == json.loads((work / 'expected.json').read_text()), (actual, 'restore differs from source')
assert actual['schema'] == expected_schema and actual['tables'] > 100 and actual['plans'] >= 5
critical = "SELECT count(*) FROM pg_tables WHERE schemaname='public' AND tablename IN ('organizations','users','memberships','branches','clients','loans','payments','subscriptions','audit_logs','accounting_events')"
assert sql(target, critical) == '10'
# Existing baseline intentionally preserves this v026 NOT VALID foreign key.
# Do not mutate an immutable migration or pretend every constraint was validated.
assert actual['unvalidated'] == ['loans_workout_fk'], actual['unvalidated']
assert sql(target, "SELECT count(*) FROM loans l LEFT JOIN loan_workouts w ON w.tenant_id=l.tenant_id AND w.id=l.workout_id WHERE l.workout_id IS NOT NULL AND w.id IS NULL") == '0'
# Un verify histórico que inserta fixtures propios puede requerir el modelo
# de su época (026 antecede policy_version_id NOT NULL). La equivalencia del
# catálogo/constraints/RLS se verifica arriba; aquí se ejecuta el verify del
# schema restaurado y se conserva la prueba previa del plan interno.
# Orden oficial (restore.sh): restaurar sin privilegios, reponer los privilegios
# canónicos y solo entonces verificar; antes, PUBLIC conserva EXECUTE por omisión.
assert sql(target, "SELECT count(*) FROM pg_tables WHERE schemaname='public' AND tableowner <> 'restore_tester'") == '0'
subprocess.run(['psql', target, '-Xq', '-v', 'ON_ERROR_STOP=1', '-v', 'app_role=restore_runtime',
                '-f', str(root / 'deployment/scripts/lib/runtime-privileges.sql')], check=True, stdout=subprocess.DEVNULL)
subprocess.run(['psql', target, '-Xq', '-v', 'ON_ERROR_STOP=1', '-v', 'app_role=restore_runtime',
                '-f', str(root / 'deployment/scripts/lib/effective-privileges-check.sql')], check=True, stdout=subprocess.DEVNULL)
current_verifiers = sorted((root / 'database').glob(f'algocredito_verify_{expected_schema:03d}_*.sql'))
assert len(current_verifiers) == 1, current_verifiers
verifiers = {root / 'database/algocredito_verify_145_internal_full_plan.sql', *current_verifiers}
for verifier in sorted(verifiers):
    subprocess.run(['psql', target, '-Xq', '-v', 'ON_ERROR_STOP=1',
                    '-f', str(verifier)], check=True, stdout=subprocess.DEVNULL)
runtime = f'postgresql://restore_runtime@127.0.0.1:{port}{parsed.path}'
assert sql(runtime, "SELECT rolsuper::int||'|'||rolbypassrls::int||'|'||rolcreatedb::int||'|'||rolcreaterole::int FROM pg_roles WHERE rolname=current_user") == '0|0|0|0'
assert sql(runtime, 'SELECT count(*) FROM branches') == '0'
assert actual['organizations'] == 1 and actual['branches'] >= 1
visible = sql(runtime, "BEGIN; SELECT set_config('app.tenant_id','00000000-0000-4000-8000-000000000001',true); SELECT count(*) FROM branches; ROLLBACK").splitlines()[-1]
assert visible == str(actual['branches']), (visible, actual['branches'])
assert sql(runtime, "BEGIN; SELECT set_config('app.tenant_id','00000000-0000-4000-8000-000000000002',true); SELECT count(*) FROM branches; ROLLBACK").splitlines()[-1] == '0'
assert sql(runtime, 'SELECT max(version) FROM schema_migrations') == str(expected_schema)
assert sql(runtime, "SELECT count(*) FROM pg_sequences WHERE schemaname='public' AND NOT (has_sequence_privilege(format('%I.%I',schemaname,sequencename),'USAGE') AND has_sequence_privilege(format('%I.%I',schemaname,sequencename),'SELECT'))") == '0'
actual['runtimeConnected'] = True
(work / 'verified.json').write_text(json.dumps(actual))
print('PASS real restored database verified before official restoreTestedAt seal', file=sys.stderr)
