import {ensureConfigurationBudget} from './budget';
import {test,expect} from '@playwright/test';
import {mkdirSync,readFileSync} from 'node:fs';
import {resolve} from 'node:path';

const work=process.env['ONBOARDING_E2E_WORK'];
if(!work?.startsWith('/tmp/algocredito-onboarding-e2e.'))throw new Error('Usa el harness desechable.');
const ready=JSON.parse(readFileSync(resolve(work,'ready.json'),'utf8'));

test.beforeEach(async({page})=>{test.setTimeout(240_000);await ensureConfigurationBudget(page,ready.uiOrigin);});

test('operadora: separación real, estados representados, permisos, navegación y responsive',async({page},info)=>{
 const errors:string[]=[],businessWrites:string[]=[];
 page.on('pageerror',e=>errors.push(e.message));
 await page.route('**/*',route=>new URL(route.request().url()).hostname==='127.0.0.1'?route.continue():route.abort());
 const actor=ready.accounts[info.project.name];
 await page.goto(`${ready.uiOrigin}/acceso`);
 await page.getByLabel(/Correo electrónico o usuario/i).fill(actor.username);
 await page.locator('[name="password"][autocomplete="current-password"]').fill(actor.password);
 await page.getByRole('button',{name:/Entrar a mi cuenta/i}).click();await expect(page).not.toHaveURL(/\/acceso(?:\?|$)/);
 page.on('request',r=>{const p=new URL(r.url()).pathname;if(r.method()!=='GET'&&(/^\/api\/accounts\//.test(p)||p==='/api/organization-settings'))businessWrites.push(`${r.method()} ${p}`);});
 await page.goto(`${ready.uiOrigin}/configuracion/empresa`);
 const real=page.getByTestId('financial-operator-summary');await expect(real).toBeVisible();
 await expect(real).toContainText('Opera por cuenta propia');await expect(real).toContainText('Su identificación jurídica se conserva');
 await expect(page.getByRole('heading',{name:'Titular de la suscripción',exact:true})).toBeVisible();
 await expect(real.locator('input,select,textarea')).toHaveCount(0);
 await real.getByRole('link',{name:'Representación y documentación'}).click();
 await expect(page).toHaveURL(/\/configuracion\/cuentas\?seccion=habilitacion/);
 await expect(page.getByTestId('account-enablement')).toBeVisible();

 // UI-only scenarios. Actual represented money and documents run through real
 // services in postgres-account-institution-links.test.ts, with no mocked posting.
 const panel=page.getByTestId('account-enablement');
 let state:'fiscal'|'ready'|'revoked'='fiscal';let fiscalAllowed=true;
 await page.route('**/api/accounts/enablement',async route=>{
  const response=await route.fetch();const body=await response.json();
  const current={version:1,source:'REPRESENTED',entityType:'COMPANY',taxIdType:'RNC',taxId:'101010632',legalName:'Institución operadora de prueba',linkId:'77777777-7777-4777-8777-777777777177',fixedAt:'2026-10-28T12:00:00Z',active:state!=='revoked',accountsReady:state==='ready',fiscalIdentityCompatible:true};
  body.canReviewFiscal=fiscalAllowed;
  body.types=body.types.map((type:Record<string,unknown>)=>({...type,state:'NOT_ENABLED',current:null,history:[],version:0,legacy:null,hasDraft:false}));
  body.institution={...body.institution,legalName:current.legalName,taxId:current.taxId,entityType:'PERSON',identityIssues:[],identityProblems:[],identityStatus:'VALID',
   billing:{legalName:'Persona que paga la suscripción',taxId:'00113918205',entityType:'PERSON'},financialOperator:{current,history:[]},
   operator:state==='revoked'?null:{source:'REPRESENTED',legalName:current.legalName,taxId:current.taxId,linkId:current.linkId}};
  if(state==='revoked'){body.institution.identityIssues=['Renueva la representación de la misma institución.'];body.institution.identityProblems=[{code:'REPRESENTATION_REQUIRED',field:'institution',editable:false,message:body.institution.identityIssues[0]}];}
  body.institutionLinks={...body.institutionLinks,current:null,history:[],canRequest:false};
  await route.fulfill({response,json:body});
 });
 await panel.getByRole('button',{name:'Actualizar estado',exact:true}).click();
 await expect(panel.getByTestId('financial-operator-summary')).toContainText('Institución operadora de prueba');
 await expect(panel.getByTestId('billing-identity')).toContainText('Persona que paga la suscripción');
 await expect(panel.getByTestId('issuer-pending')).toContainText('perfil tributario');
 fiscalAllowed=false;await panel.getByRole('button',{name:'Actualizar estado',exact:true}).click();await expect(panel.getByRole('link',{name:'Revisar Fiscalidad'})).toHaveCount(0);await expect(panel.getByTestId('issuer-pending')).toContainText('Una persona con acceso a Contabilidad');
 fiscalAllowed=true;await panel.getByRole('button',{name:'Actualizar estado',exact:true}).click();
 const fiscal=panel.getByRole('link',{name:'Revisar Fiscalidad'});await expect(fiscal).toHaveAttribute('href','/contabilidad?tab=FISCAL');
 await fiscal.click();await expect(page).toHaveURL(/\/contabilidad\?tab=FISCAL/);await expect(page.getByRole('heading',{name:'Fiscal DGII',exact:true})).toBeVisible();
 await page.goBack();await expect(panel).toBeVisible();
 state='ready';await panel.getByRole('button',{name:'Actualizar estado',exact:true}).click();await expect(panel.getByTestId('issuer-pending')).toHaveCount(0);
 await expect(panel.getByTestId('financial-operator-summary')).toContainText('Aprobada y vigente');

 const output=resolve('..','artifacts','single-financial-operator-2026-10-28',info.project.use.browserName??'chromium');mkdirSync(output,{recursive:true});
 for(const theme of ['light','dark']){
  await page.evaluate(t=>{document.documentElement.dataset['theme']=t;document.documentElement.classList.toggle('dark',t==='dark');},theme);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
  await page.screenshot({path:resolve(output,`${info.project.name}-represented-${theme}.png`),fullPage:true,animations:'disabled'});
 }
 state='revoked';await panel.getByRole('button',{name:'Actualizar estado',exact:true}).click();
 const fixed=panel.getByTestId('financial-operator-summary');await expect(fixed).toContainText('Institución operadora de prueba');
 await expect(fixed).toContainText('Sin representación vigente');await expect(fixed).not.toContainText('Persona que paga la suscripción');
 await expect(panel.getByTestId('identity-edit')).toHaveCount(0);await expect(panel.getByTestId('issuer-pending')).toHaveCount(0);
 await expect(panel.locator('a[target]')).toHaveCount(0);expect(businessWrites).toEqual([]);expect(errors).toEqual([]);
});
