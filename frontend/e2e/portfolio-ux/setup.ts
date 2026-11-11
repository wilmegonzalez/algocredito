import {writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {seedTenant} from '../seed';
export default async function setup(){
 const work=process.env['ONBOARDING_E2E_WORK'];
 if(!work?.startsWith('/tmp/algocredito-onboarding-e2e.'))throw Error('Disposable harness required');
 writeFileSync(resolve(work,'portfolio-tenant.json'),JSON.stringify(await seedTenant()),{mode:0o600});
}
