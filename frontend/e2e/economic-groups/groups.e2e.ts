import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import pg from 'pg';

const work = process.env['ONBOARDING_E2E_WORK'];
const databaseUrl = process.env['APP_E2E_DISPOSABLE_DATABASE_URL'];
if (!work?.startsWith('/tmp/algocredito-onboarding-e2e.') || !databaseUrl
    || new URL(databaseUrl).hostname !== '127.0.0.1' || !databaseUrl.endsWith('/onboarding_e2e_test')) {
  throw new Error('La prueba necesita PostgreSQL desechable en loopback.');
}
const fixture = JSON.parse(readFileSync(resolve(work, 'ready.json'), 'utf8')) as {
  uiOrigin: string; accounts: Record<string, { tenantId: string; username: string; password: string }>;
};

async function login(page: Page, username: string, password: string) {
  await page.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
  await page.goto(fixture.uiOrigin + '/acceso');
  await page.getByLabel(/Correo electrónico o usuario/i).fill(username);
  await page.locator('input[autocomplete="current-password"]').fill(password);
  const [response] = await Promise.all([
    page.waitForResponse(value => value.url().endsWith('/api/auth/login')),
    page.getByRole('button', { name: /Iniciar sesión/i }).click()
  ]);
  if (!response.ok()) throw new Error(`Ingreso del usuario de prueba: ${response.status()} ${await response.text()}`);
  await expect(page).not.toHaveURL(/\/acceso/);
}

test('registra evidencia, exige revisión independiente y descubre el reporte', async ({ page, browser }, info) => {
  const account = fixture.accounts[info.project.name];
  const db = new pg.Client({ connectionString: databaseUrl });
  await db.connect();
  const memberA = randomUUID(), memberB = randomUUID(), reviewerId = randomUUID();
  const reviewer = `revisor-${reviewerId.slice(0, 8)}`;
  let today: string;
  try {
    const { rows: [owner] } = await db.query(`SELECT m.user_id,m.role_id,u.password_hash,b.id AS branch,o.current_policy_version_id AS policy,
      ((now() AT TIME ZONE o.timezone)::date)::text today
      FROM memberships m JOIN users u ON u.id=m.user_id JOIN organizations o ON o.id=m.tenant_id
      JOIN branches b ON b.tenant_id=m.tenant_id AND b.is_main
      WHERE m.tenant_id=$1 AND m.role='OWNER'`, [account.tenantId]);
    today = owner.today;
    await db.query("SELECT set_config('app.tenant_id',$1,false)", [account.tenantId]);
    // Dos usuarios activos necesitan más de un asiento. Se reutiliza el plan local sintético del E2E de Cumplimiento.
    await db.query(`UPDATE subscriptions SET plan_id=(SELECT id FROM plans WHERE code='ESSENTIAL'), status='ACTIVE',
      trial_ends_at=NULL, current_period_ends_at=now()+interval '1 month' WHERE tenant_id=$1`, [account.tenantId]);
    const policy = owner.policy ?? randomUUID();
    if (!owner.policy) {
      await db.query(`INSERT INTO tenant_policy_versions(id,tenant_id,version,config,config_hash,change_reason)
        VALUES($1,$2,1,'{}',encode(digest('{}','sha256'),'hex'),'Política sintética del navegador')`, [policy, account.tenantId]);
      await db.query('UPDATE organizations SET current_policy_version_id=$2 WHERE id=$1', [account.tenantId, policy]);
    }
    await db.query(`INSERT INTO users(id,name,username,email,password_hash)
      VALUES($1,'Revisor independiente',$2,$3,$4)`, [reviewerId, reviewer, `${reviewer}@example.test`, owner.password_hash]);
    const reviewerRole = randomUUID();
    await db.query(`INSERT INTO roles(id,tenant_id,code,name,permissions)
      VALUES($1,$2,'ECONOMIC_REVIEWER','Revisor de grupos',ARRAY[
        'clients.view','clients.compliance.view','clients.company.review','branches.view-all',
        'loans.view','reports.view','reports.export','sensitive.export'])`, [reviewerRole, account.tenantId]);
    await db.query(`INSERT INTO memberships(tenant_id,user_id,role,role_id) VALUES($1,$2,'CUSTOM',$3)`,
      [account.tenantId, reviewerId, reviewerRole]);
    await db.query(`INSERT INTO clients
        (id,tenant_id,first_name,last_name,phone,status,approval_status,created_by,reviewed_by,reviewed_at,
         policy_version_id,policy_snapshot,origin_branch_id,servicing_branch_id,party_type,legal_name,document_type,document_number)
      VALUES ($1,$3,'Luz','Sintética','8095550122','ACTIVE','APPROVED',$4,$5,now(),$6,'{}',$7,$7,'PERSON',NULL,'CEDULA',NULL),
             ($2,$3,'Mar','Sintética','8095550133','ACTIVE','APPROVED',$4,$5,now(),$6,'{}',$7,$7,
               'COMPANY','Mar Sintética SRL','RNC','101000015')`,
      [memberA, memberB, account.tenantId, owner.user_id, reviewerId, policy, owner.branch]);
    const loanId = randomUUID();
    await db.query(`INSERT INTO loans(id,tenant_id,client_id,loan_number,principal,currency,annual_interest_rate,installment_count,
          frequency,planned_first_payment_date,total_interest,total_payable,status,created_by,
          policy_version_id,policy_snapshot,origin_branch_id,servicing_branch_id)
        VALUES($1,$2,$3,'PRE-GRUPO-001',1200,'DOP',0,1,'MONTHLY',$4::date+30,0,1200,'ACTIVE',$5,$6,'{}',$7,$7)`,
      [loanId, account.tenantId, memberA, today, owner.user_id, policy, owner.branch]);
    await db.query(`INSERT INTO loan_disbursements(tenant_id,loan_id,idempotency_key,request_hash,operational_date,disbursed_by,status)
      VALUES($1,$2,$3,repeat('a',64),$4,$5,'CONFIRMED')`, [account.tenantId, loanId, randomUUID(), today, owner.user_id]);
    await db.query(`INSERT INTO installments(tenant_id,loan_id,installment_number,due_date,principal_amount,
      interest_amount,total_amount,paid_amount,balance_after,status)
      VALUES($1,$2,1,$3::date+30,1200,0,1200,0,0,'PENDING')`, [account.tenantId, loanId, today]);
  } finally {
    await db.end();
  }

  await login(page, account.username, account.password);
  await page.goto(fixture.uiOrigin + '/clientes');
  await page.getByRole('link', { name: 'Grupos económicos' }).click();
  await page.getByRole('button', { name: 'Nuevo grupo' }).click();
  await page.getByLabel('Nombre del grupo').fill('Grupo sintético La Costa');
  await page.getByLabel('Vigente desde').fill(today!);
  await page.getByLabel('Justificación').fill('Operaciones vinculadas por acuerdo documentado.');
  for (const name of ['Luz', 'Mar']) {
    await page.getByLabel('Nombre o documento').fill(`${name} Sintética`);
    await page.getByRole('button', { name: 'Buscar', exact: true }).click();
    await page.getByRole('button', { name: 'Agregar', exact: true }).click();
  }
  await page.getByLabel('Título de evidencia').fill('Acuerdo sintético');
  await page.getByLabel('Archivo', { exact: true }).setInputFiles({
    name: 'acuerdo.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n%%EOF\n')
  });
  await page.getByRole('button', { name: 'Adjuntar evidencia' }).click();
  await expect(page.getByText('Evidencia registrada.')).toBeVisible();
  await page.getByRole('button', { name: 'Agregar vínculo' }).click();
  await page.getByLabel('Desde', { exact: true }).selectOption(memberA);
  await page.getByLabel('Hacia', { exact: true }).selectOption(memberB);
  await page.getByLabel('Documento', { exact: true }).selectOption({ label: 'Acuerdo sintético' });
  await page.getByLabel('Qué acredita el documento').fill('Acuerdo de operaciones conjuntas.');
  await expect(page.getByRole('button', { name: 'Enviar a revisión' })).toBeEnabled();
  await page.getByRole('button', { name: 'Enviar a revisión' }).click();
  await expect(page.getByText('Pendiente de revisión', { exact: true })).toBeVisible();
  await expect(page.getByText('Otra persona autorizada debe revisar esta propuesta.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Aprobar versión' })).toHaveCount(0);

  const reviewerPage = await browser.newPage(info.project.use);
  await login(reviewerPage, reviewer, account.password);
  await reviewerPage.goto(page.url());
  await reviewerPage.getByText('Integrantes y evidencias').click();
  const download = reviewerPage.waitForEvent('download');
  await reviewerPage.getByRole('button', { name: 'Descargar evidencia adjunta' }).click();
  expect((await download).suggestedFilename()).toBe('evidencia.pdf');
  await reviewerPage.getByRole('button', { name: 'Aprobar versión' }).click();
  await reviewerPage.getByLabel('Motivo de la decisión').fill('Evidencia examinada y relaciones confirmadas.');
  await reviewerPage.getByRole('button', { name: 'Confirmar aprobación' }).click();
  await expect(reviewerPage.getByText('Vigente', { exact: true })).toBeVisible();
  await reviewerPage.getByRole('link', { name: 'Exposición y concentración' }).click();
  await expect(reviewerPage.getByRole('heading', { name: 'Exposición y concentración crediticia' })).toBeVisible();
  const result = reviewerPage.getByRole('row').filter({ hasText: 'Grupo sintético La Costa' });
  await expect(result).toContainText(/1[,.]200[,.]00/);
  await expect(result).toContainText(/100[,.]00/);
  for (const format of ['CSV', 'XLSX', 'PDF']) {
    const [file] = await Promise.all([
      reviewerPage.waitForEvent('download'),
      reviewerPage.getByRole('button', { name: new RegExp('Exportar ' + format) }).click()
    ]);
    const exported = await file.path();
    expect(exported).toBeTruthy();
    if (format === 'CSV') {
      expect(readFileSync(exported!, 'utf8')).toMatch(/Grupo sintético La Costa.*1200/);
    } else if (format === 'XLSX') {
      const xml = execFileSync('unzip', ['-p', exported!, 'xl/worksheets/sheet1.xml'], { encoding: 'utf8' });
      expect(xml).toContain('Grupo sintético La Costa');
      expect(xml).toContain('1200');
    } else {
      expect(readFileSync(exported!).subarray(0, 4).toString()).toBe('%PDF');
    }
  }
  await reviewerPage.goto(fixture.uiOrigin + '/reportes');
  await expect(reviewerPage.getByRole('link', { name: /Exposición y concentración crediticia/ })).toBeVisible();
  await reviewerPage.close();
  const auditDb = new pg.Client({ connectionString: databaseUrl });
  await auditDb.connect();
  try {
    const { rows } = await auditDb.query(`SELECT action,user_id AS actor_user_id FROM audit_logs
      WHERE tenant_id=$1 AND action LIKE 'ECONOMIC_GROUP_%' ORDER BY created_at,id`, [account.tenantId]);
    expect(rows.map(row => row.action)).toEqual([
      'ECONOMIC_GROUP_EVIDENCE_ADDED', 'ECONOMIC_GROUP_PROPOSED',
      'ECONOMIC_GROUP_EVIDENCE_DOWNLOADED', 'ECONOMIC_GROUP_APPROVED'
    ]);
    expect(rows[0].actor_user_id).toBe(rows[1].actor_user_id);
    expect(rows[2].actor_user_id).toBe(reviewerId);
    expect(rows[3].actor_user_id).toBe(reviewerId);
  } finally {
    await auditDb.end();
  }
});
