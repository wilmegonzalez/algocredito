import { test, expect, type BrowserContext, type Page } from '@playwright/test';
import { readFileSync, writeFileSync, renameSync } from 'node:fs';
import { resolve } from 'node:path';
import pg from 'pg';
import { openSidebarLink } from '../navigation';

const work = process.env.BILLING_E2E_WORK;
if (!work?.startsWith('/tmp/algocredito-billing-e2e.')) throw new Error('Use el harness local aislado.');
const ready: { uiOrigin: string; cardOrigin: string; tenantId: string; username: string; password: string } =
  JSON.parse(readFileSync(resolve(work, 'ready.json'), 'utf8'));
type Card = { id: number; marca: string; ultimos_4: string; predeterminado: boolean; verificado?: boolean };
type State = { cards: Card[]; subscription: null | { estado: string; plan: string; ciclo: string; proximo_cobro: string };
  records: { method: string; path: string; bodyKeys: string[]; hmacValid?: boolean }[];
  fault?: { path: string; status?: number; malformed?: boolean; delayMs?: number; code?: string };
  expiredCard?: boolean; deleteBlocked?: string; threeDs?: 'approve' | 'reject' | 'pending';
  shortSession?: boolean; failedCharge?: boolean; initialPaid?: boolean; revokeAfterCheck?: boolean; methodOnlyResponse?: boolean; confirmationLagReads?: number; confirmationFailures?: number };
const read = (): State => JSON.parse(readFileSync(resolve(work!, 'state.json'), 'utf8'));
const update = (input: Partial<State>) => {
  const path=resolve(work!,'state.json'),staging=`${path}.test-${process.pid}.tmp`;
  writeFileSync(staging,JSON.stringify({...read(),...input}),{mode:0o600});
  renameSync(staging,path);
};
const card: Card = { id: 31, marca: 'visa', ultimos_4: '0747', predeterminado: true,verificado:true };
let context: BrowserContext, page: Page;
let subscriptionPosts: { hasDpop: boolean; hasCredentials: boolean; bodyKeys: string[]; containsCard: boolean }[] = [];
let paymentPosts: { hasDpop: boolean; hasS2s: boolean; hasCookie: boolean; bodyKeys: string[] }[] = [];
let remainingApiRequests = Number.POSITIVE_INFINITY;
let apiWindowEndsAt = 0;
test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ browser }) => {
  context = await browser.newContext({ ignoreHTTPSErrors: true, storageState: undefined });
  page = await context.newPage();
  page.on('response', response => {
    if (!response.url().startsWith(`${ready.uiOrigin}/api/subscription/`)) return;
    const headers=response.headers();
    const remaining=Number(headers['ratelimit-remaining']);
    const reset=Number(headers['ratelimit-reset']);
    if (Number.isFinite(remaining) && Number.isFinite(reset)) {
      remainingApiRequests=remaining;
      apiWindowEndsAt=Date.now()+reset*1000;
    }
  });
  // Only metadata; never retain token/header/body values in test artifacts.
  page.on('request', request => {
    const headers = request.headers();
    const path = new URL(request.url()).pathname;
    if (path.startsWith('/api/subscription/') && request.method() === 'POST') {
      const body = request.postDataJSON() ?? {};
      subscriptionPosts.push({ hasDpop: Boolean(headers['dpop']), hasCredentials: Boolean(headers['authorization']),
        bodyKeys: Object.keys(body), containsCard: Object.keys(body).some(key => /cardNumber|cvc|expiration/.test(key)) });
    }
    if (path === '/pago-externo/metodos-pago' && request.method() === 'POST') {
      paymentPosts.push({ hasDpop: Boolean(headers['dpop']), hasS2s: Boolean(headers['x-firma'] || headers['x-api-key']),
        hasCookie: Boolean(headers['cookie']), bodyKeys: Object.keys(request.postDataJSON() ?? {}) });
    }
  });
  await page.goto(`${ready.uiOrigin}/acceso`);
  await page.getByLabel(/Correo electrónico o usuario/i).fill(ready.username);
  // Select the existing password input independently of the nested reveal
  // button's label text, which Firefox resolves differently.
  await page.locator('input[name="password"][autocomplete="current-password"]').fill(ready.password);
  await page.getByRole('button', { name: /Entrar a mi cuenta/i }).click();
  await page.waitForURL(/\/inicio/);
});
test.afterAll(async () => { await context?.close(); });
test.beforeEach(async () => {
  // The serial matrix creates many real API requests. Respect the existing
  // advertised window instead of increasing limits or replaying failed writes.
  if (remainingApiRequests < 40) {
    await new Promise(resolve=>setTimeout(resolve,Math.max(0,apiWindowEndsAt-Date.now())+1000));
  }
},75000);

async function billing() {
  // Preserve the live rotating/DPoP-bound session; full reloads would create
  // unnecessary auth refreshes and exhaust the unchanged rate limit.
  for (const section of [/^Resumen$/, /^Suscripción$/]) {
    const menu=page.getByRole('button',{name:'Abrir menú',exact:true});
    if(await menu.isVisible() && !/mobile-open/.test(await page.locator('.sidebar').getAttribute('class')??'')) {
      await menu.click();
    }
    await openSidebarLink(page,section);
    if(section.source==='^Resumen$') {
      await expect(page).toHaveURL(/\/inicio$/);
      await expect(page.getByRole('heading',{name:'Suscripción',exact:true})).toHaveCount(0);
    } else await expect(page).toHaveURL(/\/suscripcion$/);
  }
  await expect(page.getByRole('heading', { name: 'Suscripción', exact: true })).toBeVisible();
  await expect(page.locator('.plans-grid')).toBeVisible();
}
// Open the existing administration view independently of the plan notice;
// validated cards no longer require any manual plan precheck action.
function paymentMethodsAction() {
  return page.getByRole('button', {name:'Administrar tarjetas',exact:true});
}
async function open(waitForList=true) {
  const disclosure=page.locator('.payment-disclosure');
  // Wait for the automatic check before scrolling to the native summary;
  // otherwise its position can change as the pending notice finishes.
  await expect(page.getByRole('button',{name:'Administrar tarjetas',exact:true,includeHidden:true})).toBeEnabled({timeout:20_000});
  if(await disclosure.getAttribute('open')===null) {
    if(process.env['BILLING_E2E_MOBILE']==='1') await disclosure.locator('summary').tap();
    else await disclosure.locator('summary').click();
  }
  await expect(disclosure).toHaveAttribute('open','');
  await paymentMethodsAction().click();
  await expect(page.getByRole('dialog', { name: 'Métodos de pago' })).toBeVisible();
  if(waitForList) await expect(page.getByText('Cargando métodos de pago…')).toHaveCount(0);
}
async function close() {
  const dialog=page.getByRole('dialog', { name: 'Métodos de pago' });
  await dialog.getByRole('button', { name: 'Cerrar', exact: true }).first().click();
  // Navigation must wait for the observable close, not merely dispatch a click.
  await expect(dialog).toHaveCount(0);
}
async function enterCard() {
  await page.getByRole('dialog').getByRole('button', { name: 'Agregar tarjeta', exact: true }).click();
  await page.getByLabel('Número de tarjeta', { exact: true }).fill('4111111111111111');
  await page.getByLabel('Expiración', { exact: true }).fill('12/99');
  await page.getByLabel('CVC', { exact: true }).fill('123');
  await page.getByLabel('Nombre del tarjetahabiente', { exact: true }).fill('Persona Prueba');
  await page.getByRole('button', { name: 'Verificar tarjeta', exact: true }).click();
}

async function capturePaymentState(name: string) {
  const directory=process.env['BILLING_E2E_VISUAL_DIR'];
  if(!directory) return;
  if(!directory.startsWith('/tmp/algocredito-card-ux/')) throw new Error('Visual evidence requires a temporary test directory.');
  const modal=page.locator('.payment-modal');
  // Never capture card-entry fields, credentials, browser URLs or network data.
  await expect(modal.locator('input')).toHaveCount(0);
  await modal.screenshot({path:resolve(directory,`${name}.png`),animations:'disabled'});
}
// Opt-in UX evidence of the subscription page with synthetic data only.
// Reuses the same temporary-directory guard; the page has no card inputs.
async function captureSubscriptionPage(name: string, withPayments = false) {
  const directory=process.env['BILLING_E2E_VISUAL_DIR'];
  if(!directory) return;
  if(!directory.startsWith('/tmp/algocredito-card-ux/')) throw new Error('Visual evidence requires a temporary test directory.');
  const disclosure=page.locator('.payment-disclosure');
  const opened=withPayments && await disclosure.count()>0 && await disclosure.getAttribute('open')===null;
  if(opened) await disclosure.locator(':scope > summary').click();
  await expect(page.locator('main input[autocomplete^="cc-"]')).toHaveCount(0);
  await page.locator('main').screenshot({path:resolve(directory,`page-${name}.png`),animations:'disabled'});
  if(opened) await disclosure.locator(':scope > summary').click();
}
async function selectPlan(name = 'Esencial') {
  const offer = page.locator('.plan-card').filter({ has: page.getByRole('heading', { name, exact: true }) });
  await offer.getByRole('button', { name: 'Elegir plan', exact: true }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Confirmar contratación', exact: true }).click();
}
function noTechnicalText(text: string) { expect(text).not.toMatch(/TENANT_CREATED|PAYMENT_SETUP_PENDING|\bREADY\b|RECONCILIATION_REQUIRED/); }

test('A/H: prueba sin tarjeta ni contrato no ofrece cancelar/elegir', async () => {
  await billing(); await open();
  await expect(page.getByText('No tienes métodos de pago registrados.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Cancelar suscripción', exact: true })).toHaveCount(0);
  await close();
  for (const button of await page.getByRole('button', { name: 'Elegir plan', exact: true }).all()) await expect(button).toBeDisabled();
  noTechnicalText(await page.locator('main').innerText());
  await captureSubscriptionPage('trial-sin-tarjeta');
});

for (const entry of [
  { id: 'B/D', cards: [card], expected: 'Predeterminada' },
  { id: 'C/E', cards: [{ ...card, predeterminado: false }, { ...card, id: 32, ultimos_4: '4242', predeterminado: false }], expected: 'Activa' },
  { id: 'G', cards: [{ ...card, verificado: false }], expected: 'Sin verificar' }
]) test(`${entry.id}: distingue tarjetas verificadas y predeterminadas del simulador`, async () => {
  update({ cards: entry.cards }); await billing(); await open();
  await expect(page.getByRole('dialog').getByText('Visa •••• 0747')).toBeVisible();
  await expect(page.getByRole('dialog').getByText(entry.expected, { exact: true }).first()).toBeVisible();
  await expect(page.getByText('No tienes métodos de pago registrados.')).toHaveCount(0);
  await close();
  const choose=page.getByRole('button', { name: 'Elegir plan', exact: true }).first();
  if(entry.id==='G') await expect(choose).toBeDisabled();
  else await expect(choose).toBeEnabled();
});

test('F: #21 vuelve a comprobar vigencia antes de contratar aunque la vista era elegible', async () => {
  update({ cards: [card], expiredCard: false }); await billing();
  await expect(page.getByRole('button',{name:'Elegir plan',exact:true}).first()).toBeEnabled();
  update({expiredCard:true});
  const before = read().records.filter(item => item.path === '/api/w/suscripciones' && item.method === 'POST').length;
  await page.locator('.plan-card').first().getByRole('button',{name:'Elegir plan',exact:true}).click();
  await expect(page.locator('#plan-selection-blocked')).toContainText('Tu tarjeta no está disponible para contratar.');
  expect(read().records.filter(item => item.path === '/api/w/suscripciones' && item.method === 'POST')).toHaveLength(before);
  expect(read().subscription).toBeNull(); update({ expiredCard: false });
});

test('automático: planes mensual/anual se habilitan sin abrir tarjetas y la espera protege la selección',async()=>{
  update({cards:[card],fault:{path:'/pago-externo/metodos-pago',delayMs:1000}});
  await billing();
  const choose=page.getByRole('button',{name:'Elegir plan',exact:true}).first();
  await expect(page.locator('#plan-selection-blocked')).toContainText('Comprobando tus métodos');
  await expect(choose).toBeDisabled();
  await expect(choose).toBeEnabled();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(await page.locator('.payment-disclosure').getAttribute('open')).toBeNull();
  await page.getByRole('button',{name:'Anual',exact:true}).click();await expect(choose).toBeEnabled();
  await page.getByRole('button',{name:'Mensual',exact:true}).click();await expect(choose).toBeEnabled();
  update({fault:undefined});
});

test('aptitud desconocida: no se interpreta como lista vacía y Reintentar solo vuelve a leer',async()=>{
  update({cards:[card],fault:{path:'/api/w/clientes/71001/metodo-pago',status:503}});await billing();
  await expect(page.locator('#plan-selection-blocked')).toContainText('No pudimos comprobar tus métodos de pago.');
  await expect(page.getByRole('button',{name:'Elegir plan',exact:true}).first()).toBeDisabled();
  const writes=read().records.filter(item=>item.method==='POST'&&item.path==='/pago-externo/metodos-pago').length;
  update({fault:undefined});await page.getByRole('button',{name:'Reintentar',exact:true}).click();
  await expect(page.getByRole('button',{name:'Elegir plan',exact:true}).first()).toBeEnabled();
  expect(read().records.filter(item=>item.method==='POST'&&item.path==='/pago-externo/metodos-pago')).toHaveLength(writes);
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('sin prueba de verificación: la presencia o predeterminada no habilita un plan',async()=>{
  update({cards:[{...card,verificado:undefined}]});await billing();
  await expect(page.locator('#plan-selection-blocked')).toContainText('Todavía no pudimos confirmar una tarjeta verificada');
  await expect(page.getByRole('button',{name:'Elegir plan',exact:true}).first()).toBeDisabled();
  update({cards:[card]});await page.getByRole('button',{name:'Reintentar',exact:true}).click();
  await expect(page.getByRole('button',{name:'Elegir plan',exact:true}).first()).toBeEnabled();
});

test('C/D/E: seleccionar entre varias tarjetas actualiza predeterminada en AlgoBack', async () => {
  update({ cards: [{ ...card, predeterminado: false },
    { ...card, id: 32, ultimos_4: '4242', predeterminado: false }] });
  await billing(); await open();
  await page.getByRole('dialog').getByRole('button', { name: 'Marcar predeterminada', exact: true }).last().click();
  await expect(page.getByRole('dialog').getByText('Predeterminada', { exact: true })).toBeVisible();
  expect(read().cards.find(method => method.predeterminado)?.id).toBe(32);
  await close();
});

for (const fault of [
  { id: '401/autorización rechazada', status: 401 }, { id: '403', status: 403 }, { id: '409', status: 409 },
  { id: '402', status: 402 }, { id: '429', status: 429 }, { id: '500', status: 500 },
  { id: 'malformada', malformed: true }
]) test(`red #13 ${fault.id}: error visible, termina loading y permite sesión nueva`, async () => {
  update({ cards: [card], fault: { path: '/pago-externo/metodos-pago', status: fault.status, malformed: fault.malformed } });
  await billing(); await open();
  await expect(page.getByRole('dialog').getByRole('alert')).toBeVisible();
  await expect(page.getByRole('dialog').getByRole('button', { name: 'Cerrar', exact: true }).first()).toBeEnabled();
  await expect(page.getByRole('button', { name: 'Verificar nuevamente', exact: true })).toBeEnabled();
  await expect(page.getByText('No tienes métodos de pago registrados.')).toHaveCount(0);
  update({fault:undefined});
  await page.getByRole('button',{name:'Verificar nuevamente',exact:true}).click();
  await expect(page.getByRole('dialog').getByText('Visa •••• 0747')).toBeVisible(); await close();
});

test('timeout browser #13: aborta en 15s y se recupera sin asumir éxito', async () => {
  update({ fault: { path: '/pago-externo/metodos-pago', delayMs: 16_000 } });
  await billing(); await open(false);
  await expect(page.getByRole('dialog').getByRole('alert')).toHaveText(/tardó demasiado/, { timeout: 20_000 });
  await expect(page.getByRole('button', { name: 'Verificar nuevamente', exact: true })).toBeEnabled();
  await close(); update({ fault: undefined });
});

test('Q: borrar una entre varias conserva la otra y confirma la lista remota', async () => {
  update({ cards: [card, { ...card, id: 32, ultimos_4: '4242', predeterminado: false }] });
  await billing(); await open();
  await page.getByRole('dialog').getByRole('button', { name: 'Eliminar', exact: true }).last().click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Eliminar tarjeta', exact: true }).click();
  await expect(page.getByText('Método de pago eliminado')).toBeVisible();
  await expect(page.getByRole('dialog').getByText('Visa •••• 0747')).toBeVisible();
  await expect(page.getByRole('dialog').getByText('Visa •••• 4242')).toHaveCount(0);
  expect(read().cards).toEqual([card]); await close();
  await expect(page.getByRole('button', { name: 'Elegir plan', exact: true }).first()).toBeEnabled();
});

test('R: borrar última tarjeta en trial usa sesión nueva y deja selección bloqueada', async () => {
  update({ cards: [card] }); await billing(); await open();
  await page.getByRole('dialog').getByRole('button', { name: 'Eliminar', exact: true }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Eliminar tarjeta', exact: true }).click();
  await expect(page.getByText('Método de pago eliminado')).toBeVisible();
  expect(read().cards).toEqual([]); await close();
  await expect(page.getByRole('button', { name: 'Elegir plan', exact: true }).first()).toBeDisabled();
});

test('S: TARJETA_EN_USO no borra ni inventa éxito', async () => {
  update({ cards: [card], deleteBlocked: 'TARJETA_EN_USO' }); await billing(); await open();
  await page.getByRole('dialog').getByRole('button', { name: 'Eliminar', exact: true }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Eliminar tarjeta', exact: true }).click();
  await expect(page.getByText('Esta tarjeta está vinculada a tu suscripción y no puede eliminarse mientras siga en uso.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Agregar otra tarjeta', exact: true })).toBeVisible();
  expect(read().cards).toHaveLength(1); await close(); update({ deleteBlocked: undefined });
});

test('alta directa: PAN/CVC solo Browser→simulador, predeterminada y limpieza', async () => {
  update({ cards: [], threeDs: undefined }); await billing(); await open(); await enterCard();
  await expect(page.getByText('Tarjeta registrada correctamente.', { exact: true })).toBeVisible();
  expect(read().cards[0].predeterminado).toBe(true);
  await close();
  expect(paymentPosts.at(-1)).toEqual({ hasDpop: false, hasS2s: false, hasCookie: false,
    bodyKeys: ['cardNumber', 'expiration', 'cvc', 'nombreTarjetahabiente', 'marcarPredeterminado', 'browserInfo'] });
});

test('T/V: method→challenge pendiente; sesión expira, limpia iframe y deja reintentar', async () => {
  update({ cards: [], threeDs: 'pending', shortSession: true }); await billing(); await open(); await enterCard();
  await expect(page.locator('.three-ds-heading')).toBeVisible();
  await capturePaymentState('verification');
  await expect(page.getByText('La verificación ha expirado', { exact: true })).toBeVisible();
  await expect(page.getByRole('dialog').getByRole('alert')).toHaveCount(0);
  await expect(page.locator('iframe')).toHaveCount(0);
  expect(read().cards).toHaveLength(0);
  const writes=read().records.filter(r=>r.method==='POST'&&r.path==='/pago-externo/metodos-pago').length;
  update({shortSession:false});
  await page.getByRole('button',{name:'Verificar nuevamente',exact:true}).click();
  await expect(page.getByRole('dialog').getByRole('button',{name:'Agregar tarjeta',exact:true})).toBeEnabled();
  expect(read().records.filter(r=>r.method==='POST'&&r.path==='/pago-externo/metodos-pago')).toHaveLength(writes);
  await close();
});

test('3DS UX: Method ejecuta el recurso sin un recuadro bancario grande', async () => {
  update({ cards: [], threeDs: 'pending', methodOnlyResponse: true });
  await billing(); await open();
  let release!: () => void;
  const continuing = new Promise<void>(resolve => { release = resolve; });
  const pattern = '**/pago-externo/3ds/*/continuar';
  await page.route(pattern, async route => { await continuing; await route.continue(); });
  try {
    await enterCard();
    const frame = page.locator('iframe');
    await expect(frame).toHaveClass(/three-ds-method/);
    await expect(frame).toHaveAttribute('aria-hidden', 'true');
    await expect(frame).toHaveAttribute('tabindex', '-1');
    const size = await frame.boundingBox();
    expect(size?.width).toBeLessThanOrEqual(1);
    expect(size?.height).toBeLessThanOrEqual(1);
    await expect(page.getByText('Estamos verificando tu tarjeta...', { exact: true })).toBeVisible();
    await expect(page.frameLocator('iframe').locator('html')).toHaveAttribute('data-method-executed', 'true');
    await capturePaymentState('silent-method');
    expect(read().cards).toHaveLength(0);
  } finally { release(); await page.unrouteAll({ behavior: 'wait' }); }
  await expect(page.locator('iframe')).toHaveCount(0);
  await close(); update({ threeDs: undefined, methodOnlyResponse: false });
});

test('3DS UX: Challenge lento permanece visible, accesible e interactivo', async () => {
  update({ cards: [], threeDs: 'pending', methodOnlyResponse: false });
  await billing(); await open();
  let release!: () => void;
  const loading = new Promise<void>(resolve => { release = resolve; });
  const pattern = '**/pagos-3ds/challenge/*';
  await page.route(pattern, async route => { await loading; await route.continue(); });
  try {
    await enterCard();
    await expect(page.getByText('Confirma la operación con tu banco.', { exact: true })).toBeVisible();
    await expect(page.locator('.challenge-loading')).toBeVisible();
    const frame = page.locator('.three-ds-challenge');
    await expect(frame).toBeVisible();
    await expect(frame).not.toHaveAttribute('aria-hidden', 'true');
    await expect(frame).not.toHaveAttribute('tabindex', '-1');
    const size = await frame.boundingBox();
    await expect(frame).toHaveCSS('height', '430px');
    // Firefox reports fractional layout coordinates (429.999969 for 430px).
    expect(Math.round(size!.height)).toBe(430);
    expect(size!.x).toBeGreaterThanOrEqual(0);
    expect(size!.x + size!.width).toBeLessThanOrEqual(page.viewportSize()!.width);
    const reservedHeight = (await page.locator('.payment-modal').boundingBox())!.height;
    await capturePaymentState('challenge-loading');
    release();
    await expect(page.locator('.challenge-loading')).toHaveCount(0);
    await page.frameLocator('.three-ds-challenge').getByRole('button', { name: 'Confirmar con banco simulado' }).click();
    await expect(page.frameLocator('.three-ds-challenge').getByRole('button', { name: 'Respuesta enviada al simulador' })).toBeVisible();
    expect((await page.locator('.payment-modal').boundingBox())!.height).toBe(reservedHeight);
    await capturePaymentState('challenge-interactive');
    expect(read().cards).toHaveLength(0); // Interaction/load is never approval.
  } catch(error) {
    // Only stage metadata, never session IDs, URLs, headers or card data.
    console.log('Held challenge diagnostic',JSON.stringify({frames:page.frames().map(frame=>{
      const url=frame.url();return url==='about:blank'?'blank':url.includes('/pagos-3ds/method/')?'method'
        :url.includes('/pagos-3ds/challenge/')?'challenge':'other';
    }),loadingCount:await page.locator('.challenge-loading').count()}));
    throw error;
  } finally { release(); await page.unrouteAll({ behavior: 'wait' }); }
  await close(); await expect(page.locator('iframe')).toHaveCount(0);
  update({ threeDs: undefined });
});

test('3DS UX: cancelar Method en carga descarta el resultado tardío sin repetir el alta', async () => {
  update({ cards: [], threeDs: 'pending', methodOnlyResponse: true });
  await billing(); await open();
  let release!: () => void;
  const loading = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/pagos-3ds/method-form/*', async route => { await loading; await route.continue(); });
  const before = paymentPosts.length;
  try {
    await enterCard();
    await expect(page.getByText('Estamos verificando tu tarjeta...', { exact: true })).toBeVisible();
    await close();
    await expect(page.locator('iframe')).toHaveCount(0);
    await expect(page.getByText('Tarjeta registrada correctamente.', { exact: true })).toHaveCount(0);
    expect(paymentPosts).toHaveLength(before + 1);
    expect(read().cards).toHaveLength(0);
  } finally { release(); await page.unrouteAll({ behavior: 'wait' }); }
  update({ threeDs: undefined, methodOnlyResponse: false });
});

test('3DS UX: error de continuación termina progreso sin aprobación ficticia', async () => {
  update({ cards: [], threeDs: 'pending', methodOnlyResponse: true,
    fault: { path: '/pago-externo/3ds/sid_local_0001/continuar', status: 503 } });
  await billing(); await open(); await enterCard();
  await expect(page.getByRole('dialog').getByRole('alert')).toBeVisible();
  await expect(page.getByRole('button',{name:'Verificar nuevamente',exact:true})).toBeEnabled();
  await expect(page.locator('iframe')).toHaveCount(0);
  await expect(page.getByText('Tarjeta registrada correctamente.', { exact: true })).toHaveCount(0);
  expect(read().cards).toHaveLength(0);
  await close(); update({ threeDs: undefined, methodOnlyResponse: false, fault: undefined });
});

test('V: 3DS rechazado no crea ni selecciona método', async () => {
  update({ cards: [], threeDs: 'reject' }); await billing(); await open(); await enterCard();
  await expect(page.getByRole('dialog').getByRole('alert')).toHaveText(/fue rechazada/);
  expect(read().cards).toHaveLength(0); await close();
});

test('T/U: 3DS aprobado crea y marca nueva tarjeta, sin duplicar continuar', async () => {
  update({ cards: [], threeDs: 'approve' }); await billing(); await open();
  const before = read().records.filter(item => item.path.endsWith('/continuar')).length;
  await enterCard(); await expect(page.getByText('Tarjeta registrada correctamente.', { exact: true })).toBeVisible();
  expect(read().cards).toEqual([{ id: 42, marca: 'visa', ultimos_4: '4242', predeterminado: true,verificado:true }]);
  expect(read().records.filter(item => item.path.endsWith('/continuar'))).toHaveLength(before + 1);
  await close(); update({ threeDs: undefined });
});

test('methodFormUrl real: aprobación simulada se confirma por estado y lista, nunca por load', async () => {
  update({cards:[],threeDs:'approve',methodOnlyResponse:true});await billing();await open();
  const before=read().records.filter(item=>item.path.endsWith('/continuar')).length;
  await enterCard();await expect(page.getByText('Tarjeta registrada correctamente.',{exact:true})).toBeVisible();
  expect(read().cards).toEqual([{id:42,marca:'visa',ultimos_4:'4242',predeterminado:true,verificado:true}]);
  expect(read().records.filter(item=>item.path.endsWith('/continuar'))).toHaveLength(before+1);
  await close();update({threeDs:undefined,methodOnlyResponse:false});
});

test('UX: confirmación compacta guía a planes sin contratar, desktop y viewport móvil', async () => {
  update({cards:[],threeDs:'approve',methodOnlyResponse:true,confirmationLagReads:1});await billing();await open();
  const subscriptions=read().records.filter(item=>item.method==='POST'&&item.path==='/api/w/suscripciones').length;
  const charges=read().records.filter(item=>item.path.endsWith('/cobrar')).length;
  await enterCard();await expect(page.getByText('Confirmando registro',{exact:true})).toBeVisible();
  const progressModal=page.locator('.payment-modal');
  await expect(progressModal).toHaveClass(/is-progress/);
  await expect(async()=> {
    const box=await progressModal.boundingBox();expect(box).not.toBeNull();
    expect(box!.width).toBeLessThanOrEqual(480);expect(box!.height).toBeLessThan(500);
  }).toPass();
  await capturePaymentState('confirming');
  await expect(page.getByText('Tarjeta registrada correctamente.',{exact:true})).toBeVisible();
  await expect(page.locator('.registered-card')).toHaveText('Visa •••• 4242');
  await expect(page.locator('.terminal')).not.toContainText('AlgoBack');
  const modal=page.locator('.payment-modal');
  await expect(modal).toHaveClass(/is-outcome/);
  // Wait for the short CSS width transition, never for payment/network success.
  await expect(async()=> {
    const box=await modal.boundingBox();expect(box).not.toBeNull();
    expect(box!.width).toBeLessThanOrEqual(480);expect(box!.height).toBeLessThan(460);
    expect(await modal.evaluate(element=>element.scrollWidth<=element.clientWidth)).toBe(true);
  }).toPass();
  await capturePaymentState('success');
  await modal.getByRole('button',{name:'Elegir plan',exact:true}).click();
  await expect(page.getByRole('dialog',{name:'Métodos de pago'})).toHaveCount(0);
  await expect(page.getByRole('heading',{name:'Planes disponibles',exact:true})).toBeInViewport();
  await expect(page.locator('#planes-disponibles')).toBeFocused();
  expect(read().subscription).toBeNull();
  expect(read().records.filter(item=>item.method==='POST'&&item.path==='/api/w/suscripciones')).toHaveLength(subscriptions);
  expect(read().records.filter(item=>item.path.endsWith('/cobrar'))).toHaveLength(charges);
  update({threeDs:undefined,methodOnlyResponse:false,confirmationLagReads:0});
});

test('3DS aprobada con lista tardía sincroniza, conserva tarjeta tras recarga y no duplica alta', async () => {
  update({cards:[],threeDs:'approve',methodOnlyResponse:true,confirmationLagReads:2});await billing();await open();
  const before=read().records.filter(item=>item.method==='POST'&&item.path==='/pago-externo/metodos-pago').length;
  await enterCard();
  await expect(page.getByText('Tarjeta verificada. Actualizando métodos de pago...',{exact:true})).toBeVisible();
  await expect(page.getByText('Tarjeta registrada correctamente.',{exact:true})).toBeVisible();
  expect(read().records.filter(item=>item.method==='POST'&&item.path==='/pago-externo/metodos-pago')).toHaveLength(before+1);
  await close();await page.reload();await expect(page.getByRole('heading',{name:'Suscripción',exact:true})).toBeVisible();
  await open();await expect(page.getByText('Visa •••• 4242',{exact:true})).toBeVisible();await close();
  expect(read().records.filter(item=>item.method==='POST'&&item.path==='/pago-externo/metodos-pago')).toHaveLength(before+1);
  update({threeDs:undefined,methodOnlyResponse:false,confirmationLagReads:0});
});

test('3DS aprobada con fallos de lectura queda pendiente y recupera con sesión nueva sin registro repetido', async () => {
  update({cards:[],threeDs:'approve',methodOnlyResponse:true,confirmationFailures:3});await billing();await open();
  const before=read().records.filter(item=>item.method==='POST'&&item.path==='/pago-externo/metodos-pago').length;
  await enterCard();
  await expect(page.getByText(/La tarjeta fue verificada, pero todavía no pudimos actualizar/)).toBeVisible();
  await capturePaymentState('pending');
  await expect(page.getByRole('dialog').getByRole('alert')).toHaveCount(0);
  await page.getByRole('button',{name:'Consultar métodos de pago',exact:true}).click();
  await expect(page.getByText('Tarjeta registrada correctamente.',{exact:true})).toBeVisible();
  expect(read().records.filter(item=>item.method==='POST'&&item.path==='/pago-externo/metodos-pago')).toHaveLength(before+1);
  await close();update({threeDs:undefined,methodOnlyResponse:false,confirmationFailures:0});
});

test('consentimiento: anual muestra precio del período y cancelar no crea ni cobra',async()=>{
  update({cards:[card]});await billing();
  await page.getByRole('button',{name:'Anual',exact:true}).click();
  const plan=page.locator('.plan-card').filter({has:page.getByRole('heading',{name:'Esencial',exact:true})});
  await expect(plan.locator('.price')).toContainText('120');await expect(plan.locator('.price')).toContainText('/ año');
  const before=read().records.filter(item=>item.method==='POST'&&(item.path==='/api/w/suscripciones'||item.path.endsWith('/cobrar'))).length;
  await plan.getByRole('button',{name:'Elegir plan',exact:true}).click();
  const dialog=page.getByRole('alertdialog');
  await expect(dialog.getByRole('heading',{name:'Confirmar contratación'})).toBeVisible();
  await expect(dialog.locator('.confirm-summary')).toContainText('Precio base del período');
  await expect(dialog.locator('.confirm-summary')).toContainText('120');
  await expect(dialog.locator('.confirm-summary')).toContainText('importe final no cotizado');
  await dialog.getByRole('button',{name:'Cancelar',exact:true}).click();
  expect(read().subscription).toBeNull();
  expect(read().records.filter(item=>item.method==='POST'&&(item.path==='/api/w/suscripciones'||item.path.endsWith('/cobrar')))).toHaveLength(before);
  await page.getByRole('button',{name:'Mensual',exact:true}).click();
});

test('flujo #21→#2→#7→#4/#8: alta y cobro simulado antes de acceso activo', async () => {
  await billing(); await open(); await close(); await selectPlan();
  await expect(page.getByRole('button', { name: 'Cancelar suscripción', exact: true })).toBeVisible();
  expect(read().subscription?.estado).toBe('activa');
  expect(read().initialPaid).toBe(true);
  expect(read().records.filter(item=>item.path.endsWith('/cobrar'))).toHaveLength(1);
  const records = read().records;
  const createIndex = records.findIndex(item => item.path === '/api/w/suscripciones' && item.method === 'POST');
  expect(records.slice(0, createIndex).some(item => item.path === '/api/w/clientes/71001/metodo-pago')).toBe(true);
  expect(records[createIndex].bodyKeys.sort()).toEqual(['ciclo', 'plan', 'referencia_externa', 'tenant_id']);
  noTechnicalText(await page.locator('main').innerText());
  await captureSubscriptionPage('activa-con-pagos', true);
});

test('P: suscripción vigente muestra Plan actual y bloquea cambios sin cotización previa', async () => {
  const before=read().records.length;
  await page.getByRole('button', { name: 'Anual', exact: true }).click();
  await expect(page.getByRole('button',{name:'Plan actual',exact:true})).toBeDisabled();
  for(const button of await page.getByRole('button',{name:'Cambiar de plan',exact:true}).all()) await expect(button).toBeDisabled();
  await expect(page.locator('#plan-selection-blocked')).toContainText('confirmar previamente los importes');
  expect(read().records.slice(before).some(item=>item.method==='POST'&&item.path.endsWith('/plan'))).toBe(false);
  expect(read().subscription?.plan).toBe('esencial');
});

test('P seguridad: un consumidor manipulado no evade la guarda backend de cambio de plan', async () => {
  const before=read().records.filter(item=>item.method==='POST'&&(item.path.endsWith('/plan')||item.path==='/api/w/suscripciones')).length;
  const pattern=`${ready.uiOrigin}/api/subscription/billing*`;
  await page.route(pattern,async route=>{
    if(route.request().method()!=='GET'){await route.continue();return;}
    const response=await route.fetch();const body=await response.json();
    body.subscriptionLinked=false;body.provisioningStatus='TENANT_CREATED';body.freshness='ABSENT';
    if(body.selectionPreview) body.selectionPreview={...body.selectionPreview,mode:'CREATE',canSubmit:true,blockedReason:null,
      firstChargeOn:null,methodId:31,paymentMethod:'Visa ****0747'};
    await route.fulfill({response,json:body});
  });
  try {
    await billing();
    const plan=page.locator('.plan-card').filter({has:page.getByRole('heading',{name:'Profesional',exact:true})});
    await expect(plan.getByRole('button',{name:'Elegir plan',exact:true})).toBeEnabled();
    await plan.getByRole('button',{name:'Elegir plan',exact:true}).click();
    const rejected=page.waitForResponse(response=>response.url().endsWith('/api/subscription/billing/plan')&&response.status()===409);
    await page.getByRole('alertdialog').getByRole('button',{name:'Confirmar contratación',exact:true}).click();
    const response=await rejected;
    expect((await response.json()).code).toBe('ALGOBACK_PLAN_CHANGE_REVIEW_REQUIRED');
    expect(read().records.filter(item=>item.method==='POST'&&(item.path.endsWith('/plan')||item.path==='/api/w/suscripciones'))).toHaveLength(before);
    expect(read().subscription?.plan).toBe('esencial');
  } finally {await page.unroute(pattern);}
  await billing();
});

test('N: pago inicial confirmado no ofrece un segundo cobro manual', async () => {
  const before=read().records.filter(item=>item.path.endsWith('/cobrar')).length;
  await billing();
  await expect(page.getByRole('button',{name:'Pagar ahora',exact:true})).toHaveCount(0);
  expect(read().initialPaid).toBe(true);
  expect(read().records.filter(item=>item.path.endsWith('/cobrar'))).toHaveLength(before);
});

test('J/O: cancelar renovación y reactivar usan estados confirmados', async () => {
  await page.getByRole('button', { name: 'Cancelar suscripción', exact: true }).click();
  const cancellationResponse=page.waitForResponse(response=>response.url().endsWith('/api/subscription/billing/plan/cancel')&&response.request().method()==='POST');
  await page.getByRole('alertdialog').getByRole('button', { name: 'Solicitar cancelación', exact: true }).click();
  expect((await cancellationResponse).status()).toBe(200);
  await expect(page.getByRole('button', { name: 'Reactivar suscripción', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Cancelar suscripción', exact: true })).toHaveCount(0);
  expect(read().subscription?.estado).toBe('cancelada_pendiente');
  await captureSubscriptionPage('cancelacion-programada');
  await page.getByRole('button', { name: 'Reactivar suscripción', exact: true }).click();
  const reactivationResponse=page.waitForResponse(response=>response.url().endsWith('/api/subscription/billing/plan/resume')&&response.request().method()==='POST');
  await page.getByRole('alertdialog').getByRole('button', { name: 'Reactivar', exact: true }).click();
  expect((await reactivationResponse).status()).toBe(200);
  await expect(page.getByRole('button', { name: 'Cancelar suscripción', exact: true })).toBeVisible();
  expect(read().subscription?.estado).toBe('activa');
});

for (const estado of ['cancelada', 'suspendida', 'vencida', 'expirada'])
  test(`K/L/M: ${estado} no ofrece cancelar ni elegir; respeta modo consulta`, async () => {
    const mutationCount=read().records.filter(item=>item.method==='POST').length;
    update({ subscription: { ...read().subscription!, estado } }); await billing();
    expect(read().subscription?.estado,'Simulator must retain the injected authoritative state').toBe(estado);
    await expect(page.getByRole('button', { name: 'Cancelar suscripción', exact: true })).toHaveCount(0);
    await expect(page.getByText('Tu espacio está en modo de solo consulta')).toBeVisible();
    for (const button of await page.getByRole('button', { name: 'Elegir plan', exact: true }).all()) await expect(button).toBeDisabled();
    if (estado === 'suspendida') await expect(page.getByRole('button', { name: 'Reactivar suscripción', exact: true })).toBeVisible();
    if(estado==='cancelada') {
      await page.getByRole('button',{name:'Actualizar estado',exact:true}).click();
      await expect(page.getByText('Tu suscripción fue cancelada.',{exact:true}).first()).toBeVisible();
      await expect(page.getByRole('button',{name:'Actualizar estado',exact:true})).toBeEnabled();
      expect(read().records.filter(item=>item.method==='POST')).toHaveLength(mutationCount);
    }
    if(estado==='cancelada'||estado==='expirada') {
      const readsBefore=read().records.filter(item=>item.method==='POST').length;
      const disclosure=page.locator('.payment-disclosure');
      if(await disclosure.getAttribute('open')===null) await disclosure.locator(':scope > summary').click();
      await page.getByRole('button',{name:'Consultar tarjeta',exact:true}).click();
      const dialog=page.getByRole('dialog');
      await expect(dialog.getByText(/Verificación no informada/)).toBeVisible();
      await expect(dialog.getByRole('button',{name:'Agregar tarjeta',exact:true})).toHaveCount(0);
      await expect(dialog.getByRole('button',{name:'Eliminar',exact:true})).toHaveCount(0);
      await close();
      expect(read().records.filter(item=>item.method==='POST')).toHaveLength(readsBefore);
    }
    noTechnicalText(await page.locator('main').innerText());
  });

test('seguridad: DPoP/HMAC presentes, sp_ no persiste y administración inaccesible', async () => {
  expect(subscriptionPosts.length).toBeGreaterThan(5);
  expect(subscriptionPosts.every(item => item.hasDpop && item.hasCredentials && !item.containsCard)).toBe(true);
  expect(read().records.filter(item => item.path.startsWith('/api/w/')).every(item => item.hmacValid)).toBe(true);
  const persisted = await page.evaluate(() => [localStorage, sessionStorage].flatMap(storage =>
    Array.from({ length: storage.length }, (_, i) => storage.getItem(storage.key(i)!) ?? '')).join(' '));
  expect(persisted).not.toContain('sp_local_'); expect(persisted).not.toContain('4111111111111111');
  const denied = await context.request.post(`${ready.uiOrigin}/internal/platform/tenants/${ready.tenantId}/subscription/algoback-link`,
    { data: { externalSubscriptionId: 72001, reason: 'Browser must not administer' } });
  expect([401, 403, 404]).toContain(denied.status());
  const dbUrl = JSON.parse(readFileSync(resolve(work!, 'database.json'), 'utf8')).url;
  const pool = new pg.Pool({ connectionString: dbUrl });
  const sql = await pool.connect();
  try {
    await sql.query('BEGIN'); await sql.query("SELECT set_config('app.tenant_id',$1,true)", [ready.tenantId]);
    const events = await sql.query('SELECT action,metadata FROM audit_logs WHERE tenant_id=$1', [ready.tenantId]);
    expect(events.rows.some(row => row.action === 'ALGOBACK_SUBSCRIPTION_CREATED')).toBe(true);
    expect(events.rows.some(row => row.action === 'ALGOBACK_CANCELLATION_REQUESTED')).toBe(true);
    expect(events.rows.some(row => row.action === 'ALGOBACK_SUBSCRIPTION_ACTIVATED')).toBe(true);
    const audit = JSON.stringify(events.rows);
    expect(audit).not.toContain('sp_local_'); expect(audit).not.toContain('4111111111111111'); expect(audit).not.toContain('"cvc"');
    await sql.query('ROLLBACK');
  } finally { sql.release(); await pool.end(); }
});

test('sesión AlgoCrédito vencida: vuelve a acceso sin dejar loading permanente', async () => {
  const dbUrl = JSON.parse(readFileSync(resolve(work!, 'database.json'), 'utf8')).url;
  const pool = new pg.Pool({ connectionString: dbUrl });
  const sql = await pool.connect();
  try {
    await sql.query('BEGIN'); await sql.query("SELECT set_config('app.tenant_id',$1,true)", [ready.tenantId]);
    await sql.query('UPDATE auth_sessions SET expires_at=now()-interval \'1 second\',refresh_expires_at=now()-interval \'1 second\' WHERE tenant_id=$1', [ready.tenantId]);
    await sql.query('COMMIT');
  } finally { sql.release(); await pool.end(); }
  await page.goto(`${ready.uiOrigin}/suscripcion`);
  await expect(page).toHaveURL(/\/acceso/);
  await expect(page.getByRole('button', { name: /Entrar a mi cuenta/ })).toBeVisible();
});
