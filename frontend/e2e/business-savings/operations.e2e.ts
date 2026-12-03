import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import pg from 'pg';

/**
 * K5-B: una cuenta de empresa pide la instrucción de sus firmantes al retirar; una cuenta de persona no.
 * El arnés siembra datos sintéticos en su base desechable; el servidor y la base revalidan al ejecutar.
 */
test('K5-B: el retiro de una cuenta de empresa exige firmantes y evidencia', async ({ page }, info) => {
  const work = process.env['ONBOARDING_E2E_WORK'];
  expect(work).toMatch(/^\/tmp\/algocredito-onboarding-e2e\./);
  const fixture = JSON.parse(readFileSync(resolve(work!, 'ready.json'), 'utf8'));
  const owner = fixture.accounts[info.project.name];
  const rnc = { desktop: '101000171', tablet: '101000198', mobile: '101000201' }[info.project.name]!;
  await page.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());

  const db = new pg.Client({ connectionString: process.env['APP_E2E_DISPOSABLE_DATABASE_URL'] });
  await db.connect();
  const ids = { company: randomUUID(), product: randomUUID(), version: randomUUID(), policy: randomUUID(), file: randomUUID(),
    document: randomUUID(), person: randomUUID(), relationship: randomUUID(), power: randomUUID(), signer: randomUUID(),
    account: randomUUID() };
  try {
    const base = (await db.query(`SELECT o.current_policy_version_id AS policy, b.id AS branch,
        (SELECT user_id FROM memberships WHERE tenant_id=o.id AND role='OWNER' LIMIT 1) AS actor
      FROM organizations o JOIN branches b ON b.tenant_id=o.id AND b.is_main WHERE o.id=$1`, [owner.tenantId])).rows[0];
    const reviewer = randomUUID();
    await db.query('BEGIN');
    try {
      // The isolated fixture represents an approved policy, dossier and signer; no legal validity is implied.
      await db.query('SET LOCAL session_replication_role=replica');
      expect(base.policy, 'El recorrido requiere el arnés ACCOUNTS_UI_E2E=1').toBeTruthy();
      await db.query(`INSERT INTO clients(id,tenant_id,first_name,last_name,party_type,legal_name,document_type,document_number,
        phone,created_by,approval_status,status,policy_version_id,policy_snapshot,origin_branch_id,servicing_branch_id)
        VALUES($1,$2,'Comercial K5B','','COMPANY','Comercial K5B, S.R.L.','RNC',$3,'8095550211',$4,'APPROVED','ACTIVE',$5,'{}',$6,$6)`,
      [ids.company, owner.tenantId, rnc, base.actor, base.policy, base.branch]);
      await db.query(`INSERT INTO account_products(id,tenant_id,code,product_type,created_by,current_version)
        VALUES($1,$2,'K5B-E2E','SAVINGS_DEMAND',$3,1)`, [ids.product, owner.tenantId, base.actor]);
      await db.query(`INSERT INTO account_product_versions(id,tenant_id,product_id,version,name,currency,change_reason,created_by)
        VALUES($1,$2,$3,1,'Ahorro empresarial sintético','DOP','Ensayo local',$4)`, [ids.version, owner.tenantId, ids.product, base.actor]);
      await db.query(`INSERT INTO business_savings_product_eligibility(tenant_id,product_version_id,revision,party_types,actor_id,reason)
        VALUES($1,$2,1,ARRAY['PERSON','COMPANY'],$3,'Ensayo local')`, [owner.tenantId, ids.version, base.actor]);
      await db.query(`INSERT INTO compliance_policies(id,tenant_id,code,category,created_by)
        VALUES($1,$2,'K5-BUSINESS-SAVINGS','GOVERNANCE',$3)`, [ids.policy, owner.tenantId, base.actor]);
      await db.query(`INSERT INTO compliance_policy_versions(tenant_id,policy_id,version,status,title,summary,content,
          effective_from,prepared_by,decided_by,decided_at,decision_reason,idempotency_key,request_hash)
        VALUES($1,$2,1,'APPROVED','Política sintética','Ensayo local',$3,current_date-2,$4,$5,now(),
          'Revisión sintética',gen_random_uuid(),repeat('b',64))`, [owner.tenantId, ids.policy, JSON.stringify({
        schema: 'business-savings-v1', preparationEnabled: true, operationsEnabled: true, requiredDocumentCategories: [] }), base.actor,
        reviewer]);
      await db.query(`INSERT INTO stored_files(id,tenant_id,storage_key,original_name,mime_type,extension,byte_size,sha256,malware_scan_status,created_by)
        VALUES($1,$2,$3,'acta.pdf','application/pdf','pdf',17,repeat('a',64),'CLEAN',$4)`, [ids.file, owner.tenantId, 'fixture/' + ids.file, base.actor]);
      await db.query(`INSERT INTO client_company_documents(id,tenant_id,client_id,file_id,category,title,sha256,uploaded_by,idempotency_key)
        VALUES($1,$2,$3,$4,'OTHER','Acta de firmantes',repeat('a',64),$5,gen_random_uuid())`,
      [ids.document, owner.tenantId, ids.company, ids.file, base.actor]);
      await db.query(`INSERT INTO client_related_persons(id,tenant_id,full_name,document_type,document_country,document_number,
        normalized_document,nationality,created_by) VALUES($1,$2,'Ana Firmante','CEDULA','DO','00113456789','00113456789','DO',$3)`,
      [ids.person, owner.tenantId, base.actor]);
      await db.query(`INSERT INTO client_company_relationships(id,tenant_id,company_client_id,relationship_type,counterpart_person_id,
        status,created_by,idempotency_key) VALUES($1,$2,$3,'LEGAL_REPRESENTATIVE',$4,'ACTIVE',$5,gen_random_uuid())`,
      [ids.relationship, owner.tenantId, ids.company, ids.person, base.actor]);
      await db.query(`INSERT INTO client_representation_powers(id,tenant_id,company_client_id,relationship_id,document_id,acts,
        signature_mode,required_signatures,valid_from,valid_until,status,prepared_by,reviewed_by,reviewed_at,idempotency_key)
        VALUES($1,$2,$3,$4,$5,ARRAY['ACCOUNT_WITHDRAW','ACCOUNT_TRANSFER','ACCOUNT_CLOSE'],'INDIVIDUAL',1,current_date-10,current_date+100,
          'APPROVED',$6,$7,now(),gen_random_uuid())`, [ids.power, owner.tenantId, ids.company, ids.relationship, ids.document, base.actor, reviewer]);
      await db.query(`INSERT INTO business_savings_instruments(tenant_id,id,client_id,product_version_id,kind,series_id,revision,title,
          evidence_id,power_id,acts,currency,valid_from,prepared_by,status,decided_by,decided_at,decision_reason)
        VALUES($1,$2,$3,$4,'SIGNER',$2,1,'Firmante individual',$5,$6,ARRAY['ACCOUNT_WITHDRAW'],'DOP',current_date-1,$7,
          'APPROVED',$8,now(),'Revisión sintética')`,
      [owner.tenantId, ids.signer, ids.company, ids.version, ids.document, ids.power, base.actor, reviewer]);
      await db.query(`INSERT INTO customer_accounts(id,tenant_id,product_id,product_version_id,product_type,currency,branch_id,
          account_number,status,requested_by,decided_by,decided_at,activated_at,idempotency_key,request_fingerprint)
        VALUES($1,$2,$3,$4,'SAVINGS_DEMAND','DOP',$5,$6,'ACTIVE',$7,$7,now(),now(),gen_random_uuid(),repeat('c',64))`,
      [ids.account, owner.tenantId, ids.product, ids.version, base.branch, `AHO-K5B-${info.project.name.toUpperCase()}`, base.actor]);
      await db.query(`INSERT INTO customer_account_parties(tenant_id,account_id,client_id,role,created_by)
        VALUES($1,$2,$3,'PRIMARY_HOLDER',$4)`, [owner.tenantId, ids.account, ids.company, base.actor]);
      await db.query('COMMIT');
    } catch (error) {
      await db.query('ROLLBACK');
      throw error;
    }
  } finally {
    await db.end();
  }

  await page.goto(fixture.uiOrigin + '/acceso');
  await page.getByLabel(/Correo electrónico o usuario/i).fill(owner.username);
  await page.locator('input[name="password"][autocomplete="current-password"]').fill(owner.password);
  await page.getByRole('button', { name: /Iniciar sesión/i }).click();
  await expect(page).not.toHaveURL(/\/acceso/);

  await page.goto(fixture.uiOrigin + '/cuentas/' + ids.account);
  await page.getByTestId('declaration-required').getByRole('link', { name: 'Mi perfil' }).click();
  await page.getByTestId('profile-integrity-tab').click();
  await page.getByTestId('declaration-start').click();
  const saved = page.waitForResponse(r => r.url().endsWith('/api/me/conflict-declaration') && r.request().method() === 'POST');
  await page.getByTestId('declaration-submit').click();
  expect((await saved).status()).toBe(201);
  await expect(page.getByTestId('declaration-state')).toContainText('Vigente');
  await page.goBack();

  await page.getByTestId('withdrawal-new').click();
  const signers = page.getByRole('group', { name: 'Firmantes de la empresa' });
  await expect(signers).toBeVisible();
  await expect(signers.getByRole('checkbox', { name: /Ana Firmante · individual/ })).toBeVisible();
  await expect(signers.getByText('una firma registrada no acredita su validez jurídica', { exact: false })).toBeVisible();
  await signers.getByRole('checkbox', { name: /Ana Firmante/ }).check();
  await signers.getByLabel('Evidencia de la instrucción').selectOption(ids.document);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);

  // Una cuenta de persona no pide firmantes.
  const person = fixture.accounts[info.project.name].accounts160?.integration?.accountId as string | undefined;
  if (person) {
    await page.goto(fixture.uiOrigin + '/cuentas/' + person);
    await page.getByTestId('withdrawal-new').click();
    await expect(page.getByRole('group', { name: 'Firmantes de la empresa' })).toHaveCount(0);
  }
});
