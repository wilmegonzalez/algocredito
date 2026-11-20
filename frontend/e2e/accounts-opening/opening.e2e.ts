import { test, expect, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { openSidebarLink } from '../navigation';

const work = process.env['ONBOARDING_E2E_WORK'];
if (!work?.startsWith('/tmp/algocredito-onboarding-e2e.')) throw new Error('Use el harness desechable.');
const ready = JSON.parse(readFileSync(resolve(work, 'ready.json'), 'utf8')) as {
  uiOrigin: string; accounts: Record<string, {username:string;password:string}>;
};
async function respectApiBudget(page:Page){
 const probe=await page.request.get(`${ready.uiOrigin}/api/platform/config`);const headers=probe.headers();
 if(Number(headers['ratelimit-remaining'])<150)await page.waitForTimeout((Number(headers['ratelimit-reset'])+1)*1000);
}
async function navigate(page: Page) {
  await expect(page.locator('.sidebar')).toBeAttached();
  const menu=page.getByRole('button',{name:'Abrir menú',exact:true});
  if (await menu.isVisible() && !/mobile-open/.test(await page.locator('.sidebar').getAttribute('class') ?? '')) await menu.click();
  await openSidebarLink(page,/^Cuentas de clientes$/);
}

test('3B: identificación, requisitos y registro sin navegación ni efectos monetarios, responsive', async ({page},info) => {
  const credentials=ready.accounts[info.project.name]!;
  const errors:string[]=[];const writes:string[]=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.on('request',r=>{if (r.method()==='POST') writes.push(new URL(r.url()).pathname);});
  await page.route('**/*',route=>new URL(route.request().url()).hostname==='127.0.0.1'?route.continue():route.abort());
  await respectApiBudget(page);
  await page.goto(`${ready.uiOrigin}/acceso`);
  await page.getByLabel(/Correo electrónico o usuario/i).fill(credentials.username);
  await page.locator('input[name="password"][autocomplete="current-password"]').fill(credentials.password);
  await page.getByRole('button',{name:/Iniciar sesión/i}).click();
  await expect(page).not.toHaveURL(/\/acceso(?:\?|$)/);
  await navigate(page);
  await page.getByRole('main').getByRole('link',{name:'Configuración de cuentas',exact:true}).click();
  await page.getByRole('tab',{name:/^Productos de cuentas/}).click();
  await page.getByTestId('product-new').click();
  const product=page.getByRole('dialog',{name:'Nuevo producto'});
  await product.getByTestId('product-code').fill('APERTURA');
  await product.getByTestId('product-name').fill('Ahorro presencial');
  await product.getByLabel('Exigir documento de identidad vigente').uncheck();
  const created=page.waitForResponse(r=>r.url().endsWith('/api/accounts/products')&&r.request().method()==='POST');
  await product.getByTestId('product-save').click();expect((await created).status()).toBe(201);
  await page.getByRole('link',{name:'Ir a Cuentas de clientes'}).click();
  await page.getByTestId('accounts-open').click();
  const opening=page.getByRole('dialog',{name:'Solicitar apertura'});
  await expect(opening.getByTestId('opening-submit')).toBeDisabled();
  const input0=opening.getByTestId('opening-client-search');await input0.fill('Lucía');
  await opening.getByRole('button',{name:'Buscar',exact:true}).click();
  // La búsqueda y sus resultados son bloques sucesivos: nunca se superponen.
  const results=opening.getByRole('radiogroup',{name:'Clientes aprobados'});await expect(results).toBeVisible();
  const field=(await opening.getByTestId('opening-client-search').boundingBox())!,list=(await results.boundingBox())!;
  expect(list.y).toBeGreaterThanOrEqual(field.y+field.height);
  expect(await input0.evaluate(e=>getComputedStyle(e).borderRadius)).not.toBe('0px');
  await opening.getByLabel(/Lucía Ahorro/).click();
  await expect(opening.getByTestId('opening-client-selected')).toContainText('Lucía Ahorro');
  await expect(opening.getByTestId('opening-conditions')).toContainText('Sucursal principal');
  await expect(opening.getByTestId('opening-conditions')).toContainText('Sin condiciones de remuneración vigentes');
  await expect(opening.getByTestId('opening-submit')).toBeEnabled();
  // Cambiar de titular vuelve a la búsqueda sin perder los resultados.
  await opening.getByRole('button',{name:'Cambiar',exact:true}).click();
  await expect(opening.getByTestId('opening-submit')).toBeDisabled();await expect(opening.getByTestId('opening-submit-hint')).toContainText('Elige al titular');
  await opening.getByLabel(/Lucía Ahorro/).click();await expect(opening.getByTestId('opening-submit')).toBeEnabled();
  expect(await opening.evaluate(e=>{const r=e.getBoundingClientRect();return r.left>=0&&r.right<=innerWidth&&e.scrollWidth<=e.clientWidth+1;})).toBe(true);
  await opening.screenshot({path:process.env['CLIENT_LIFECYCLE_CAPTURE_DIR']?resolve(process.env['CLIENT_LIFECYCLE_CAPTURE_DIR'],`${info.project.use.browserName}-${info.project.name}-apertura-presencial.png`):info.outputPath('apertura-presencial.png')});
  await opening.getByRole('button',{name:'Cambiar',exact:true}).click();
  await opening.getByTestId('opening-new-client').click();
  const client=page.getByRole('dialog',{name:'Nuevo cliente'});
  await client.locator('[name="firstName"]').fill('María');await client.locator('[name="lastName"]').fill('Visita');
  await client.locator('[name="documentType"]').selectOption('PASSPORT');
  await client.locator('[name="documentNumber"]').fill('V'+Date.now());
  await client.locator('[name="issuingCountry"]').fill('DO');await client.locator('[name="phone"]').fill('8095550133');
  await client.locator('[name="email"]').fill('visita@example.test');
  // El cuerpo se lee al llegar: el modal cambia de vista enseguida y la respuesta deja de estar disponible.
  const saved=page.waitForResponse(r=>r.url().endsWith('/api/clients')&&r.request().method()==='POST').then(async r=>({status:r.status(),body:await r.json() as {approvalStatus:string}}));
  await client.getByRole('button',{name:'Guardar cliente',exact:true}).click();
  const result=await saved; expect(result.status).toBe(201);
  const customer=result.body;
  // Preserve the existing customer policy: OWNER may register an already approved customer.
  if (customer.approvalStatus === 'APPROVED') {
    await expect(opening.getByTestId('opening-conditions')).toContainText('Requisitos comprobados');
    await expect(opening.getByTestId('opening-submit')).toBeEnabled();
  } else {
    expect(customer.approvalStatus).toBe('PENDING_APPROVAL');
    await expect(opening.getByTestId('opening-client-pending')).toContainText('No se ha reservado cupo');
    await expect(opening.getByTestId('opening-submit')).toBeDisabled();
  }
  expect(writes.some(p=>p.endsWith('/review'))).toBe(false);
  expect(writes.filter(p=>p==='/api/clients').length).toBe(1);
  expect(writes.some(p=>p==='/api/accounts'||/\/deposits|\/withdrawals|\/payments|\/transfers/.test(p))).toBe(false);
  expect(errors).toEqual([]);
});

// Real app + runtime roles + disposable PostgreSQL. No eligibility or decision mocks.
test('cliente existente: requisitos anticipados → socio → documento → retorno → apertura y aprobación independiente',async({page,browser},info)=>{
 const fixtures=JSON.parse(readFileSync(resolve(work!,'ready.json'),'utf8'));
 const fixture=fixtures.accounts[info.project.name];const seed=fixture.accounts160;
 const accountWrites:string[]=[];page.on('request',r=>{if(r.method()==='POST'&&new URL(r.url()).pathname==='/api/accounts')accountWrites.push(r.url());});
 async function login(target:Page,who:{username:string;password:string}){
  await target.goto(`${ready.uiOrigin}/acceso`);await target.getByLabel(/Correo electrónico o usuario/i).fill(who.username);await target.locator('input[name="password"][autocomplete="current-password"]').fill(who.password);await target.getByRole('button',{name:/Iniciar sesión/i}).click();await expect(target.locator('.sidebar')).toBeAttached();
 }
 async function capture(label:string,target=page){
  const bounds=await target.evaluate(()=>({width:document.documentElement.clientWidth,scroll:document.documentElement.scrollWidth,outside:[...document.querySelectorAll('main *')].filter(e=>{const r=e.getBoundingClientRect();return r.width>0&&r.right>innerWidth+1;}).slice(0,5).map(e=>e.tagName+'.'+e.className)}));

  const file=process.env['CLIENT_LIFECYCLE_CAPTURE_DIR']?resolve(process.env['CLIENT_LIFECYCLE_CAPTURE_DIR'],`${info.project.use.browserName}-${info.project.name}-${label}.png`):info.outputPath(label+'.png');await target.screenshot({path:file,fullPage:true});
  expect(bounds.scroll<=bounds.width+1,'sin desbordamiento horizontal '+JSON.stringify(bounds)).toBe(true);
 }
 await page.route('**/*',route=>new URL(route.request().url()).hostname==='127.0.0.1'?route.continue():route.abort());
 // Honor the existing per-IP API budget instead of relaxing it for this flow.
 await respectApiBudget(page);
 await login(page,fixture);
 await page.goto(`${ready.uiOrigin}/administracion/numeraciones`);await page.getByRole('button',{name:/Socios/}).click();await page.getByLabel('Formato',{exact:true}).fill('SOC-{YYYY}-{BRANCH}-{SEQ:6}');await page.getByLabel('Cuándo reiniciar el consecutivo').selectOption('NONE');await page.getByRole('button',{name:'Comprobar formato',exact:true}).click();await expect(page.locator('.preview strong')).toContainText(/^SOC-/);const numberSaved=page.waitForResponse(r=>r.url().endsWith('/api/numbering')&&r.request().method()==='PUT');await page.getByRole('button',{name:'Guardar formato',exact:true}).click();expect((await numberSaved).status()).toBe(200);await capture('00-numeracion-socios');
 await navigate(page);
 await page.getByRole('main').getByRole('link',{name:'Configuración de cuentas',exact:true}).click();await page.getByRole('tab',{name:/Productos de cuentas/}).click();await page.getByTestId('product-new').click();
 const product=page.getByRole('dialog',{name:'Nuevo producto'});await product.getByTestId('product-code').fill('MEM-'+info.project.name.toUpperCase());await product.getByTestId('product-name').fill('Ahorro socios documental');await product.getByLabel('Exigir afiliación vigente (socio)').check();await product.getByLabel('Exigir documento de identidad vigente').check();await product.locator('[name="minDueDiligenceLevel"]').selectOption('STANDARD');
 const created=page.waitForResponse(r=>r.url().endsWith('/api/accounts/products')&&r.request().method()==='POST');await product.getByTestId('product-save').click();const productResponse=await created;expect(productResponse.status()).toBe(201);const savedProduct=await productResponse.json();
 await page.goto(`${ready.uiOrigin}/clientes/${seed.clientId}`);await page.locator('#client-tab-accounts').click();await page.locator('#client-opening-product').selectOption(savedProduct.id);
 await expect(page.getByTestId('client-opening-submit')).toBeDisabled();await expect(page.getByTestId('client-opening-requirement')).toContainText('afiliación vigente');await capture('01-requisito-anticipado');await page.emulateMedia({colorScheme:'dark'});await capture('01-requisito-anticipado-oscuro');await page.emulateMedia({colorScheme:'light'});expect(accountWrites).toHaveLength(0);
 await navigate(page);await page.getByTestId('accounts-open').click();const opening=page.getByRole('dialog',{name:'Solicitar apertura'});
 await opening.getByTestId('opening-client-search').fill('Lucía');await opening.getByRole('button',{name:'Buscar',exact:true}).click();await opening.getByLabel(/Lucía Ahorro/).click();
 const requirement=opening.getByTestId('opening-requirement').filter({hasText:'Ahorro socios documental'});await requirement.getByRole('button',{name:'Registrar o revisar socio'}).click();
 const completion=opening.getByTestId('opening-completion');await expect(completion).toBeVisible();await completion.getByLabel('Fecha de ingreso como socio').fill('2026-01-01');await expect(completion).toContainText('El número de socio se asigna automáticamente');
 const membership=page.waitForResponse(r=>r.url().endsWith(`/clients/${seed.clientId}/affiliations`)&&r.request().method()==='POST');await completion.getByRole('button',{name:'Registrar como socio',exact:true}).click();const membershipResponse=await membership;expect(membershipResponse.status()).toBe(201);expect((await membershipResponse.json()).memberReference).toMatch(/^SOC-[0-9]{4}-[A-Z0-9_-]+-000001$/);await expect(completion).toContainText('Vigente');expect(accountWrites).toHaveLength(0);await capture('02-socio-registrado');
 await completion.getByRole('button',{name:'Volver a la apertura y comprobar'}).click();await requirement.getByRole('button',{name:'Completar en el expediente'}).click();
 await expect(page).toHaveURL(new RegExp(`/clientes/${seed.clientId}\\?`));await expect(page.locator('#client-panel-documents')).toBeVisible();
 const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j5JkAAAAASUVORK5CYII=','base64');
 await page.locator('#client-panel-documents input[type="file"]').setInputFiles({name:'identidad-sintetica.png',mimeType:'image/png',buffer:png});await page.getByRole('button',{name:'Guardar anverso',exact:true}).click();
 const uploaded=page.waitForResponse(r=>r.url().includes(`/clients/${seed.clientId}/documents/FRONT`)&&r.request().method()==='PUT');await page.getByRole('alertdialog').getByRole('button',{name:'Guardar versión',exact:true}).click();expect((await uploaded).status()).toBe(201);await expect(page.locator('.document-grid p').filter({hasText:'identidad-sintetica.png'})).toBeVisible();await capture('03-documento-versionado');
 await page.getByRole('link',{name:'Volver a la apertura y comprobar'}).click();await expect(opening).toBeVisible();await expect(opening.getByTestId('opening-submit')).toBeDisabled();await requirement.getByRole('button',{name:'Completar cumplimiento'}).click();
 await completion.getByTestId('compliance-prepare').click();await expect(completion.locator('[name="riskRating"]')).toHaveValue('');await expect(completion.getByTestId('compliance-save')).toBeDisabled();
 await completion.locator('[name="nationality"]').selectOption({label:'República Dominicana'});await completion.locator('[name="residenceCountry"]').selectOption({label:'República Dominicana'});await completion.locator('[name="pepStatus"]').selectOption('NOT_PEP');await completion.locator('[name="riskRating"]').selectOption('MEDIUM');await completion.locator('[name="economicActivity"]').fill('Actividad comercial sintética verificada');await completion.locator('[name="sourceOfFunds"]').selectOption('BUSINESS');await completion.locator('[name="expectedMonthlyBand"]').selectOption('UP_TO_100K');await completion.locator('[name="dueDiligenceLevel"]').selectOption('STANDARD');await completion.locator('[name="assessment"]').fill('Se examinó identidad sintética y origen de fondos, volumen y verificación PEP sin coincidencias. Riesgo medio por la actividad declarada.');await completion.locator('[name="nextReviewOn"]').fill('2030-01-01');await completion.locator('[name="identityDocumentId"]').selectOption({index:1});await capture('04-evaluacion-explicita');
 const preparedResponse=page.waitForResponse(r=>r.url().endsWith(`/clients/${seed.clientId}/compliance-profile`)&&r.request().method()==='POST');await completion.getByTestId('compliance-save').click();expect((await preparedResponse).status()).toBe(201);await expect(completion.getByTestId('compliance-self-review')).toBeVisible();await expect(completion.getByTestId('compliance-approve')).toHaveCount(0);
 const initialQueue=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/clients/compliance-reviews');await completion.getByRole('link',{name:'Bandeja de revisión de cumplimiento',exact:true}).click();await expect(page.getByRole('heading',{name:'Revisión de cumplimiento',exact:true})).toBeVisible();const queuePath='/api/clients/compliance-reviews';
 const queue=await initialQueue;expect(queue.status()).toBe(200);
 const queueData=await queue.json();expect(queueData.total).toBeGreaterThan(0);expect(queueData.items.some((i:any)=>i.clientId===seed.clientId)).toBe(true);
 expect(queueData.selfReviewPolicy).toMatchObject({
   available:false, administration:{status:'BLOCKED',blockers:['NO_FORMAL_PROCEDURE','NO_DESIGNATED_AUTHORITY']}
 });
 await expect(page.getByTestId('kyc-self-review-policy')).toContainText('Sin excepciones de autorrevisión autorizadas.');
 const search=page.getByRole('searchbox',{name:'Buscar cliente'});
 await search.fill('sin-coincidencia-sintetica');await search.press('Enter');await expect(page.getByText('Sin resultados para estos filtros')).toBeVisible();await expect(page.locator('app-pagination-bar')).toHaveCount(0);
 await search.fill(queueData.items.find((i:any)=>i.clientId===seed.clientId).clientName);await search.press('Enter');const ownRow=page.getByRole('link',{name:/^Consultar expediente de /});await expect(ownRow).toBeVisible();await expect(page.getByRole('link',{name:/^Revisar expediente de /})).toHaveCount(0);await expect(page.locator('table.review-table')).toBeVisible();await capture('05a-bandeja');
 // Filtro y orden reales (PostgreSQL): el riesgo de la evaluación sembrada es Medio.
 await page.getByRole('group',{name:'Filtrar por riesgo'}).getByRole('button',{name:'Alto',exact:true}).click();await expect(page.getByText('Sin resultados para estos filtros')).toBeVisible();
 await page.getByRole('group',{name:'Filtrar por riesgo'}).getByRole('button',{name:'Medio',exact:true}).click();await expect(ownRow).toBeVisible();
 await page.locator('th button.sort',{hasText:/^CLIENTE/}).click();await expect(page.getByRole('columnheader',{name:/CLIENTE/})).toHaveAttribute('aria-sort','ascending');await expect(ownRow).toBeVisible();
 await page.getByRole('button',{name:'Restablecer búsqueda'}).click();await expect(page.getByRole('group',{name:'Filtrar por riesgo'}).getByRole('button',{name:'Todos',exact:true})).toHaveAttribute('aria-pressed','true');await expect(ownRow).toBeVisible();
 await page.route('**/api/clients/compliance-reviews?**',route=>route.fulfill({status:500,contentType:'application/json',body:JSON.stringify({message:'synthetic failure'})}));
 await page.getByRole('button',{name:'Actualizar bandeja',exact:true}).click();await expect(page.getByRole('alert')).toContainText('No pudimos consultar');await expect(page.getByText(/0 pendientes/)).toHaveCount(0);await expect(page.getByText('No hay evaluaciones pendientes')).toHaveCount(0);
 await page.unroute('**/api/clients/compliance-reviews?**');await page.getByRole('button',{name:'Reintentar',exact:true}).click();await expect(ownRow).toBeVisible();
 await ownRow.click();await expect(page).toHaveURL(new RegExp(`/clientes/cumplimiento/${seed.clientId}`));await expect(page.getByRole('heading',{level:1})).toContainText('Lucía Ahorro');await expect(page.getByRole('link',{name:'Gestionar usuarios y permisos'})).toHaveCount(0);await expect(page.getByTestId('compliance-next-step')).toContainText('revisión independiente');await expect(page.getByTestId('compliance-next-step')).toContainText('Aprobadora de cuentas');await expect(page.getByTestId('compliance-approve')).toHaveCount(0);
 await expect(page.getByTestId('compliance-next-step')).toContainText('La autorrevisión no está habilitada para este procedimiento.');
 await expect(page.getByTestId('compliance-next-step')).toContainText('Hace falta una autorización formal e independiente.');
 await capture('05-owner-bandeja');
 await respectApiBudget(page);
 const reviewerContext=await browser.newContext({viewport:info.project.use.viewport,isMobile:info.project.use.isMobile,hasTouch:info.project.use.hasTouch});const reviewer=await reviewerContext.newPage();await login(reviewer,seed.approver);
 await reviewer.goto(`${ready.uiOrigin}/perfil`);await reviewer.getByTestId('profile-integrity-tab').click();await reviewer.getByTestId('declaration-start').click();const declared=reviewer.waitForResponse(r=>r.url().endsWith('/api/me/conflict-declaration')&&r.request().method()==='POST');await reviewer.getByTestId('declaration-submit').click();expect((await declared).status()).toBe(201);
 await reviewer.goto(`${ready.uiOrigin}/clientes/cumplimiento?cliente=a`);await expect(reviewer.getByRole('alert')).toContainText('La referencia del cliente no es válida');await expect(reviewer.getByRole('link',{name:/^Consultar expediente de /})).toHaveCount(0);await capture('05c-bandeja-revisor',reviewer);await reviewer.getByRole('link',{name:/^Revisar expediente de /}).click();await expect(reviewer).toHaveURL(new RegExp(`/clientes/cumplimiento/${seed.clientId}`));await expect(reviewer.getByTestId('compliance-approve')).toBeVisible();await capture('05d-expediente-revisor',reviewer);await expect(reviewer.locator('[data-testid="client-compliance"]')).toContainText('Riesgo medio por la actividad');
 await respectApiBudget(reviewer);
 await reviewer.getByRole('link',{name:'Consultar documentos del cliente',exact:true}).click();await expect(reviewer.locator('#client-panel-documents')).toBeVisible();await expect(reviewer.getByTestId('compliance-return-notice')).toContainText('Estás revisando el cumplimiento de este cliente');await expect(reviewer.locator('#client-tab-documents')).toBeInViewport();await expect(reviewer.locator('.timeline-card .skeleton')).toHaveCount(0);await expect(reviewer.locator('.timeline-card').locator('.timeline, .timeline-empty')).toBeVisible();await capture('09-documentos-desde-cumplimiento',reviewer);await expect(reviewer.locator('.document-grid p').filter({hasText:'identidad-sintetica.png'})).toBeVisible();await reviewer.getByRole('link',{name:'Volver a revisión de cumplimiento',exact:true}).click();
 const reviewed=reviewer.waitForResponse(r=>r.url().endsWith('/review')&&r.request().method()==='POST');await reviewer.getByTestId('compliance-approve').click();await reviewer.getByRole('alertdialog').locator('textarea').fill('Revisión independiente: identidad, PEP y evaluación de riesgo sintéticas comprobadas');await reviewer.getByRole('alertdialog').getByRole('button',{name:'Aprobar',exact:true}).click();expect((await reviewed).status()).toBe(200);await expect(reviewer.getByTestId('compliance-state')).toContainText('Vigente');await capture('05b-revision-independiente',reviewer);
 await respectApiBudget(page);
 await page.getByRole('link',{name:'Volver a la apertura y comprobar',exact:true}).click();await expect(opening).toBeVisible();await expect(opening.getByTestId('opening-product')).toHaveValue(savedProduct.id);await expect(opening.getByTestId('opening-submit')).toBeEnabled();expect(accountWrites).toHaveLength(0);await capture('06-listo-para-solicitar');
 const requested=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/accounts'&&r.request().method()==='POST');await opening.getByTestId('opening-submit').click();expect((await requested).status()).toBe(201);await expect(page.getByTestId('self-approval-blocked')).toBeVisible();await expect(page.getByTestId('account-approve')).toHaveCount(0);await expect(page.getByTestId('account-number')).toContainText('Número pendiente');const accountUrl=page.url();await capture('05-aprobacion-independiente');
 await respectApiBudget(page);await respectApiBudget(reviewer);
 await reviewer.goto(accountUrl);
 await reviewer.getByTestId('account-approve').click();await reviewer.getByRole('alertdialog').locator('textarea').fill('Revisión sintética independiente del titular, socio y documento');await reviewer.getByRole('alertdialog').getByRole('button',{name:'Aprobar y activar',exact:true}).click();await expect(reviewer.getByTestId('account-number')).toContainText(/AHO-\d{4}-\d{6}/);await expect(reviewer.getByTestId('account-balance')).toContainText('0.00 DOP');await capture('07-cuenta-activa',reviewer);await reviewerContext.close();
 expect(accountWrites).toHaveLength(1);
});

// Volumen: respuestas del API simuladas SOLO para esta prueba de interfaz (240 expedientes); la lógica real del
// servidor ya está cubierta por el recorrido anterior. Comprueba que la bandeja pide cada página al servidor.
test('bandeja con cientos de expedientes: paginación y búsqueda en el servidor, sin desbordamiento', async ({page},info) => {
  const credentials=ready.accounts[info.project.name]!;
  await page.route('**/*',route=>new URL(route.request().url()).hostname==='127.0.0.1'?route.continue():route.abort());
  await respectApiBudget(page);
  await page.goto(`${ready.uiOrigin}/acceso`);
  await page.getByLabel(/Correo electrónico o usuario/i).fill(credentials.username);
  await page.locator('input[name="password"][autocomplete="current-password"]').fill(credentials.password);
  await page.getByRole('button',{name:/Iniciar sesión/i}).click();
  await expect(page.locator('.sidebar')).toBeAttached();
  const prepNames=['Ana Preparadora','Bruno Preparador','Carla Preparadora'];
  const branchNames=['Norte','Principal'];
  const all=Array.from({length:240},(_,i)=>({id:`p${i}`,clientId:`00000000-0000-4000-8000-${String(i).padStart(12,'0')}`,clientName:`Cliente ${String(i+1).padStart(3,'0')}`,
    version:1,preparedAt:new Date(Date.UTC(2026,10,10,14,0)-i*60000).toISOString(),preparedById:`u${(i%7)%3}`,preparedByName:prepNames[(i%7)%3]!,riskRating:['LOW','MEDIUM','HIGH'][i%3]!,
    preparedByMe:i%7===0,branchId:`b${i%2}`,branchName:branchNames[i%2]!}));
  const facets={preparers:prepNames.map((n,k)=>({id:`u${k}`,name:n})),branches:branchNames.map((n,k)=>({id:`b${k}`,name:n}))};
  const rank:Record<string,number>={LOW:1,MEDIUM:2,HIGH:3};
  const requests:URL[]=[];
  await page.route(/\/api\/clients\/compliance-reviews\?/,async route=>{
    const url=new URL(route.request().url());requests.push(url);const q=url.searchParams;
    const term=(q.get('search')??'').toLowerCase(),size=Number(q.get('pageSize')),pg=Number(q.get('page')),sort=q.get('sort')??'preparedAt',dir=q.get('order')==='desc'?-1:1;
    let rows=all.filter(x=>x.clientName.toLowerCase().includes(term)&&(!q.get('risk')||x.riskRating===q.get('risk'))&&(!q.get('branchId')||x.branchId===q.get('branchId'))&&(!q.get('preparedBy')||x.preparedById===q.get('preparedBy')));
    const key=(x:typeof all[number])=>sort==='client'?x.clientName:sort==='risk'?rank[x.riskRating]!:sort==='preparedBy'?x.preparedByName:sort==='branch'?x.branchName:x.preparedAt;
    rows=[...rows].sort((a,b)=>{const ka=key(a),kb=key(b);return (ka<kb?-1:ka>kb?1:0)*dir||(a.preparedAt<b.preparedAt?-1:1);});
    await route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({items:rows.slice((pg-1)*size,pg*size),total:rows.length,page:pg,pageSize:size,sort,order:q.get('order')??'asc',filters:facets})});
  });
  // Navegación SPA: recargar consumiría el presupuesto de renovación de sesión que comparten los tres proyectos.
  const menu=page.getByRole('button',{name:'Abrir menú',exact:true});
  if (await menu.isVisible() && !/mobile-open/.test(await page.locator('.sidebar').getAttribute('class') ?? '')) await menu.click();
  await openSidebarLink(page,/^Revisión de cumplimiento$/);
  const rows=page.locator('table.review-table tbody tr');
  await expect(rows).toHaveCount(20);await expect(page.getByText('240 expedientes por revisar')).toBeVisible();
  expect(requests.at(-1)!.searchParams.get('page')).toBe('1');expect(requests.at(-1)!.searchParams.get('pageSize')).toBe('20');
  const noOverflow=()=>page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth+1);
  expect(await noOverflow(),'sin desbordamiento horizontal de la página').toBe(true);
  await page.getByRole('button',{name:'Ir a la última página'}).click();
  await expect(rows.first()).toContainText('Cliente 020');expect(requests.at(-1)!.searchParams.get('page')).toBe('12');
  await page.getByLabel('Por página').selectOption('50');
  await expect(rows).toHaveCount(50);expect(requests.at(-1)!.searchParams.get('pageSize')).toBe('50');expect(requests.at(-1)!.searchParams.get('page')).toBe('1');
  await page.getByRole('searchbox',{name:'Buscar cliente'}).fill('Cliente 240');await page.getByRole('searchbox',{name:'Buscar cliente'}).press('Enter');
  await expect(rows).toHaveCount(1);await expect(page.getByText('1 expediente con estos filtros')).toBeVisible();expect(requests.at(-1)!.searchParams.get('search')).toBe('Cliente 240');
  await page.getByRole('button',{name:'Restablecer búsqueda'}).click();await expect(rows).toHaveCount(50);
  // Filtros combinados, enviados al servidor y con la paginación reiniciada.
  await page.getByRole('group',{name:'Filtrar por riesgo'}).getByRole('button',{name:'Alto',exact:true}).click();await expect(page.getByText('80 expedientes con estos filtros')).toBeVisible();
  await expect.poll(()=>requests.at(-1)!.searchParams.get('risk')).toBe('HIGH');expect(requests.at(-1)!.searchParams.get('page')).toBe('1');
  await page.locator('select[name="branchId"]').selectOption({label:'Norte'});await expect.poll(()=>requests.at(-1)!.searchParams.get('branchId')).toBe('b0');
  await page.locator('select[name="preparedBy"]').selectOption({label:'Bruno Preparador'});await expect.poll(()=>requests.at(-1)!.searchParams.get('preparedBy')).toBe('u1');
  const combined=all.filter(x=>x.riskRating==='HIGH'&&x.branchId==='b0'&&x.preparedById==='u1').length;
  await expect(page.getByText(`${combined} ${combined===1?'expediente':'expedientes'} con estos filtros`)).toBeVisible();
  await page.locator('th button.sort',{hasText:/^CLIENTE/}).click();await page.locator('th button.sort',{hasText:/^CLIENTE/}).click();
  await expect.poll(()=>requests.at(-1)!.searchParams.get('order')).toBe('desc');expect(requests.at(-1)!.searchParams.get('sort')).toBe('client');
  await expect(page.getByRole('columnheader',{name:/CLIENTE/})).toHaveAttribute('aria-sort','descending');
  await expect.poll(async()=>{const t=await rows.locator('td:first-child strong').allTextContents();return t.length>1&&JSON.stringify(t)===JSON.stringify([...t].sort().reverse());}).toBe(true);
  expect(await noOverflow(),'sin desbordamiento con filtros').toBe(true);
  await page.getByRole('group',{name:'Filtrar por riesgo'}).getByRole('button',{name:'Todos',exact:true}).click();await page.locator('select[name="branchId"]').selectOption('');await page.locator('select[name="preparedBy"]').selectOption('');
  await page.getByRole('button',{name:'Restablecer búsqueda'}).click();await expect(rows).toHaveCount(50);
  await expect(page.getByRole('link',{name:/^(Revisar|Consultar) expediente de /}).first()).toBeVisible();
  expect(await noOverflow(),'sin desbordamiento tras filtrar').toBe(true);
  const dir=process.env['CLIENT_LIFECYCLE_CAPTURE_DIR'];
  await page.screenshot({path:dir?resolve(dir,`${info.project.use.browserName}-${info.project.name}-05e-bandeja-numerosa.png`):info.outputPath('bandeja-numerosa.png')});
  await page.emulateMedia({colorScheme:'dark'});
  await page.screenshot({path:dir?resolve(dir,`${info.project.use.browserName}-${info.project.name}-05f-bandeja-oscuro.png`):info.outputPath('bandeja-oscuro.png')});
});
