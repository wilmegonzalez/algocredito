import {test,expect} from '@playwright/test';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {randomUUID} from 'node:crypto';
import pg from 'pg';
import {seedTenant,purgeTenant,type E2ETenant} from '../seed';

/*
 * «Hoy» del calendario dentro de un diálogo modal. Safari no enfoca el botón
 * pulsado y pasa el foco al diálogo; el calendario lo tomaba como salida y se
 * cerraba antes del clic, así que «Hoy» no escribía nada.
 */
const work=process.env['ONBOARDING_E2E_WORK'];
if(!work?.startsWith('/tmp/algocredito-onboarding-e2e.'))throw Error('Disposable harness required');
const ready=JSON.parse(readFileSync(resolve(work,'ready.json'),'utf8'));
const db=process.env['APP_E2E_DISPOSABLE_DATABASE_URL']!;
if(!/^postgresql:\/\/[^@]+@127\.0\.0\.1:\d+\/onboarding_e2e_test$/.test(db))throw Error('Disposable database required');
let tenant:E2ETenant;
async function sql(text:string,values:unknown[]=[]){const pool=new pg.Pool({connectionString:db});try{return await pool.query(text,values);}finally{await pool.end();}}
test.beforeAll(async()=>{
 tenant=await seedTenant();
 const role=randomUUID();await sql("INSERT INTO roles(id,tenant_id,code,name,permissions) VALUES($1,$2,'DATE_TODAY','Equipo',ARRAY['dashboard.view'])",[role,tenant.tenantId]);
 const uid=randomUUID();await sql('INSERT INTO users(id,name,username,email,password_hash) VALUES($1,$2,$3,$4,$5)',[uid,'Operadora Demo',`t-${uid}`,`${uid}@example.test`,'synthetic-no-login']);
 await sql("INSERT INTO memberships(tenant_id,user_id,role,role_id) VALUES($1,$2,'CUSTOM',$3)",[tenant.tenantId,uid,role]);
});
test.afterAll(async()=>{await purgeTenant(tenant.tenantId);});

test('«Hoy» escribe la fecha en Vigencia desde del diálogo de función',async({page})=>{
 await page.route('**/*',r=>new URL(r.request().url()).hostname==='127.0.0.1'?r.continue():r.abort());
 await page.goto(ready.uiOrigin+'/acceso');await page.getByLabel(/Correo electrónico o usuario/).fill(tenant.username);await page.locator('input[name=password]').fill(tenant.password);await page.getByRole('button',{name:/Iniciar sesión/}).click();await page.waitForURL(/\/inicio/);
 await page.goto(ready.uiOrigin+'/usuarios');
 await page.getByRole('button',{name:/Cambiar función operativa de Operadora Demo:/}).click();
 const dialog=page.getByRole('dialog',{name:'Cambiar función operativa',exact:true});
 await dialog.locator('select[name=operationalType]').selectOption('BUSINESS_OFFICER');
 const date=dialog.locator('input[name=businessOfficerEffectiveFrom]');
 await expect(date).toHaveValue('');
 await date.scrollIntoViewIfNeeded();const box=(await date.boundingBox())!;
 await page.mouse.click(box.x+box.width*0.25,box.y+box.height/2);
 const calendar=page.locator('app-date-panel');await expect(calendar).toBeVisible();
 const today=await page.evaluate(()=>{const d=new Date();return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;});
 await calendar.getByRole('button',{name:'Hoy',exact:true}).click();
 await expect(calendar).toHaveCount(0);
 await expect(date).toHaveValue(today);
 await expect(dialog.getByText('Indica desde cuándo estará activa esta función.')).toHaveCount(0);
 await dialog.getByRole('button',{name:'Cancelar',exact:true}).click();
});
