import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import pg from 'pg';

test('K5-A: preparación visible y política desactivada con bloqueo de apertura', async ({ page }, info) => {
  const work = process.env['ONBOARDING_E2E_WORK'];
  expect(work).toMatch(/^\/tmp\/algocredito-onboarding-e2e\./);
  const fixture = JSON.parse(readFileSync(resolve(work!, 'ready.json'), 'utf8'));
  const owner = fixture.accounts[info.project.name];
  const rnc = { desktop: '101000104', tablet: '101000112', mobile: '101000139' }[info.project.name]!;
  await page.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
  await page.goto(fixture.uiOrigin + '/acceso');
  await page.getByLabel(/Correo electrónico o usuario/i).fill(owner.username);
  await page.locator('input[name="password"][autocomplete="current-password"]').fill(owner.password);
  await page.getByRole('button', { name: /Iniciar sesión/i }).click();
  await expect(page).not.toHaveURL(/\/acceso/);

  await page.goto(fixture.uiOrigin + '/cumplimiento?seccion=politicas');
  await page.getByRole('button', { name:'Configurar política de ahorro empresarial' }).click();
  await expect(page.getByRole('checkbox', { name:'Autorizar preparación de expedientes' })).not.toBeChecked();
  await page.getByRole('button', { name:'Cancelar', exact:true }).click();
  await page.goto(fixture.uiOrigin + '/cuentas/preparacion-empresarial');
  await expect(page.getByRole('heading', { name:'Preparación de ahorro empresarial' })).toBeVisible();
  await page.getByRole('link', { name:'Buscar una empresa' }).click();
  await page.getByRole('button', { name:/Nuevo cliente/ }).first().click();
  await page.getByRole('button', { name:'Empresa', exact:true }).click();
  await page.locator('input[name="legalName"]').fill('Comercial K5 de prueba');
  await page.locator('input[name="documentNumber"]').fill(rnc);
  await page.locator('input[name="phone"]').fill('809-555-0112');
  await page.getByRole('button', { name:'Guardar cliente' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name:'Crear cliente' }).click();
  await expect(page.getByRole('button', { name:'Guardar cliente' })).toHaveCount(0);
  const db = new pg.Client({ connectionString:process.env['APP_E2E_DISPOSABLE_DATABASE_URL'] });
  await db.connect();
  try {
    const row = (await db.query('SELECT id FROM clients WHERE tenant_id=$1 AND normalized_document_number=$2',[owner.tenantId,rnc])).rows[0];
    expect(row?.id).toBeTruthy();
    await page.goto(fixture.uiOrigin + '/clientes/' + row.id + '?seccion=accounts');
    await expect(page.getByText('Apertura y operaciones empresariales deshabilitadas', { exact:false })).toBeVisible();
    await expect(page.getByText('Política institucional aprobada para preparar expedientes', { exact:false })).toContainText('Pendiente');
    await expect(page.getByRole('button', { name:'Nuevo instrumento' })).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
    const product = randomUUID(), version = randomUUID(), policy = randomUUID(), document = randomUUID(), file = randomUUID();
    const actor = (await db.query('SELECT created_by FROM clients WHERE id=$1', [row.id])).rows[0].created_by;
    await db.query('BEGIN');
    try {
      // The isolated fixture represents an independently approved synthetic policy.
      await db.query('SET LOCAL session_replication_role=replica');
      await db.query(`INSERT INTO account_products(id,tenant_id,code,product_type,created_by,current_version)
        VALUES($1,$2,'K5-E2E','SAVINGS_DEMAND',$3,1)`, [product,owner.tenantId,actor]);
      await db.query(`INSERT INTO account_product_versions(id,tenant_id,product_id,version,name,currency,change_reason,created_by)
        VALUES($1,$2,$3,1,'Ahorro sintético K5','DOP','Ensayo local',$4)`, [version,owner.tenantId,product,actor]);
      await db.query(`INSERT INTO compliance_policies(id,tenant_id,code,category,created_by)
        VALUES($1,$2,'K5-BUSINESS-SAVINGS','GOVERNANCE',$3)`, [policy,owner.tenantId,actor]);
      await db.query(`INSERT INTO compliance_policy_versions(tenant_id,policy_id,version,status,title,summary,content,
          effective_from,prepared_by,decided_by,decided_at,decision_reason,idempotency_key,request_hash)
        VALUES($1,$2,1,'APPROVED','Política sintética','Ensayo local',$3,current_date-2,$4,$5,now(),
          'Revisión sintética',gen_random_uuid(),repeat('b',64))`, [owner.tenantId,policy,JSON.stringify({
        schema:'business-savings-v1',preparationEnabled:true,requiredDocumentCategories:[]
      }),actor,randomUUID()]);
      await db.query(`INSERT INTO stored_files(id,tenant_id,storage_key,original_name,mime_type,extension,byte_size,sha256,malware_scan_status,created_by)
        VALUES($1,$2,$3,'acta.pdf','application/pdf','pdf',17,repeat('a',64),'CLEAN',$4)`, [file,owner.tenantId,'fixture/'+file,actor]);
      await db.query(`INSERT INTO client_company_documents(id,tenant_id,client_id,file_id,category,title,sha256,uploaded_by,idempotency_key)
        VALUES($1,$2,$3,$4,'OTHER','Acta sintética',repeat('a',64),$5,gen_random_uuid())`, [document,owner.tenantId,row.id,file,actor]);
      await db.query('COMMIT');
    } catch (error) {
      await db.query('ROLLBACK');
      throw error;
    }
    await page.goto(fixture.uiOrigin + '/cuentas/preparacion-empresarial');
    await page.getByLabel('Versión de producto').selectOption(version);
    await expect(page.getByText('Tipo de cliente configurado: Personas.', {exact:true})).toBeVisible();
    const eligibility = page.getByRole('form', { name:'Elegibilidad del producto' });
    await eligibility.getByRole('checkbox', { name:'Empresas' }).check();
    await eligibility.getByLabel('Motivo').fill('Preparación empresarial sintética');
    await eligibility.getByRole('button', { name:'Guardar elegibilidad' }).click();
    await expect(page.getByText('Tipo de cliente configurado: Personas y Empresas.', {exact:true})).toBeVisible();

    await page.goto(fixture.uiOrigin + '/clientes/' + row.id + '?seccion=accounts');
    const workspace = page.getByRole('region', { name:'Preparación de ahorro empresarial' });
    await workspace.getByLabel('Versión de producto').selectOption(version);
    await workspace.getByRole('button', { name:'Nuevo instrumento' }).click();
    const draft = workspace.getByRole('form', { name:'Preparar instrumento' });
    await draft.getByLabel('Título').fill('Contrato empresarial sintético');
    await draft.getByLabel('Documento del expediente').selectOption(document);
    await draft.getByLabel('Vigente desde').fill('2026-11-26');
    await draft.getByRole('button', { name:'Guardar borrador' }).click();
    await expect(workspace.getByText('Contrato empresarial sintético · v1')).toBeVisible();
    await expect(workspace.getByRole('button', { name:'Revisar instrumento' })).toHaveCount(0);
    await expect(workspace.getByText(/Apertura y operaciones empresariales deshabilitadas/)).toBeVisible();
    expect((await db.query('SELECT count(*)::int AS count FROM customer_account_parties WHERE client_id=$1', [row.id])).rows[0].count).toBe(0);

  } finally { await db.end(); }
});
