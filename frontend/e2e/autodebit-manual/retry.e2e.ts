import {test,expect} from '@playwright/test';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import pg from 'pg';
const work=process.env['ONBOARDING_E2E_WORK'];
if(!work?.startsWith('/tmp/algocredito-onboarding-e2e.'))throw Error('Disposable fixture required');
const ready=JSON.parse(readFileSync(resolve(work,'ready.json'),'utf8'));
const url=new URL(process.env['APP_E2E_DISPOSABLE_DATABASE_URL']??'');
if(url.hostname!=='127.0.0.1'||url.pathname!=='/onboarding_e2e_test')throw Error('Disposable database required');
test('191: reintento real, motivo, envío único, historial y cupo consumido',async({page},info)=>{
 const seed=ready.accounts[info.project.name],data=seed.accounts160.integration;
 const sql=new pg.Client({connectionString:url.toString()});await sql.connect();
 let executionId='';
 try{
  const result=await sql.query('SELECT id,status FROM customer_account_autodebit_executions WHERE loan_id=$1',[data.alertLoan.loanId]);
  expect(result.rows).toHaveLength(1);expect(result.rows[0].status).toBe('FAILED');executionId=result.rows[0].id;
  // Age only synthetic time in this isolated cluster; immutable runtime guards remain enabled.
  await sql.query('BEGIN');await sql.query('ALTER TABLE customer_account_autodebit_attempts DISABLE TRIGGER customer_account_autodebit_attempts_immutable_171');
  await sql.query("UPDATE customer_account_autodebit_attempts SET attempted_at=now()-interval '2 days' WHERE execution_id=$1",[executionId]);
  await sql.query('ALTER TABLE customer_account_autodebit_attempts ENABLE TRIGGER customer_account_autodebit_attempts_immutable_171');await sql.query('COMMIT');
 }finally{await sql.end();}
 await page.route('**/*',r=>new URL(r.request().url()).hostname==='127.0.0.1'?r.continue():r.abort());
 await page.goto(ready.uiOrigin+'/acceso');await page.getByLabel(/Correo electrónico o usuario/i).fill(seed.username);await page.locator('input[name=password]').fill(seed.password);await page.getByRole('button',{name:/Entrar a mi cuenta/}).click();await page.waitForURL(/\/inicio/);
 await page.goto(ready.uiOrigin+'/cuentas');await page.getByTestId('accounts-tab-alerts').click();
 const row=page.getByTestId('alert-row').filter({hasText:data.alertLoan.loanNumber});await row.getByTestId('alert-open').click();await page.getByTestId('alert-follow-up').click();
 const detail=page.getByTestId('exception-detail');await expect(detail.getByTestId('exception-retry')).toBeVisible();
 await detail.getByTestId('exception-retry').click();const confirm=page.getByRole('alertdialog');await expect(confirm).toContainText('único intento manual adicional');await confirm.locator('textarea').fill('Recuperación local sintética autorizada');
 let requests=0,release!:()=>void;const held=new Promise<void>(r=>release=r);let saved!:()=>void;const persisted=new Promise<void>(r=>saved=r);
 await page.route('**/api/accounts/autodebit/exceptions/*/retry',async route=>{requests++;const response=await route.fetch();expect(response.status()).toBe(200);saved();await held;await route.fulfill({response});});
 await confirm.getByRole('button',{name:'Reintentar cobro',exact:true}).click();await persisted;
 await expect(detail.getByTestId('exception-retry')).toBeDisabled();await expect(detail.getByRole('button',{name:'Cerrar',exact:true})).toHaveCount(2);for(const button of await detail.getByRole('button',{name:'Cerrar',exact:true}).all())await expect(button).toBeDisabled();expect(requests).toBe(1);
 release();await expect(detail.getByTestId('exception-attempts').locator('li')).toHaveCount(2);await expect(detail.getByTestId('exception-retry')).toHaveCount(0);await expect(detail).toContainText('Recuperación local sintética autorizada');
 const check=new pg.Client({connectionString:url.toString()});await check.connect();try{expect(Number((await check.query('SELECT count(*) FROM customer_account_autodebit_manual_retries WHERE execution_id=$1',[executionId])).rows[0].count)).toBe(1);}finally{await check.end();}
});
