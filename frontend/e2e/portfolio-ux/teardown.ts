import {readFileSync,existsSync,rmSync} from 'node:fs';
import {resolve} from 'node:path';
import {purgeTenant} from '../seed';
export default async function teardown(){
 const work=process.env['ONBOARDING_E2E_WORK'];
 if(!work?.startsWith('/tmp/algocredito-onboarding-e2e.'))throw Error('Disposable harness required');
 const file=resolve(work,'portfolio-tenant.json');
 if(existsSync(file)){await purgeTenant(JSON.parse(readFileSync(file,'utf8')).tenantId);rmSync(file);}
}
