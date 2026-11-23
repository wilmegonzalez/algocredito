import {test,expect,type Page,type BrowserContext} from '@playwright/test';
import {readFileSync,writeFileSync,renameSync} from 'node:fs';
import {resolve} from 'node:path';
import pg from 'pg';
import {openSidebarLink} from '../navigation';
const work=process.env['BILLING_E2E_WORK'];
if(!work?.startsWith('/tmp/algocredito-billing-e2e.')||process.env['BILLING_E2E_UPDATED_CONTRACT']!=='1')throw new Error('Use isolated updated-contract harness');
const ready: {uiOrigin:string;acsOrigin:string;username:string;password:string;tenantId:string}=JSON.parse(readFileSync(resolve(work,'ready.json'),'utf8'));
type RecordEntry={method:string;path:string;bodyKeys:string[]};
type State={cards: {id:number;marca:string;ultimos_4:string;predeterminado:boolean;verificado:boolean}[];subscription:{estado:string;plan:string;ciclo:string;proximo_cobro:string}|null;records:RecordEntry[];initialPaid?:boolean;shortSession?:boolean;processingReads?:number;persistDuringProcessing?:boolean;cardSessionMs?:number;deletionSessionMs?:number;historyRows?:number;threeDs?:'approve'|'reject'|'pending';initialChallenge?:boolean;threeDsOutcome?:'cancelada'|'expirada';methodOnlyResponse?:boolean;challengeOnContinue?:boolean;scheduledCancellation?:boolean;fault?:{path:string;status?:number;code?:string}};
const read=():State=>JSON.parse(readFileSync(resolve(work!,'state.json'),'utf8'));
const update=(patch:Partial<State>)=>{const path=resolve(work!,'state.json'),tmp=`${path}.updated.tmp`;writeFileSync(tmp,JSON.stringify({...read(),...patch}),{mode:0o600});renameSync(tmp,path);};
const card={id:31,marca:'visa',ultimos_4:'0747',predeterminado:true,verificado:true};
let page:Page,context:BrowserContext;
const frameSecurityErrors:string[]=[];
test.describe.configure({mode:'serial'});
test.beforeAll(async({browser})=>{
  context=await browser.newContext({ignoreHTTPSErrors:true});page=await context.newPage();
  page.on('pageerror',error=>{if(error.name==='SecurityError'||/Blocked a frame|cross-origin frame/i.test(error.message))frameSecurityErrors.push(error.message);});
  await page.goto(ready.uiOrigin+'/acceso');await page.getByLabel(/Correo electrónico o usuario/i).fill(ready.username);
  await page.locator('input[name="password"]').fill(ready.password);await page.getByRole('button',{name:/Iniciar sesión/i}).click();await page.waitForURL(/\/inicio/);
});
test.afterAll(async()=>context.close());
// Las acciones de cada tarjeta viven en su menú contextual.
async function cardMenuAction(name: string, which: 'first'|'last' = 'last') {
  const dialog=page.getByRole('dialog');
  const triggers=dialog.getByRole('button',{name:/^Acciones de /});
  await (which==='last'?triggers.last():triggers.first()).click();
  await dialog.getByRole('menuitem',{name,exact:true}).click();
}

async function billing(){
  for(const name of [/^Resumen$/,/^Suscripción$/]){
    const menu=page.getByRole('button',{name:'Abrir menú',exact:true});
    if(await menu.isVisible()&&!/mobile-open/.test(await page.locator('.sidebar').getAttribute('class')??''))await menu.click();
    await openSidebarLink(page,name);
    if(name.source==='^Resumen$'){
      await expect(page).toHaveURL(/\/inicio$/);
      await expect(page.getByRole('heading',{name:'Suscripción',exact:true})).toHaveCount(0);
    } else await expect(page).toHaveURL(/\/suscripcion$/);
  }
  await expect(page.locator('.plans-grid')).toBeVisible();
}
function plan(name:string){return page.locator('.plan-card').filter({has:page.getByRole('heading',{name,exact:true})});}
async function openCards(){await page.getByRole('tab',{name:'Métodos de pago',exact:true}).click();await page.getByRole('button',{name:'Administrar tarjetas',exact:true}).click();await expect(page.getByRole('dialog')).toBeVisible();}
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
    await page.getByRole('tab',{name:'Plan y consumo',exact:true}).click();
    await expect(page.getByRole('group',{name:'Cuándo aplicar el cambio',exact:true})).toBeVisible();
    if(directory)await page.locator('.plan-controls').screenshot({path:resolve(directory,`controls-${width}.png`)});
    await openCards();
    const heading=await page.getByRole('dialog').getByRole('heading',{name:'Métodos de pago',exact:true}).boundingBox();
    expect(heading?.y).toBeGreaterThanOrEqual(0);
    await expect(page.getByRole('dialog').locator('.row-menu-list button.danger')).toHaveCount(0);
    if(directory)await page.getByRole('dialog').screenshot({path:resolve(directory,`cards-${width}.png`)});
    await closeCards();
    await page.getByRole('tab',{name:'Historial de pagos',exact:true}).click();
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
test('updated: expiry recovers in place with read-only authorization and no charge or card replay',async()=>{
  update({shortSession:true});await openCards();
  await expect(page.getByText('La verificación ha expirado',{exact:true})).toBeVisible();
  await expect(page.getByText('No se completó la verificación',{exact:true})).toHaveCount(0);
  const mutations=()=>read().records.filter(r=>r.method!=='GET'&&r.path!=='/api/w/sesiones-pago');
  const before=mutations();update({shortSession:false});
  const retry=page.getByRole('button',{name:'Verificar nuevamente',exact:true});await retry.focus();await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog').getByText('Visa •••• 0747',{exact:true})).toBeVisible();
  expect(mutations()).toEqual(before);
  await expect(page.getByRole('dialog').getByRole('button',{name:'Agregar tarjeta',exact:true})).toBeEnabled();
  await closeCards();
});
test('updated: provider rejection is not expiry and recovery reads the actual list',async()=>{
  update({fault:{path:'/pago-externo/metodos-pago',status:401}});await openCards();
  await expect(page.getByRole('dialog').getByRole('alert')).toHaveText(/AlgoBack rechazó la autorización temporal/);
  await expect(page.getByText('La verificación ha expirado',{exact:true})).toHaveCount(0);
  update({fault:undefined});await page.getByRole('button',{name:'Verificar nuevamente',exact:true}).click();
  await expect(page.getByRole('dialog').getByText('Visa •••• 0747',{exact:true})).toBeVisible();await closeCards();
});
test('updated: scheduled cancellation enables deleting the last card before paid cutoff',async()=>{
  update({scheduledCancellation:true,deletionSessionMs:6000});await billing();
  await page.getByRole('button',{name:'Cancelar suscripción',exact:true}).click();
  await page.getByRole('alertdialog').getByRole('button',{name:'Solicitar cancelación',exact:true}).click();
  await expect(page.locator('.plan-copy')).toContainText('La cancelación está programada');
  const before=read().records.filter(r=>r.path==='/api/w/suscripciones'||r.path.endsWith('/cobrar'));
  await openCards();
  await cardMenuAction('Eliminar');
  const issued=page.waitForResponse(r=>r.url().endsWith('/billing/payment-session')&&r.request().postDataJSON()?.purpose==='eliminar_tarjeta');
  await page.getByRole('alertdialog').getByRole('button',{name:'Eliminar tarjeta',exact:true}).click();
  const expires=Date.parse((await (await issued).json()).expiresAt);
  await expect(page.getByRole('dialog').getByText('No tienes métodos de pago registrados.',{exact:true})).toBeVisible();
  expect(read().cards).toEqual([]);expect(read().subscription?.estado).toBe('cancelada_pendiente');
  expect(read().subscription?.proximo_cobro).toBe('2099-01-01');
  expect(read().records.filter(r=>r.path==='/api/w/suscripciones'||r.path.endsWith('/cobrar'))).toEqual(before);
  await closeCards();
  await page.getByRole('tab',{name:'Plan y consumo',exact:true}).click();
  const resume=page.getByRole('button',{name:'Reactivar suscripción',exact:true});
  const refresh=()=>page.getByRole('button',{name:'Actualizar estado',exact:true}).click();
  await refresh();
  await expect(page.locator('#resume-blocked-reason')).toContainText('la autorización de eliminación sigue activa');
  await expect(resume).toBeDisabled();

  // The simulator restores a synthetic payment method, never a subscription state.
  await expect.poll(()=>Date.now(),{timeout:9000}).toBeGreaterThan(expires);
  update({cards:[card],scheduledCancellation:false,deletionSessionMs:undefined});
  await refresh(); await expect(resume).toBeEnabled();
  const tryResume=async(status:number)=>{
    await resume.click();
    const response=page.waitForResponse(r=>r.url().endsWith('/billing/plan/resume')&&r.request().method()==='POST');
    await page.getByRole('alertdialog').getByRole('button',{name:'Reactivar',exact:true}).click();
    expect((await response).status()).toBe(status);
  };
  update({fault:{path:'/api/w/suscripciones/72001/estado',status:400,code:'VALIDATION_ERROR'}});
  await tryResume(400);
  await expect(resume).toBeEnabled();
  expect(read().subscription?.estado).toBe('cancelada_pendiente');
  update({fault:undefined});
  const overview = page.waitForResponse(r=>r.url().endsWith('/billing?checkPaymentMethod=true'));
  await tryResume(200);
  const confirmed = await (await overview).json();
  expect({
    state:confirmed.state, freshness:confirmed.freshness,
    initialPayment:confirmed.initialPayment, paymentMethod:confirmed.paymentMethodCheck?.chargeable
  }).toEqual({state:'activa',freshness:'FRESH',initialPayment:'APPROVED',paymentMethod:true});
  await expect(page.getByRole('button',{name:'Cancelar suscripción',exact:true})).toBeVisible();
  await expect(plan('Profesional').getByRole('button',{name:'Cambiar de plan',exact:true})).toBeEnabled();
  expect(read().subscription?.estado).toBe('activa');
  expect(read().subscription?.proximo_cobro).toBe('2099-01-01');
  expect(read().records.filter(r=>r.path==='/api/w/suscripciones'||r.path.endsWith('/cobrar'))).toEqual(before);

});
test('updated: definitive cancellation preserves cards and allows explicit recontract with same ID',async()=>{
  await page.getByRole('button',{name:'Cancelar suscripción',exact:true}).click();
  const response=page.waitForResponse(r=>r.url().endsWith('/billing/plan/cancel')&&r.request().method()==='POST');
  await page.getByRole('alertdialog').getByRole('button',{name:'Solicitar cancelación',exact:true}).click();expect((await response).status()).toBe(200);
  await expect(page.getByText('Tu suscripción fue cancelada.',{exact:true}).first()).toBeVisible();
  // Cerrar sin esperar la comprobación #21: la página la repite y no queda en «Comprobando».
  await openCards();await closeCards();
  await page.getByRole('tab',{name:'Plan y consumo',exact:true}).click();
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

test('history: lazy tabs, remote pages and scoped server search',async()=>{
  await billing();update({historyRows:1000});
  expect(read().historyRows).toBe(1000); // Set the fixture after navigation's outstanding reads.
  await expect(page.locator('app-algoback-payment-history')).toHaveCount(0);
  await page.getByRole('tab',{name:'Historial de pagos',exact:true}).click();
  const history=page.locator('app-algoback-payment-history');
  await expect(history.locator('.history-row')).toHaveCount(25);
  await expect(history).toContainText('Página 1 de 40');
  const next=page.waitForResponse(r=>r.url().includes('/billing/payments?page=2'));
  await history.getByRole('button',{name:'Ir a la página siguiente',exact:true}).click();
  const data=await (await next).json();expect(data.items).toHaveLength(25);expect(data.total).toBe(1000);
  await expect(history).toContainText('Página 2 de 40');
  await history.getByLabel('Buscar pago',{exact:true}).fill('8800001');
  await history.getByRole('button',{name:'Buscar',exact:true}).click();
  await expect(history.locator('.history-row')).toHaveCount(1);
  await expect(history.getByRole('status')).toContainText('pagos sincronizados');
  await history.getByRole('button',{name:'Limpiar',exact:true}).click();
  await expect(history.locator('.history-row')).toHaveCount(25);
  await page.getByRole('tab',{name:'Historial de pagos',exact:true}).focus();
  await page.keyboard.press('Home');await expect(page.getByRole('tab',{name:'Plan y consumo',exact:true})).toHaveAttribute('aria-selected','true');
  update({historyRows:undefined});
});
test('Entrada de tarjeta: teclado, pegado, errores locales y tamaños de pantalla', async () => {
  update({ cards: [], threeDs: undefined });
  await billing();
  await openCards();
  const dialog = page.getByRole('dialog', { name: 'Métodos de pago' });
  await dialog.getByRole('button', { name: 'Agregar tarjeta', exact: true }).click();
  const number = dialog.getByLabel('Número de tarjeta', { exact: true });
  const expiration = dialog.getByLabel('Expiración', { exact: true });
  const cvc = dialog.getByLabel('CVC', { exact: true });
  const verify = dialog.getByRole('button', { name: 'Verificar tarjeta', exact: true });
  const countPosts = () => read().records.filter(record =>
    record.method === 'POST' && record.path === '/pago-externo/metodos-pago').length;
  const previousPosts = countPosts();
  await expect(number).toBeEnabled();
  await number.evaluate((element) => {
    const input = element as HTMLInputElement;
    input.value = '3782-822463 10005';
    input.setSelectionRange(input.value.length, input.value.length);
    input.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertFromPaste' }));
  });
  await expect(number).toHaveValue('3782 822463 10005');
  await expect(expiration).toBeEnabled();
  await expiration.pressSequentially('0229');
  await expect(expiration).toHaveValue('02/29');
  await expiration.press('Backspace');
  await expect(expiration).toHaveValue('02/2');
  await expiration.fill('1399');
  await cvc.fill('12a3');
  await dialog.getByLabel('Nombre del tarjetahabiente').fill('Persona Prueba');
  await expect(expiration).toHaveAttribute('aria-invalid', 'true');
  await expect(expiration).toHaveAccessibleDescription('El mes debe estar entre 01 y 12.');
  await expect(cvc).toHaveAccessibleDescription('Escribe 4 dígitos para el CVC.');
  await expect(cvc).toHaveAttribute('type', 'password');
  await expect(verify).toBeDisabled();
  await expiration.fill('0100');
  await cvc.fill('1234x5');
  await expect(cvc).toHaveValue('1234');
  await expect(expiration).toHaveAccessibleDescription('La tarjeta está vencida.');
  await expect(verify).toBeDisabled();
  await expiration.fill('12 / 2099');
  await expect(expiration).toHaveValue('12/99');
  await expect(verify).toBeEnabled();
  await number.fill('4111111111111111');
  await expect(cvc).toHaveAccessibleDescription('Escribe 3 dígitos para el CVC.');
  await cvc.fill('1234');
  await expect(cvc).toHaveValue('123');
  await expect(verify).toBeEnabled();
  const originalViewport = page.viewportSize();
  try {
    for (const width of [320, 390, 1024]) {
      await page.setViewportSize({ width, height: 800 });
      const bounds = await number.boundingBox();
      expect(bounds && bounds.x >= 0 && bounds.x + bounds.width <= width).toBe(true);
    }
  } finally {
    if (originalViewport) await page.setViewportSize(originalViewport);
  }
  expect(countPosts()).toBe(previousPosts);
  await closeCards();
});

test('updated: method-only opens the pending bank challenge from continue, then confirms the actual card',async()=>{
  update({cards:[],threeDs:'pending',methodOnlyResponse:true,challengeOnContinue:true});await billing();await openCards();
  const charges=read().records.filter(r=>r.path.endsWith('/cobrar')).length;
  const continuations=read().records.filter(r=>r.path.endsWith('/continuar')).length;
  await page.getByRole('dialog').getByRole('button',{name:'Agregar tarjeta',exact:true}).click();
  await page.getByLabel('Número de tarjeta',{exact:true}).fill('4111111111111111');
  await page.getByLabel('Expiración',{exact:true}).fill('12/99');await page.getByLabel('CVC',{exact:true}).fill('123');
  await page.getByLabel('Nombre del tarjetahabiente',{exact:true}).fill('Persona Prueba');
  await page.getByRole('button',{name:'Verificar tarjeta',exact:true}).click();
  const frame=page.locator('iframe.three-ds-challenge');await expect(frame).toBeVisible();
  await expect(page.frameLocator('iframe.three-ds-challenge').getByText('Desafío bancario simulado',{exact:true})).toBeVisible();
  if(process.env['BILLING_E2E_ACS']==='1') {
    expect(page.frames().some(frame=>frame.url()===ready.acsOrigin+'/acs')).toBe(true);
    expect(frameSecurityErrors).toEqual([]);
  }
  expect(read().records.filter(r=>r.path.endsWith('/continuar'))).toHaveLength(continuations+1);
  await frame.evaluate(el=>el.setAttribute('data-continuity','preserved'));
  const poll=page.waitForResponse(r=>new URL(r.url()).pathname.endsWith('/3ds/sid_local_0001/estado'));
  await poll;await expect(frame).toHaveAttribute('data-continuity','preserved');
  await expect(page.getByText('Tarjeta registrada correctamente.',{exact:true})).toHaveCount(0);
  await page.frameLocator('iframe.three-ds-challenge').getByRole('button',{name:'Confirmar con banco simulado',exact:true}).click();
  update({threeDs:'approve'});await expect(page.getByText('Tarjeta registrada correctamente.',{exact:true})).toBeVisible();
  await expect(page.locator('.registered-card')).toHaveText('Visa •••• 4242');
  expect(read().records.filter(r=>r.path.endsWith('/cobrar'))).toHaveLength(charges);
  expect(read().records.filter(r=>r.path.endsWith('/continuar'))).toHaveLength(continuations+1);
  await expect(page.getByRole('dialog')).toHaveCount(0);update({threeDs:undefined,methodOnlyResponse:false,challengeOnContinue:false});
});
for(const outcome of ['approve','reject','cancelada','expirada'] as const)test(`updated: direct Challenge ${outcome} keeps CSP and never runs Method continuation`,async()=>{
  update({cards:[],threeDs:'pending',initialChallenge:true,challengeOnContinue:false,methodOnlyResponse:false,threeDsOutcome:undefined});await billing();await openCards();
  const before=read().records.slice();
  await page.getByRole('dialog').getByRole('button',{name:'Agregar tarjeta',exact:true}).click();
  await page.getByLabel('Número de tarjeta',{exact:true}).fill('4111111111111111');await page.getByLabel('Expiración',{exact:true}).fill('12/99');
  await page.getByLabel('CVC',{exact:true}).fill('123');await page.getByLabel('Nombre del tarjetahabiente',{exact:true}).fill('Persona Prueba');
  await page.getByRole('button',{name:'Verificar tarjeta',exact:true}).click();
  const frame=page.locator('iframe.three-ds-challenge');await expect(frame).toBeVisible();
  await expect(frame).toHaveAttribute('sandbox','allow-forms allow-scripts allow-same-origin');
  await expect(page.frameLocator('iframe.three-ds-challenge').getByText('Desafío bancario simulado',{exact:true})).toBeVisible();
  if(process.env['BILLING_E2E_ACS']==='1') {
    expect(page.frames().some(frame=>frame.url()===ready.acsOrigin+'/acs')).toBe(true);
    expect(frameSecurityErrors).toEqual([]);
  }
  expect(read().records.filter(r=>r.path.endsWith('/continuar'))).toHaveLength(before.filter(r=>r.path.endsWith('/continuar')).length);
  await expect(page.locator('iframe.three-ds-method')).toHaveCount(0);
  if(outcome==='approve'||outcome==='reject')update({threeDs:outcome});else update({threeDsOutcome:outcome});
  if(outcome==='approve')await expect(page.getByText('Tarjeta registrada correctamente.',{exact:true})).toBeVisible();
  else if(outcome==='reject')await expect(page.getByText('Verificación rechazada',{exact:true})).toBeVisible();
  else if(outcome==='cancelada')await expect(page.getByRole('dialog').getByRole('alert')).toContainText('cancelada');
  else await expect(page.getByText('La verificación ha expirado',{exact:true})).toBeVisible();
  await expect(frame).toHaveCount(0);
  const added=read().records.slice(before.length);
  expect(added.filter(r=>r.method==='POST'&&r.path==='/pago-externo/metodos-pago')).toHaveLength(1);
  expect(added.filter(r=>r.path.endsWith('/cobrar'))).toHaveLength(0);
  if(outcome==='approve')await expect(page.getByRole('dialog')).toHaveCount(0);else await closeCards();
  update({initialChallenge:false,threeDs:undefined,threeDsOutcome:undefined});
});
test('updated: registration without Challenge still confirms once without 3DS continuation',async()=>{
  update({cards:[],threeDs:undefined,initialChallenge:false,challengeOnContinue:false,methodOnlyResponse:false,threeDsOutcome:undefined});await billing();await openCards();
  const before=read().records.length;
  await page.getByRole('dialog').getByRole('button',{name:'Agregar tarjeta',exact:true}).click();
  await page.getByLabel('Número de tarjeta',{exact:true}).fill('4111111111111111');await page.getByLabel('Expiración',{exact:true}).fill('12/99');
  await page.getByLabel('CVC',{exact:true}).fill('123');await page.getByLabel('Nombre del tarjetahabiente',{exact:true}).fill('Persona Prueba');
  await page.getByRole('button',{name:'Verificar tarjeta',exact:true}).click();
  await expect(page.getByText('Tarjeta registrada correctamente.',{exact:true})).toBeVisible();
  const added=read().records.slice(before);expect(added.filter(r=>r.method==='POST'&&r.path==='/pago-externo/metodos-pago')).toHaveLength(1);
  expect(added.filter(r=>r.path.endsWith('/continuar')||r.path.endsWith('/cobrar'))).toHaveLength(0);
  await expect(page.locator('iframe.three-ds-challenge')).toHaveCount(0);await closeCards();
});
async function submitChallengeCard() {
  await page.getByRole('dialog').getByRole('button',{name:'Agregar tarjeta',exact:true}).click();
  await page.getByLabel('Número de tarjeta',{exact:true}).fill('4111111111111111');
  await page.getByLabel('Expiración',{exact:true}).fill('12/99');await page.getByLabel('CVC',{exact:true}).fill('123');
  await page.getByLabel('Nombre del tarjetahabiente',{exact:true}).fill('Persona Prueba');
  await page.getByRole('button',{name:'Verificar tarjeta',exact:true}).click();
  await expect(page.locator('iframe.three-ds-challenge')).toBeVisible();
}
test('3DS: OTP completes, processing preserves frame despite persisted card, late approval closes and refreshes',async()=>{
  update({cards:[],threeDs:'pending',initialChallenge:true,processingReads:0,persistDuringProcessing:false});
  await billing();await openCards();const before=read().records.length;
  await submitChallengeCard();const frame=page.locator('iframe.three-ds-challenge');
  await frame.evaluate(el=>el.setAttribute('data-continuity','processing'));
  await page.frameLocator('iframe.three-ds-challenge').getByRole('button',{name:'Confirmar con banco simulado',exact:true}).click();
  update({threeDs:'approve',processingReads:process.env['BILLING_E2E_VISUAL_DIR']?100:3,persistDuringProcessing:true});
  await expect(page.getByText('Confirmando con tu banco',{exact:true})).toBeVisible();
  expect(read().cards.filter(card=>card.id===42)).toHaveLength(1);
  const modal=page.locator('.payment-modal');
  expect((await modal.boundingBox())!.height).toBeLessThan(500);
  await expect(frame).toHaveAttribute('aria-hidden','true');
  const directory=process.env['BILLING_E2E_VISUAL_DIR'];
  if(directory) {
    const viewport=page.viewportSize();
    for(const width of [375,1024]) {
      await page.setViewportSize({width,height:900});
      for(const theme of ['light','dark']) {
        await page.evaluate(theme=>document.documentElement.setAttribute('data-theme',theme),theme);
        await modal.screenshot({path:resolve(directory,`processing-${process.env['BILLING_E2E_BROWSER']}-${width}-${theme}.png`)});
      }
    }
    await page.evaluate(()=>document.documentElement.removeAttribute('data-theme'));
    if(viewport)await page.setViewportSize(viewport);
    update({processingReads:3});
  }

  await expect(frame).toHaveAttribute('data-continuity','processing');
  await expect(page.getByText('Tarjeta registrada correctamente.',{exact:true})).toHaveCount(0);
  await expect.poll(()=>read().processingReads).toBe(0);
  await expect(frame).toHaveAttribute('data-continuity','processing');
  await expect(page.getByText('Tarjeta registrada correctamente.',{exact:true})).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);await expect(page.locator('.registered-card')).toHaveText('Visa •••• 4242');
  const records=read().records.slice(before);
  expect(records.filter(r=>r.method==='POST'&&r.path==='/pago-externo/metodos-pago')).toHaveLength(1);
  expect(records.filter(r=>r.path.endsWith('/continuar')||r.path.endsWith('/cobrar'))).toHaveLength(0);
  expect(read().cards.filter(card=>card.id===42)).toHaveLength(1);
  await page.getByRole('button',{name:'Administrar tarjetas',exact:true}).click();
  await expect(page.getByRole('dialog').getByText('Visa •••• 4242',{exact:true})).toBeVisible();await closeCards();
  update({threeDs:undefined,initialChallenge:false,processingReads:0,persistDuringProcessing:false});
});
test('3DS: wait expiry is indeterminate and fresh authorized GET recovers without card replay',async()=>{
  update({cards:[],threeDs:'pending',initialChallenge:true,processingReads:100,cardSessionMs:9000});
  await billing();await openCards();const before=read().records.length;await submitChallengeCard();
  await expect(page.getByText(/No se ha confirmado el resultado/)).toBeVisible();
  await expect(page.getByRole('dialog').getByRole('alert')).toHaveCount(0);
  await expect(page.getByText('Tarjeta registrada correctamente.',{exact:true})).toHaveCount(0);
  update({threeDs:'approve',processingReads:0,cardSessionMs:undefined});
  await page.getByRole('button',{name:'Consultar métodos de pago',exact:true}).click();
  await expect(page.getByText('Tarjeta registrada correctamente.',{exact:true})).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  const records=read().records.slice(before);
  expect(records.filter(r=>r.method==='POST'&&r.path==='/pago-externo/metodos-pago')).toHaveLength(1);
  expect(records.filter(r=>r.path.endsWith('/continuar')||r.path.endsWith('/cobrar'))).toHaveLength(0);
  update({threeDs:undefined,initialChallenge:false,processingReads:0,cardSessionMs:undefined});
});
test('CSP: parent document blocks an ACS missing from frame-src',async()=>{
  test.skip(process.env['BILLING_E2E_ACS']!=='1','Requires two-origin ACS simulator');
  const probe=await context.newPage();
  try{
    const response=await probe.request.get(ready.uiOrigin+'/');
    const csp=response.headers()['content-security-policy'];expect(csp).toContain(ready.acsOrigin);
    await probe.addInitScript(()=>{(window as Window & {__csp: {document:string;blocked:string;directive:string}[]}).__csp=[];document.addEventListener('securitypolicyviolation',event=>(window as Window & {__csp: {document:string;blocked:string;directive:string}[]}).__csp.push({document:event.documentURI,blocked:event.blockedURI,directive:event.effectiveDirective}));});
    const url=ready.uiOrigin+'/csp-probe';
    await probe.route(url,route=>route.fulfill({status:200,contentType:'text/html',headers:{'Content-Security-Policy':csp.replace(' '+ready.acsOrigin,'')},body:'<!doctype html><title>CSP probe</title><body></body>'}));
    await probe.goto(url);
    await probe.evaluate(src=>{const frame=document.createElement('iframe');frame.src=src;document.body.appendChild(frame);},ready.acsOrigin+'/acs');
    await expect.poll(()=>probe.evaluate(()=>(window as Window & {__csp: {document:string;blocked:string;directive:string}[]}).__csp)).toEqual(expect.arrayContaining([expect.objectContaining({document:url,directive:'frame-src',blocked:expect.stringContaining(ready.acsOrigin)})]));
  }finally{await probe.close();}
});
test('updated: expired AlgoCrédito authentication cannot renew a temporary authorization',async()=>{
  await billing();update({shortSession:true});await openCards();
  await expect(page.getByText('La verificación ha expirado',{exact:true})).toBeVisible();
  const dbUrl=JSON.parse(readFileSync(resolve(work!,'database.json'),'utf8')).url;
  const pool=new pg.Pool({connectionString:dbUrl});const sql=await pool.connect();
  try {
    await sql.query('BEGIN');await sql.query("SELECT set_config('app.tenant_id',$1,true)",[ready.tenantId]);
    await sql.query("UPDATE auth_sessions SET expires_at=now()-interval '1 second',refresh_expires_at=now()-interval '1 second' WHERE tenant_id=$1",[ready.tenantId]);
    await sql.query('COMMIT');
  } finally {sql.release();await pool.end();}
  const issuedBefore=read().records.filter(r=>r.path==='/api/w/sesiones-pago').length;
  update({shortSession:false});await page.getByRole('button',{name:'Verificar nuevamente',exact:true}).click();
  await expect(page).toHaveURL(/\/acceso/);
  expect(read().records.filter(r=>r.path==='/api/w/sesiones-pago')).toHaveLength(issuedBefore);
});
