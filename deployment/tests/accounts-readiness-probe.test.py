import importlib.util
import json
import threading
import unittest
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

spec=importlib.util.spec_from_file_location('probe',Path(__file__).parents[1]/'tools/accounts-readiness-probe.py')
probe=importlib.util.module_from_spec(spec);spec.loader.exec_module(probe)
class Tests(unittest.TestCase):
    def test_local_ready_wrong_schema_and_process_down(self):
        class Handler(BaseHTTPRequestHandler):
            def do_GET(self):
                self.send_response(200);self.end_headers();self.wfile.write(json.dumps({'status':'ready','schemaVersion':173,'expectedSchemaVersion':173}).encode())
            def log_message(self,*args):pass
        server=HTTPServer(('127.0.0.1',0),Handler);thread=threading.Thread(target=server.serve_forever);thread.start()
        url=f'http://127.0.0.1:{server.server_port}/api/health/readiness'
        try:
            self.assertEqual(probe.probe(url,173)['status'],'UP')
            self.assertEqual(probe.probe(url,174)['status'],'DOWN')
        finally:server.shutdown();server.server_close();thread.join()
        self.assertEqual(probe.probe(url,173,0.1)['status'],'DOWN')
    def test_no_credentials_plaintext_remote_or_secret_output(self):
        for url in ('http://user:secret@localhost:3000','http://example.test','https://example.test/?token=secret'):
            result=probe.probe(url,173);self.assertEqual(result['reason'],'INVALID_TARGET');self.assertNotIn('secret',json.dumps(result))

class SupervisionTests(unittest.TestCase):
    def signal(self):
        from datetime import datetime, timezone
        now=datetime.now(timezone.utc).isoformat()
        return {'format':1,'expectedSchema':173,'capturedAt':now,
                'workers':[{'name':name,'lastSuccessfulRunAt':now,'issues':0,'consecutiveFailures':0}
                  for name in ('account-operations-expiry','account-autodebit','account-interest','alert-monitor')],
                'pool':{'waiting':0,'admissionQueued':0},'business':{'collectionError':False,'totalTenants':1,'checkedTenants':1,
                  'oldestCheckAt':now,'pendingDebits':0,'interestBacklog':0,'technicalAlerts':0,'reconciliationFailures':0}}
    def test_healthy_and_worker_missing_despite_healthy_api(self):
        s=self.signal();self.assertEqual(probe.supervise(s,173)[0],[])
        s['workers'].pop();self.assertIn('WORKER_MISSING',probe.supervise(s,173)[0])
    def test_stalled_worker_and_stale_signal(self):
        s=self.signal();s['workers'][0]['lastSuccessfulRunAt']='2000-01-01T00:00:00Z'
        self.assertIn('WORKER_LATE',probe.supervise(s,173)[0])
        s['capturedAt']='2000-01-01T00:00:00Z';self.assertEqual(probe.supervise(s,173)[0],['SIGNAL_STALE'])
    def test_three_distinct_saturation_samples_not_three_reads(self):
        from datetime import datetime,timezone,timedelta
        s=self.signal();s['pool']['waiting']=1
        codes,state=probe.supervise(s,173)
        for _ in range(5):codes,state=probe.supervise(s,173,state)
        self.assertNotIn('POOL_SUSTAINED_SATURATION',codes)
        for i in (1,2):
            s['capturedAt']=(datetime.now(timezone.utc)-timedelta(seconds=10-i)).isoformat()
            codes,state=probe.supervise(s,173,state)
        self.assertIn('POOL_SUSTAINED_SATURATION',codes)
        s['pool']['waiting']=0;self.assertNotIn('POOL_SUSTAINED_SATURATION',probe.supervise(s,173,state)[0])
    def test_business_alerts_and_incomplete_reconciliation_are_distinct(self):
        s=self.signal();s['business'].update(pendingDebits=1,interestBacklog=1,reconciliationFailures=1,technicalAlerts=1)
        codes,_=probe.supervise(s,173)
        self.assertEqual(set(codes),{'BUSINESS_AUTODEBITS_DELAYED','BUSINESS_INTEREST_BACKLOG','BUSINESS_RECONCILIATION_FAILED','BUSINESS_TECHNICAL_ALERTS'})
        s=self.signal();s['business']['checkedTenants']=0
        self.assertIn('BUSINESS_COVERAGE_INCOMPLETE',probe.supervise(s,173)[0])
    def test_errors_and_malformed_signal_do_not_expose_details(self):
        s=self.signal();s['workers'][0].update(consecutiveFailures=3,lastFailure='secret-personal-data')
        codes,_=probe.supervise(s,173);self.assertIn('WORKER_REPEATED_ERRORS',codes)
        self.assertNotIn('secret',json.dumps(codes))
        self.assertEqual(probe.supervise({},173)[0],['SIGNAL_INVALID'])
    def test_private_file_and_symlink_rejected(self):
        import tempfile,os
        with tempfile.TemporaryDirectory() as work:
            p=Path(work)/'signal';p.write_text(json.dumps(self.signal()));os.chmod(p,0o600)
            self.assertEqual(probe.read_private_json(p)['format'],1)
            link=Path(work)/'link';link.symlink_to(p)
            with self.assertRaises(OSError):probe.read_private_json(link)
            os.chmod(p,0o666)
            with self.assertRaises(ValueError):probe.read_private_json(p)
    def test_independent_subprocess_survives_api_termination(self):
        import subprocess,sys,tempfile,os,time
        with tempfile.TemporaryDirectory() as work:
            p=Path(work);portfile=p/'port'
            server=subprocess.Popen([sys.executable,'-c',
                "from http.server import HTTPServer,BaseHTTPRequestHandler\nfrom pathlib import Path\nimport sys,json\nclass H(BaseHTTPRequestHandler):\n def do_GET(self):\n  self.send_response(200);self.end_headers();self.wfile.write(json.dumps({'status':'ready','schemaVersion':173,'expectedSchemaVersion':173}).encode())\n def log_message(self,*args):pass\ns=HTTPServer(('127.0.0.1',0),H);Path(sys.argv[1]).write_text(str(s.server_port));s.serve_forever()",str(portfile)])
            try:
                for _ in range(100):
                    if portfile.exists():break
                    time.sleep(.02)
                signal=p/'signal';signal.write_text(json.dumps(self.signal()));os.chmod(signal,0o600)
                command=[sys.executable,str(Path(__file__).parents[1]/'tools/accounts-readiness-probe.py'),
                         '--url',f'http://127.0.0.1:{portfile.read_text()}/api/health/readiness','--expected-schema','173','--signal',str(signal),'--state',str(p/'state')]
                result=subprocess.run(command,capture_output=True,text=True);self.assertEqual(result.returncode,0,result.stdout)
                server.terminate();server.wait(timeout=5)
                result=subprocess.run(command,capture_output=True,text=True);self.assertEqual(result.returncode,2)
                self.assertIn('API_UNAVAILABLE',json.loads(result.stdout)['codes'])
                self.assertTrue((p/'state').exists())
            finally:
                if server.poll() is None:server.terminate();server.wait(timeout=5)

if __name__=='__main__':unittest.main()
