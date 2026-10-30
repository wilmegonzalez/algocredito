import type {Page} from '@playwright/test';

/** Respect the actual shared IP limit; never raise or bypass application limits. */
export async function ensureConfigurationBudget(page:Page,origin:string){
 for(let attempt=0;attempt<3;attempt++){
  const response=await page.request.get(`${origin}/api/platform/config`);
  const headers=response.headers();const remaining=Number(headers['ratelimit-remaining']);
  const reset=Number(headers['ratelimit-reset']);
  if(response.status()!==429&&(!Number.isFinite(remaining)||remaining>=140))return;
  const retry=Number(headers['retry-after']);
  await page.waitForTimeout((Number.isFinite(retry)&&retry>0?retry:Number.isFinite(reset)&&reset>0?reset:60)*1000+1000);
 }
 throw new Error('The local API budget did not reset; do not bypass its limits.');
}
