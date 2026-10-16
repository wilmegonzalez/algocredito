import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { openSidebarLink } from '../navigation';

const work=process.env['BILLING_E2E_WORK'];
if(!work?.startsWith('/tmp/algocredito-billing-e2e.')||process.env['BILLING_E2E_UPDATED_CONTRACT']!=='1'
  ||process.env['BILLING_E2E_TERMINAL_RECOVERY']!=='1')throw new Error('Use isolated terminal-recovery harness');
const ready:{uiOrigin:string;username:string;password:string}=JSON.parse(readFileSync(resolve(work,'ready.json'),'utf8'));
const state=():{records:{path:string;method:string;bodyKeys:string[]}[];subscription:{proximo_cobro:string;estado:string}}=>JSON.parse(readFileSync(resolve(work,'state.json'),'utf8'));

test('expired unpaid legacy contract with old date: recover, confirm purchase once, renew and reload',async({browser})=>{
  const context=await browser.newContext({ignoreHTTPSErrors:true});const page=await context.newPage();
  try {
    await page.goto(ready.uiOrigin+'/acceso');await page.getByLabel(/Correo electrónico o usuario/i).fill(ready.username);
    await page.locator('input[name="password"]').fill(ready.password);
    await page.getByRole('button',{name:/Entrar a mi cuenta/i}).click();await page.waitForURL(/\/inicio/);
    const menu=page.getByRole('button',{name:'Abrir menú',exact:true});if(await menu.isVisible())await menu.click();
    await openSidebarLink(page,/^Suscripción$/);
    const plan=page.locator('.plan-card').filter({has:page.getByRole('heading',{name:'Esencial',exact:true})});
    const choose=plan.getByRole('button',{name:'Elegir plan',exact:true});await expect(choose).toBeEnabled();
    expect(state().subscription.proximo_cobro).toBe('2000-10-08');
    expect(state().records.filter(r=>r.method==='POST'&&r.path==='/api/w/suscripciones')).toHaveLength(0);
    await expect(page.getByText('Sin pago confirmado',{exact:true})).toBeVisible();
    await choose.click();await expect(page.getByRole('alertdialog')).toBeVisible();
    expect(state().records.filter(r=>r.method==='POST'&&r.path==='/api/w/suscripciones')).toHaveLength(0);
    await page.getByRole('alertdialog').getByRole('button',{name:'Confirmar contratación',exact:true}).click();
    await expect(page.getByRole('button',{name:'Cancelar suscripción',exact:true})).toBeVisible();
    const signup=state().records.filter(r=>r.method==='POST'&&r.path==='/api/w/suscripciones');expect(signup).toHaveLength(1);
    expect(signup[0]!.bodyKeys).toContain('cobrar_ahora');expect(signup[0]!.bodyKeys).not.toContain('fecha_primer_cobro');
    expect(signup[0]!.bodyKeys).not.toContain('monto');expect(state().subscription.proximo_cobro).toBe('2099-01-01');
    expect(state().records.filter(r=>r.path.endsWith('/estado')||r.path.endsWith('/cobrar'))).toHaveLength(0);
    await page.reload();await expect(page.getByRole('button',{name:'Cancelar suscripción',exact:true})).toBeVisible();
    expect(state().records.filter(r=>r.method==='POST'&&r.path==='/api/w/suscripciones')).toHaveLength(1);
  } finally {await context.close();}
});
