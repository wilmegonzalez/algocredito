import {test,expect} from '@playwright/test';
import {readFileSync,mkdirSync} from 'node:fs';
import {resolve} from 'node:path';
import {randomUUID} from 'node:crypto';
import pg from 'pg';
import {seedTenant,purgeTenant,type E2ETenant} from '../seed';
const work=process.env['ONBOARDING_E2E_WORK'];
if(!work?.startsWith('/tmp/algocredito-onboarding-e2e.'))throw Error('Disposable harness required');
const ready=JSON.parse(readFileSync(resolve(work,'ready.json'),'utf8'));
const db=process.env['APP_E2E_DISPOSABLE_DATABASE_URL']!;
if(!/^postgresql:\/\/[^@]+@127\.0\.0\.1:\d+\/onboarding_e2e_test$/.test(db))throw Error('Disposable database required');
let tenant:E2ETenant;let userId:string;
const out=resolve('../artifacts/role-memberships');mkdirSync(out,{recursive:true});
test.beforeAll(async()=>{tenant=await seedTenant();const pool=new pg.Pool({connectionString:db});try{const c=await pool.connect();try{await c.query('BEGIN');await c.query("SELECT set_config('app.tenant_id',$1,true)",[tenant.tenantId]);
 const primary=randomUUID(),extra=randomUUID();userId=randomUUID();
 await c.query("INSERT INTO roles(id,tenant_id,code,name,permissions) VALUES($1,$2,'MEMBER_BASE','Acceso base',ARRAY['dashboard.view']),($3,$2,'MEMBER_EXTRA','Consulta adicional',ARRAY['clients.view'])",[primary,tenant.tenantId,extra]);
 await c.query("INSERT INTO users(id,name,username,email,password_hash) VALUES($1,'Miembro de prueba',$2,$3,'integration-test')",[userId,`member-${userId}`,`${userId}@example.test`]);
 await c.query("INSERT INTO memberships(tenant_id,user_id,role,role_id) VALUES($1,$2,'CUSTOM',$3)",[tenant.tenantId,userId,primary]);await c.query('COMMIT');}finally{c.release();}}finally{await pool.end();}});
test.afterAll(async()=>{await purgeTenant(tenant.tenantId);});
test('Roles → Usuarios → Roles: alta/baja real y detalle protegido',async({page},info)=>{
 await page.route('**/*',r=>new URL(r.request().url()).hostname==='127.0.0.1'?r.continue():r.abort());
 await page.goto(ready.uiOrigin+'/acceso');await page.getByLabel(/Correo electrónico o usuario/).fill(tenant.username);await page.locator('input[name=password]').fill(tenant.password);await page.getByRole('button',{name:/Iniciar sesión/}).click();await page.waitForURL(/\/inicio/);
 await page.goto(ready.uiOrigin+'/roles');
 const card=page.locator('.role-card').filter({has:page.getByText('Consulta adicional',{exact:true})});
 await card.getByRole('button',{name:'Ver 0 usuarios de Consulta adicional'}).click();
 const dialog=page.getByRole('dialog',{name:'Consulta adicional',exact:true});await expect(dialog).toBeVisible();
 await dialog.getByRole('button',{name:'Agregar usuarios',exact:true}).click();
 await dialog.getByLabel('Buscar usuarios para agregar').fill('Miembro de prueba');
 await dialog.getByRole('checkbox',{name:'Seleccionar Miembro de prueba',exact:true}).check();
 await dialog.getByRole('button',{name:'Agregar miembro',exact:true}).click();
 await page.getByRole('alertdialog').getByRole('button',{name:'Agregar rol',exact:true}).click();
 await expect(dialog.locator('.membership-row').filter({hasText:'Miembro de prueba'})).toBeVisible();
 await dialog.getByRole('tab',{name:/Permisos/}).click();await expect(dialog.getByText('Ver clientes',{exact:true})).toBeVisible();
 await dialog.getByRole('tab',{name:/Usuarios/}).click();
 await page.screenshot({path:resolve(out,`${info.project.name}-role.png`)});
 await dialog.getByRole('button',{name:'Cerrar detalle del rol'}).click();
 await page.goto(ready.uiOrigin+'/usuarios');await page.getByRole('button',{name:/Miembro de prueba/}).first().click();
 const profile=page.getByRole('dialog',{name:'Miembro de prueba',exact:true});
 await expect(profile.getByRole('heading',{name:'Roles asignados'})).toBeVisible();
 const row=profile.locator('.membership-row').filter({hasText:'Consulta adicional'});await expect(row).toBeVisible();
 await row.getByRole('button',{name:'Retirar rol'}).click();await page.getByRole('alertdialog').getByRole('button',{name:'Retirar rol',exact:true}).click();
 await expect(profile.locator('.membership-row').filter({hasText:'Consulta adicional'})).toHaveCount(0);
 await expect(profile.getByText('Principal',{exact:true})).toBeVisible();
 // Sentido inverso: agregar desde la ficha y retirar desde el detalle del rol.
 await profile.getByLabel('Rol para agregar').selectOption({label:'Consulta adicional'});
 await profile.getByRole('button',{name:'Agregar rol',exact:true}).click();await page.getByRole('alertdialog').getByRole('button',{name:'Agregar rol',exact:true}).click();
 await expect(profile.locator('.membership-row').filter({hasText:'Consulta adicional'})).toBeVisible();

 await page.setViewportSize({width:375,height:812});await page.screenshot({path:resolve(out,`${info.project.name}-user-mobile.png`)});
 await profile.getByRole('button',{name:'Cerrar perfil del usuario'}).click();
 await page.goto(ready.uiOrigin+'/roles');const updatedCard=page.locator('.role-card').filter({has:page.getByText('Consulta adicional',{exact:true})});await expect(updatedCard).toContainText('1 usuario');
 await updatedCard.getByRole('button',{name:'Ver 1 usuario de Consulta adicional'}).click();const updatedDialog=page.getByRole('dialog',{name:'Consulta adicional',exact:true});
 await updatedDialog.getByLabel('Buscar usuarios asignados').fill('no existe');await expect(updatedDialog.getByText('No hay usuarios con estos criterios.')).toBeVisible();await updatedDialog.getByLabel('Buscar usuarios asignados').fill('Miembro de prueba');
 await updatedDialog.locator('.membership-row').getByRole('button',{name:/Acciones de/}).click();await page.getByRole('menuitem',{name:'Quitar del rol'}).click();await page.getByRole('alertdialog').getByRole('button',{name:'Retirar rol',exact:true}).click();await expect(updatedDialog.getByText('No hay usuarios con estos criterios.')).toBeVisible();
 await updatedDialog.getByRole('button',{name:'Cerrar detalle del rol'}).click();await expect(updatedCard).toContainText('0 usuarios');

 await page.locator('.role-card').filter({has:page.getByText('Propietario',{exact:true})}).getByRole('button',{name:'Ver 1 usuario de Propietario'}).click();await expect(page.getByRole('dialog').getByText(/transferencia/)).toBeVisible();
});

test('Roles aplica altas y bajas múltiples y actualiza el conteo sin recargar', async ({page}) => {
 test.setTimeout(45000);
 const pool = new pg.Pool({connectionString:db});
 const addedUserId = randomUUID();
 const addedUsername = `bulk-${addedUserId}`;
 const secondName = 'Miembro para lote';
 try {
   await pool.query(`INSERT INTO users(id,name,username,email,password_hash)
     VALUES($1,$2,$3,$4,'integration-test')`, [addedUserId, secondName, addedUsername, `${addedUserId}@example.test`]);
   await pool.query(`INSERT INTO memberships(tenant_id,user_id,role,role_id)
     SELECT tenant_id,$2,'CUSTOM',id FROM roles WHERE tenant_id=$1 AND code='MEMBER_BASE'`, [tenant.tenantId, addedUserId]);

   await page.route('**/*',route=>new URL(route.request().url()).hostname==='127.0.0.1'?route.continue():route.abort());
   await page.goto(ready.uiOrigin+'/acceso');
   await page.getByLabel(/Correo electrónico o usuario/).fill(tenant.username);
   await page.locator('input[name=password]').fill(tenant.password);
   await page.getByRole('button',{name:/Iniciar sesión/}).click();
   await page.waitForURL(/\/inicio/);
   await page.goto(ready.uiOrigin+'/roles');

   const card = page.locator('.role-card').filter({has:page.getByText('Consulta adicional',{exact:true})});
   await card.getByRole('button',{name:'Ver 0 usuarios de Consulta adicional'}).click();
   const dialog = page.getByRole('dialog',{name:'Consulta adicional',exact:true});
   await dialog.getByRole('button',{name:'Agregar usuarios',exact:true}).click();
   const search = dialog.getByLabel('Buscar usuarios para agregar');
   await search.fill('Miembro de prueba');
   const first = dialog.getByRole('checkbox',{name:'Seleccionar Miembro de prueba',exact:true});
   await first.focus();
   await first.press('Space');
   await expect(first).toBeChecked();
   await search.fill(addedUsername);
   await dialog.getByRole('checkbox',{name:`Seleccionar ${secondName}`,exact:true}).check();
   await dialog.getByRole('button',{name:'Agregar 2 usuarios',exact:true}).click();
   await page.getByRole('alertdialog').getByRole('button',{name:'Agregar 2 usuarios',exact:true}).click();

   const table = dialog.getByRole('table',{name:'Usuarios asignados'});
   await expect(table.locator('tbody tr')).toHaveCount(2);
   await expect(dialog.getByRole('tab',{name:/Usuarios 2/})).toBeVisible();
   await dialog.getByRole('combobox',{name:'Estado',exact:true}).selectOption('INACTIVE',{timeout:5000});
   await expect(dialog.getByText('No hay usuarios con estos criterios.',{exact:true})).toBeVisible();
   await dialog.getByRole('button',{name:'Limpiar filtros',exact:true}).click();

   for (const name of ['Miembro de prueba',secondName]) {
     await table.getByRole('checkbox',{name:`Seleccionar a ${name} para quitar del rol`,exact:true}).check();
   }
   await dialog.getByRole('button',{name:'Quitar seleccionados',exact:true}).click();
   await page.getByRole('alertdialog').getByRole('button',{name:'Retirar 2 usuarios',exact:true}).click();
   await expect(dialog.getByText('Este rol aún no tiene usuarios',{exact:true})).toBeVisible();
   await expect(dialog.getByRole('tab',{name:/Usuarios 0/})).toBeVisible();
   await dialog.getByRole('button',{name:'Cerrar detalle del rol'}).click();
   await expect(card.getByRole('button',{name:'Ver 0 usuarios de Consulta adicional'})).toBeVisible();

   const {rows} = await pool.query<{affected:string; added:boolean; removed:boolean}>(`
     SELECT m.user_id AS affected,
       (a.metadata->'next'->'additionalRoleIds' ? r.id::text) AS added,
       (a.metadata->'previous'->'additionalRoleIds' ? r.id::text) AS removed
     FROM audit_logs a
     JOIN users actor ON actor.id=a.user_id
     JOIN memberships m ON m.tenant_id=a.tenant_id AND m.id=a.entity_id
     JOIN roles r ON r.tenant_id=a.tenant_id AND r.code='MEMBER_EXTRA'
     WHERE a.tenant_id=$1 AND a.action='MEMBER_UPDATED' AND actor.username=$2 AND m.user_id=$3
   `, [tenant.tenantId, tenant.username, addedUserId]);
   expect(rows).toEqual(expect.arrayContaining([
     {affected:addedUserId,added:true,removed:false},
     {affected:addedUserId,added:false,removed:true}
   ]));
   expect(rows).toHaveLength(2);
 } finally {
   await pool.end();
 }
});

test('Roles conserva una selección de candidatos entre páginas del servidor', async ({ page }) => {
  const suffix = randomUUID().slice(0, 8);
  const pool = new pg.Pool({ connectionString: db });
  try {
    await pool.query(`WITH batch AS (
      INSERT INTO users(name,username,email,password_hash)
      SELECT 'Candidato volumen ' || lpad(n::text, 2, '0'), 'volume-' || $2 || '-' || n,
        'volume-' || $2 || '-' || n || '@example.test', 'integration-test'
      FROM generate_series(1,28) n RETURNING id
    )
    INSERT INTO memberships(tenant_id,user_id,role,role_id)
    SELECT role.tenant_id,batch.id,'CUSTOM',role.id FROM batch CROSS JOIN roles role
    WHERE role.tenant_id=$1 AND role.code='MEMBER_BASE'`, [tenant.tenantId, suffix]);
  } finally {
    await pool.end();
  }
  await page.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1'
    ? route.continue() : route.abort());
  await page.goto(ready.uiOrigin + '/acceso');
  await page.getByLabel(/Correo electrónico o usuario/).fill(tenant.username);
  await page.locator('input[name=password]').fill(tenant.password);
  await page.getByRole('button', { name: /Iniciar sesión/ }).click();
  await page.waitForURL(/\/inicio/);
  const requests: URL[] = [];
  page.on('request', request => {
    const url = new URL(request.url());
    if (request.method() === 'GET' && url.pathname === '/api/users') requests.push(url);
  });
  await page.goto(ready.uiOrigin + '/roles');
  const card = page.locator('.role-card').filter({ has: page.getByText('Consulta adicional', { exact: true }) });
  await card.getByRole('button', { name: 'Ver 0 usuarios de Consulta adicional' }).click();
  const dialog = page.getByRole('dialog', { name: 'Consulta adicional', exact: true });
  await dialog.getByRole('button', { name: 'Agregar usuarios', exact: true }).click();
  await dialog.getByLabel('Buscar usuarios para agregar').fill('Candidato volumen');
  const first = dialog.getByRole('checkbox', { name: 'Seleccionar Candidato volumen 01', exact: true });
  await first.check();
  await dialog.getByRole('button', { name: 'Ir a la página 2', exact: true }).click();
  await dialog.getByRole('checkbox', { name: 'Seleccionar Candidato volumen 26', exact: true }).check();
  await expect(dialog.getByText('2 usuarios seleccionados', { exact: true })).toBeVisible();
  expect(requests.every(url => url.searchParams.has('roleId'))).toBe(true);
  expect(requests.some(url => url.searchParams.get('page') === '2'
    && url.searchParams.get('search') === 'Candidato volumen')).toBe(true);
});
