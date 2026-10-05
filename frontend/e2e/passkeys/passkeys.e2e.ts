import { test,expect,type Page } from '@playwright/test';

/**
 * Capturas opcionales para revisar la UX real (PASSKEY_E2E_SCREENSHOTS=<dir>).
 * Nunca se guardan trazas, storage ni HAR: solo imágenes de pantalla.
 */
const screenshots=process.env['PASSKEY_E2E_SCREENSHOTS'];
async function capture(page:Page,name:string){
  if(screenshots)await page.screenshot({path:`${screenshots}/${name}.png`,fullPage:false});
}
/**
 * El menú de acciones se cierra al desplazar la página (posición fija).
 * Playwright desplaza el botón antes del clic y ese evento llegaba después
 * de abrirlo: primero se lleva la fila a la vista y se deja asentar.
 */
async function openActions(page:Page,label:string){
  const trigger=page.getByRole('button',{name:label});
  await trigger.scrollIntoViewIfNeeded();await page.waitForTimeout(250);
  await trigger.click();
  await expect(page.getByRole('menuitem').first()).toBeVisible();
}

test('Real Chromium + API + PostgreSQL: enroll UV passkey, passwordless login, rename, revocation, refresh assurance',async({page,context,request})=> {
  // Incluye la espera de un período TOTP nuevo (los códigos son de un solo uso).
  test.setTimeout(180000);
  const fixture=await (await request.get('/__passkey-test/fixture')).json() as {username:string;password:string};
  const cdp=await context.newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  const {authenticatorId}=await cdp.send('WebAuthn.addVirtualAuthenticator',{options:{protocol:'ctap2',ctap2Version:'ctap2_1',transport:'usb',
    hasResidentKey:true,hasUserVerification:true,isUserVerified:true,automaticPresenceSimulation:true}});
  const endpointResponses: {path:string;status:number;body:Record<string,unknown>}[]=[];
  page.on('response',async response=> {
    if(response.url().includes('/api/auth/')) {
      try {endpointResponses.push({path:new URL(response.url()).pathname,status:response.status(),body:await response.json()});}catch{}
    }
  });
  await page.setViewportSize({width:1280,height:900});
  await page.goto('/acceso');
  await page.locator('input[name=identifier]').fill(fixture.username);
  await page.locator('input[name=password]').fill(fixture.password);
  await page.getByRole('button',{name:'Entrar a mi cuenta'}).click();
  // Existing TOTP is retained for the password path.
  const code1=(await (await request.get('/__passkey-test/totp')).json()).code;
  await page.locator('input[autocomplete=one-time-code]').fill(code1);
  await page.getByRole('button',{name:/Verificar|Confirmar/}).click();
  await expect(page).not.toHaveURL(/acceso/);
  await page.goto('/perfil');
  await page.getByRole('button',{name:'Segundo factor'}).click();
  const card=page.locator('app-profile-passkeys-card');
  const dialog=page.getByRole('dialog');

  // A. Estado vacío: sin formularios de seguridad en la pantalla principal.
  await expect(card).toContainText('No tienes passkeys registradas.');
  await expect(card.locator('input')).toHaveCount(0);
  await card.scrollIntoViewIfNeeded();await capture(page,'A-empty');

  // D. Primera passkey: contraseña + TOTP dentro de un diálogo, solo al pedirla.
  await card.getByRole('button',{name:'Agregar tu primera passkey'}).click();
  await expect(dialog).toContainText('antes de agregar tu primera passkey');
  await expect(dialog.getByRole('button',{name:'Confirmar con passkey'})).toHaveCount(0);
  await capture(page,'D1-add-first-identity');
  // Un error al teclear se explica y no cierra la sesión.
  await dialog.locator('input[name=identity-password]').fill('contrasena-incorrecta');
  await dialog.locator('input[name=identity-totp]').fill('000000');
  await dialog.getByRole('button',{name:'Continuar'}).click();
  await expect(dialog).toContainText('La contraseña o el código no son correctos.');
  await expect(dialog.locator('input[name=identity-password]')).toBeEnabled();
  await expect(page).toHaveURL(/perfil/);
  await dialog.locator('input[name=identity-password]').fill(fixture.password);
  // Wait for a NEW TOTP period: codes are correctly single use across login and sensitive actions.
  await expect.poll(async()=> (await (await request.get('/__passkey-test/totp')).json()).code,{timeout:35000,intervals:[1000]}).not.toBe(code1);
  const code2=(await (await request.get('/__passkey-test/totp')).json()).code;
  await dialog.locator('input[name=identity-totp]').fill(code2);
  await dialog.getByRole('button',{name:'Continuar'}).click();
  await expect(dialog.locator('input[name=passkey-name]')).toBeVisible();
  await dialog.locator('input[name=passkey-name]').fill('Browser test key');
  await capture(page,'D2-add-name');
  await dialog.getByRole('button',{name:'Crear passkey'}).click();
  await expect(card).toContainText('1 de 4 passkeys');
  await expect(dialog).toHaveCount(0);
  await expect(page.locator('app-toast-outlet')).toContainText('Passkey agregada correctamente.');
  const credentials=await cdp.send('WebAuthn.getCredentials',{authenticatorId});
  expect(credentials.credentials).toHaveLength(1);expect(credentials.credentials[0].isResidentCredential).toBe(true);
  // B. Una passkey: tarjeta limpia, sin campos ni botón rojo permanente.
  await expect(card.locator('input')).toHaveCount(0);
  await expect(card.locator('button.button.danger')).toHaveCount(0);
  await card.scrollIntoViewIfNeeded();await capture(page,'B-one-passkey');

  // A new browsing context drops the password session; keep the authenticator on this page.
  await context.clearCookies();await page.evaluate(()=>{sessionStorage.clear();localStorage.clear();});
  await page.goto('/acceso');
  // Guest guard may still hold an access token only until reload; page.goto creates a fresh application.
  endpointResponses.length=0;
  await page.getByRole('button',{name:'Entrar con passkey'}).click();
  await expect(page).not.toHaveURL(/acceso/);
  const login=endpointResponses.filter(r=>r.path.endsWith('/passkeys/login/verify')).at(-1)!;
  expect(login.status).toBe(200);expect(login.body['requiresMfa']).toBeUndefined();
  expect(endpointResponses.some(r=>r.path.includes('/mfa/'))).toBe(false);
  expect(login.body['authentication']).toMatchObject({method:'PASSKEY',phishingResistant:true});
  await page.goto('/perfil');await page.getByRole('button',{name:'Segundo factor'}).click();
  await expect(card).toContainText('1 de 4 passkeys');

  // G. Menú de acciones; I. Renombrar con confirmación por passkey (E) y alternativa (F).
  await openActions(page,'Acciones para Browser test key');
  await expect(page.getByRole('menuitem',{name:'Renombrar'})).toBeVisible();
  await capture(page,'G-actions-menu');
  await page.getByRole('menuitem',{name:'Renombrar'}).click();
  await dialog.locator('input[name=passkey-rename]').fill('Renamed browser key');
  await dialog.getByRole('button',{name:'Guardar'}).click();
  await expect(dialog.getByRole('button',{name:'Confirmar con passkey'})).toBeVisible();
  await expect(dialog.locator('input[type=password]')).toHaveCount(0);
  await capture(page,'E-step-up-passkey');
  await dialog.getByRole('button',{name:'Usar contraseña y código TOTP'}).click();
  await expect(dialog.locator('input[type=password]')).toBeVisible();
  await capture(page,'F-step-up-fallback');
  await dialog.getByRole('button',{name:'Volver'}).click();
  await dialog.getByRole('button',{name:'Confirmar con passkey'}).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator('app-toast-outlet')).toContainText('Nombre actualizado.');
  await expect(card).toContainText('Renamed browser key');
  await page.reload();await page.getByRole('button',{name:'Segundo factor'}).click();
  await expect(card).toContainText('Renamed browser key');
  const refresh=endpointResponses.filter(r=>r.path.endsWith('/refresh')).at(-1);
  expect(refresh).toBeDefined();
  expect(refresh!.body['authentication']).toMatchObject({method:'PASSKEY',phishingResistant:true});

  // J. Móvil: la tarjeta ocupa el ancho y nada se desborda.
  await page.setViewportSize({width:390,height:844});
  await card.scrollIntoViewIfNeeded();
  const overflow=await page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  await capture(page,'J-mobile-one-passkey');
  await openActions(page,'Acciones para Renamed browser key');
  await capture(page,'J-mobile-menu');
  await page.keyboard.press('Escape');
  await card.getByRole('button',{name:'Agregar passkey'}).click();
  await expect(dialog.getByRole('button',{name:'Confirmar con passkey'})).toBeVisible();
  await capture(page,'J-mobile-add-dialog');
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await page.setViewportSize({width:1280,height:900});

  // C. Cuatro passkeys (lista simulada solo para la vista): agregar queda deshabilitado antes del flujo.
  await page.route('**/api/auth/passkeys',async route=> {
    if(route.request().method()!=='GET')return route.fallback();
    const now=new Date().toISOString();
    await route.fulfill({json:{maximum:4,passkeys:['iPhone','Mac','Llave USB','iPad'].map((name,index)=>(
      {id:`view-${index}`,name,createdAt:now,lastUsedAt:index?now:null,backupEligible:index!==2,backupState:index===0}))}});
  });
  await page.reload();await page.getByRole('button',{name:'Segundo factor'}).click();
  await expect(card).toContainText('4 de 4 passkeys');
  await expect(card.getByRole('button',{name:'Agregar passkey'})).toBeDisabled();
  await expect(card).toContainText('Has alcanzado el máximo de 4 passkeys.');
  await card.scrollIntoViewIfNeeded();await capture(page,'C-four-passkeys');
  await page.unroute('**/api/auth/passkeys');
  await page.reload();await page.getByRole('button',{name:'Segundo factor'}).click();
  await expect(card).toContainText('1 de 4 passkeys');

  // H. Eliminar: diálogo de confirmación, confirmación de identidad y cierre de sesiones.
  await openActions(page,'Acciones para Renamed browser key');
  await page.getByRole('menuitem',{name:'Eliminar'}).click();
  const confirmDelete=page.getByRole('alertdialog');
  await expect(confirmDelete).toContainText('Ya no podrás usar esta passkey para iniciar sesión.');
  await expect(confirmDelete).toContainText('Renamed browser key');
  await capture(page,'H-delete-dialog');
  await confirmDelete.getByRole('button',{name:'Eliminar passkey',exact:true}).click();
  await dialog.getByRole('button',{name:'Confirmar con passkey'}).click();
  await expect(page).toHaveURL(/acceso/);
  await page.getByRole('button',{name:'Entrar con passkey'}).click();await expect(page.locator('.form-error')).toBeVisible();
  await expect(page).toHaveURL(/acceso/);
});
