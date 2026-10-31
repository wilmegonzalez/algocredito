import { expect, test } from '@playwright/test';
import pg from 'pg';
import { accounts, login, noHorizontalOverflow, openNav } from './helpers';

test('llave de acceso: registrar, cancelar, renombrar, reautenticar, ingresar y revocar con navegador real',async({page,context},info)=>{
 const cdp=await context.newCDPSession(page);
 await cdp.send('WebAuthn.enable');
 const {authenticatorId}=await cdp.send('WebAuthn.addVirtualAuthenticator',{options:{protocol:'ctap2',ctap2Version:'ctap2_1',transport:'internal',hasResidentKey:true,hasUserVerification:true,isUserVerified:true,automaticPresenceSimulation:true}});
 try{
  await login(page,accounts(info).passkey);
  await expect(page.locator('main')).not.toContainText('Admin integration submitted');
  await page.screenshot({path:info.outputPath('dashboard-light.png'),fullPage:true,animations:'disabled'});
  await openNav(page,'Mi acceso');
  await page.getByLabel('Nombre de la llave',{exact:true}).fill('Mi computadora de trabajo');
  await page.getByRole('button',{name:'Agregar llave de acceso'}).click();
  await expect(page.getByText('Mi computadora de trabajo',{exact:true})).toBeVisible();
  await expect(page.getByText('1 / 4',{exact:true})).toBeVisible();
  await page.getByRole('button',{name:'Renombrar',exact:true}).click();
  await page.getByLabel('Nuevo nombre').fill('Mi Mac de administración');
  await page.getByRole('button',{name:'Guardar',exact:true}).click();
  await expect(page.getByText('Mi Mac de administración',{exact:true})).toBeVisible();
  // Envejecer solo la sesión sintética: fuerza el diálogo real de confirmación.
  const owner=new pg.Client({connectionString:process.env.ADMIN_TEST_ADMIN_OWNER_URL});await owner.connect();
  try{await owner.query(`UPDATE platform_admin_sessions SET reauthenticated_at=now()-interval '1 hour' WHERE admin_user_id=(SELECT id FROM platform_admin_users WHERE email=$1)`,[accounts(info).passkey.email]);}finally{await owner.end();}
  await page.getByRole('button',{name:'Renombrar',exact:true}).click();
  await page.getByLabel('Nuevo nombre').fill('Llave principal');
  await page.getByRole('button',{name:'Guardar',exact:true}).click();
  const dialog=page.getByRole('dialog',{name:'Confirma tu identidad'});
  await expect(dialog).toBeVisible();
  // Cancelación de la ceremonia del dispositivo conserva sesión y permite contraseña.
  await page.evaluate(()=>{
   const original=navigator.credentials.get.bind(navigator.credentials);
   Object.defineProperty(navigator.credentials,'get',{configurable:true,value:()=>{
    Object.defineProperty(navigator.credentials,'get',{configurable:true,value:original});
    return Promise.reject(new DOMException('Cancelled by test','NotAllowedError'));
   }});
  });
  await dialog.getByRole('button',{name:'Confirmar con llave de acceso'}).click();
  await expect(dialog.getByRole('alert')).toContainText('La verificación no se completó');
  await expect(page.getByRole('heading',{name:'Mi acceso',exact:true})).toBeVisible();
  await dialog.getByRole('button',{name:'Confirmar con llave de acceso'}).click();
  await expect(page.getByText('Llave principal',{exact:true})).toBeVisible();
  await noHorizontalOverflow(page);
  await page.screenshot({path:info.outputPath('passkeys-light.png'),fullPage:true,animations:'disabled'});
  await page.getByRole('button',{name:/^Tema:/}).click();
  await page.getByRole('button',{name:/^Tema:/}).click();
  await page.screenshot({path:info.outputPath('passkeys-dark.png'),fullPage:true,animations:'disabled'});
  await page.getByRole('button',{name:'Cerrar sesión',exact:true}).click();
  await page.getByRole('button',{name:'Ingresar con llave de acceso'}).click();
  await expect(page.getByRole('heading',{name:'Resumen de la plataforma',exact:true})).toBeVisible();
  await openNav(page,'Mi acceso');
  await expect(page.getByText('Llave principal',{exact:true})).toBeVisible();
  await page.getByRole('button',{name:'Eliminar',exact:true}).click();
  const revoke=page.getByRole('dialog');
  await revoke.getByLabel('Motivo (queda en la auditoría)').fill('Retiro de dispositivo de pruebas');
  await revoke.getByRole('button',{name:'Eliminar llave',exact:true}).click();
  await expect(page.getByRole('heading',{name:'AlgoCrédito Admin',exact:true})).toBeVisible();
 }finally{await cdp.send('WebAuthn.removeVirtualAuthenticator',{authenticatorId}).catch(()=>{});await cdp.detach();}
});
