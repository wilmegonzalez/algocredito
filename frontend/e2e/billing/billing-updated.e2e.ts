import {test,expect,type Page,type BrowserContext} from '@playwright/test';
import {readFileSync,writeFileSync,renameSync} from 'node:fs';
import {resolve} from 'node:path';
import {openSidebarLink} from '../navigation';
const work=process.env['BILLING_E2E_WORK'];
if(!work?.startsWith('/tmp/algocredito-billing-e2e.')||process.env['BILLING_E2E_UPDATED_CONTRACT']!=='1')throw new Error('Use isolated updated-contract harness');
const ready: {uiOrigin:string;username:string;password:string}=JSON.parse(readFileSync(resolve(work,'ready.json'),'utf8'));
type RecordEntry={method:string;path:string;bodyKeys:string[]};
type State={cards: {id:number;marca:string;ultimos_4:string;predeterminado:boolean;verificado:boolean}[];subscription:{estado:string;plan:string;ciclo:string;proximo_cobro:string}|null;records:RecordEntry[];initialPaid?:boolean};
const read=():State=>JSON.parse(readFileSync(resolve(work!,'state.json'),'utf8'));
const update=(patch:Partial<State>)=>{const path=resolve(work!,'state.json'),tmp=`${path}.updated.tmp`;writeFileSync(tmp,JSON.stringify({...read(),...patch}),{mode:0o600});renameSync(tmp,path);};
const card={id:31,marca:'visa',ultimos_4:'0747',predeterminado:true,verificado:true};
let page:Page,context:BrowserContext;
test.describe.configure({mode:'serial'});
test.beforeAll(async({browser})=>{
  context=await browser.newContext({ignoreHTTPSErrors:true});page=await context.newPage();
  await page.goto(ready.uiOrigin+'/acceso');await page.getByLabel(/Correo electrónico o usuario/i).fill(ready.username);
  await page.locator('input[name="password"]').fill(ready.password);await page.getByRole('button',{name:/Entrar a mi cuenta/i}).click();await page.waitForURL(/\/inicio/);
});
test.afterAll(async()=>context.close());
async function billing(){
  for(const name of [/^Resumen$/,/^Suscripción$/]){
    const menu=page.getByRole('button',{name:'Abrir menú',exact:true});
    if(await menu.isVisible()&&!/mobile-open/.test(await page.locator('.sidebar').getAttribute('class')??''))await menu.click();
    await openSidebarLink(page,name);
  }
  await expect(page.locator('.plans-grid')).toBeVisible();
}
function plan(name:string){return page.locator('.plan-card').filter({has:page.getByRole('heading',{name,exact:true})});}
async function openCards(){const disclosure=page.locator('.payment-disclosure');if(await disclosure.getAttribute('open')===null)await disclosure.locator(':scope > summary').click();await page.getByRole('button',{name:'Administrar tarjetas',exact:true}).click();await expect(page.getByRole('dialog')).toBeVisible();}
async function closeCards(){await page.getByRole('dialog').getByRole('button',{name:'Cerrar',exact:true}).first().click();await expect(page.getByRole('dialog')).toHaveCount(0);}

test('updated: no card blocks selection and page load creates no card session',async()=>{
  await billing();for(const button of await page.getByRole('button',{name:'Elegir plan',exact:true}).all())await expect(button).toBeDisabled();
  expect(read().records.filter(r=>r.path==='/api/w/sesiones-pago')).toHaveLength(0);
});
test('updated: automatic #21 eligibility, consent and atomic annual signup, no #7 fallback',async()=>{
  update({cards:[card]});await billing();await page.getByRole('button',{name:'Anual',exact:true}).click();
  await plan('Esencial').getByRole('button',{name:'Elegir plan',exact:true}).click();
  await expect(page.getByRole('alertdialog')).toBeVisible();expect(read().records.filter(r=>r.path==='/api/w/suscripciones')).toHaveLength(0);
  await page.getByRole('alertdialog').getByRole('button',{name:'Confirmar contratación',exact:true}).click();
  await expect(page.getByRole('button',{name:'Cancelar suscripción',exact:true})).toBeVisible();
  const creates=read().records.filter(r=>r.path==='/api/w/suscripciones');expect(creates).toHaveLength(1);expect(creates[0]!.bodyKeys).toContain('cobrar_ahora');
  expect(read().records.filter(r=>r.path.endsWith('/cobrar'))).toHaveLength(0);expect(read().subscription?.ciclo).toBe('anual');
});
test('updated: active linked card cannot obtain a deletion token, administration is available',async()=>{
  const directory=process.env['BILLING_E2E_VISUAL_DIR'];
  if(directory&&!directory.startsWith('/tmp/algocredito-card-ux/'))throw new Error('Use a temporary visual directory');
  const viewport=page.viewportSize();
  for(const width of [1280,390]) {
    await page.setViewportSize({width,height:900});
    await expect(page.getByRole('group',{name:'Cuándo aplicar el cambio',exact:true})).toBeVisible();
    if(directory)await page.locator('.plan-controls').screenshot({path:resolve(directory,`controls-${width}.png`)});
    await openCards();
    await expect(page.getByRole('dialog').getByRole('button',{name:'Eliminar',exact:true})).toHaveCount(0);
    if(directory)await page.getByRole('dialog').screenshot({path:resolve(directory,`cards-${width}.png`)});
    await closeCards();
    const history=page.locator('app-algoback-payment-history');
    await expect(history.getByRole('heading',{name:'Historial de pagos',exact:true})).toBeVisible();
    await expect(page.locator('.payment-disclosure app-algoback-payment-history')).toHaveCount(0);
    await expect(history.locator('.history-row')).toHaveCount(1);
    await expect(history.getByText('No informado',{exact:true})).toBeVisible();
    if(directory) {
      for(const theme of ['light','dark']) {
        await page.evaluate(theme=>document.documentElement.setAttribute('data-theme',theme),theme);
        await history.screenshot({path:resolve(directory,`history-${theme}-${width}.png`)});
      }
      await page.evaluate(()=>document.documentElement.removeAttribute('data-theme'));
    }
  }
  if(viewport)await page.setViewportSize(viewport);
  expect(read().records.filter(r=>r.path==='/api/w/sesiones-pago'&&r.bodyKeys.includes('suscripcion_id'))).toHaveLength(0);
});
test('updated: definitive cancellation preserves cards and allows explicit recontract with same ID',async()=>{
  await page.getByRole('button',{name:'Cancelar suscripción',exact:true}).click();
  const response=page.waitForResponse(r=>r.url().endsWith('/billing/plan/cancel')&&r.request().method()==='POST');
  await page.getByRole('alertdialog').getByRole('button',{name:'Solicitar cancelación',exact:true}).click();expect((await response).status()).toBe(200);
  await expect(page.getByText('Tu suscripción fue cancelada.',{exact:true}).first()).toBeVisible();await openCards();await closeCards();
  await plan('Esencial').getByRole('button',{name:'Elegir plan',exact:true}).click();
  await page.getByRole('alertdialog').getByRole('button',{name:'Confirmar contratación',exact:true}).click();
  await expect(page.getByRole('button',{name:'Cancelar suscripción',exact:true})).toBeVisible();
  expect(read().records.filter(r=>r.path==='/api/w/suscripciones')).toHaveLength(2);expect(read().records.filter(r=>r.path.endsWith('/cobrar'))).toHaveLength(0);
});
test('updated: explicit immediate plan/cycle change uses #10 without local amounts',async()=>{
  await page.getByRole('group',{name:'Cuándo aplicar el cambio',exact:true}).getByRole('button',{name:'Ahora',exact:true}).click();await page.getByRole('button',{name:'Anual',exact:true}).click();
  await plan('Profesional').getByRole('button',{name:'Cambiar de plan',exact:true}).click();
  await expect(page.getByRole('alertdialog').getByText(/prorrateo/).first()).toBeVisible();
  await page.getByRole('alertdialog').getByRole('button',{name:'Confirmar cambio',exact:true}).click();
  await expect(plan('Profesional').getByRole('button',{name:'Plan actual',exact:true})).toBeVisible();
  const changes=read().records.filter(r=>r.path.endsWith('/plan'));expect(changes).toHaveLength(1);expect(changes[0]!.bodyKeys.sort()).toEqual(['aplicar','ciclo','plan']);
});
test('updated: next-cycle change retains current plan, limits and blocks duplicate changes',async()=>{
  await page.getByRole('group',{name:'Cuándo aplicar el cambio',exact:true}).getByRole('button',{name:'Próximo ciclo',exact:true}).click();await plan('Avanzado').getByRole('button',{name:'Cambiar de plan',exact:true}).click();
  await page.getByRole('alertdialog').getByRole('button',{name:'Confirmar cambio',exact:true}).click();
  await expect(plan('Avanzado').getByRole('button',{name:'Cambiar de plan',exact:true})).toBeDisabled();expect(read().subscription?.plan).toBe('profesional');
  expect(read().records.filter(r=>r.path==='/api/w/suscripciones')).toHaveLength(2);
});
