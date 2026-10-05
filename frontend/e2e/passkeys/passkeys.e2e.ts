import { test,expect } from '@playwright/test';

test('Real Chromium + API + PostgreSQL: enroll UV passkey, passwordless login, rename, revocation, refresh assurance',async({page,context,request})=> {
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
  await expect(card).toContainText('0 de 4');
  await card.locator('input[name=passkey-password]').fill(fixture.password);
  // Wait for a NEW TOTP period: codes are correctly single use across login and sensitive actions.
  await expect.poll(async()=> (await (await request.get('/__passkey-test/totp')).json()).code,{timeout:35000,intervals:[1000]}).not.toBe(code1);
  const code2=(await (await request.get('/__passkey-test/totp')).json()).code;
  await card.locator('input[name=passkey-totp]').fill(code2);
  await card.getByRole('button',{name:'Confirmar contraseña y TOTP'}).click();
  await expect(card).toContainText('Identidad confirmada');
  await card.locator('input[name=passkey-name]').fill('Browser test key');
  await card.getByRole('button',{name:'Agregar passkey'}).click();
  await expect(card).toContainText('1 de 4');
  const credentials=await cdp.send('WebAuthn.getCredentials',{authenticatorId});
  expect(credentials.credentials).toHaveLength(1);expect(credentials.credentials[0].isResidentCredential).toBe(true);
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
  await expect(card).toContainText('1 de 4');
  await card.getByRole('button',{name:'Confirmar con passkey'}).click();await expect(card).toContainText('Identidad confirmada');
  await card.locator('li input').fill('Renamed browser key');await card.getByRole('button',{name:'Guardar nombre'}).click();await expect(card).toContainText('Nombre actualizado');
  await page.reload();await page.getByRole('button',{name:'Segundo factor'}).click();
  await expect(card.locator('li input')).toHaveValue('Renamed browser key');
  const refresh=endpointResponses.filter(r=>r.path.endsWith('/refresh')).at(-1);
  expect(refresh).toBeDefined();
  expect(refresh!.body['authentication']).toMatchObject({method:'PASSKEY',phishingResistant:true});
  await card.getByRole('button',{name:'Eliminar',exact:true}).click();
  await page.getByRole('button',{name:'Eliminar passkey',exact:true}).click();
  await expect(page).toHaveURL(/acceso/);
  await page.getByRole('button',{name:'Entrar con passkey'}).click();await expect(page.locator('.form-error')).toBeVisible();
  await expect(page).toHaveURL(/acceso/);
});
