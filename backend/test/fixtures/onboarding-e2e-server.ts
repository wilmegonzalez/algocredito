/** Real app/auth/RLS against the disposable onboarding cluster. No provider calls. */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import express from 'express';
import bcrypt from 'bcryptjs';
const work = process.env.ONBOARDING_E2E_WORK!;
const database = new URL(process.env.DATABASE_URL!);
assert.equal(process.env.NODE_ENV, 'test');
assert.equal(process.env.APP_TEST_DISPOSABLE_DATABASE, '1');
assert.equal(database.hostname, '127.0.0.1');
assert.equal(database.pathname, '/onboarding_e2e_test');
assert.ok(work?.startsWith('/tmp/algocredito-onboarding-e2e.'));
// Fail closed if any backend fetch tries to leave this machine.
const originalFetch = globalThis.fetch;
globalThis.fetch = ((input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  assert.equal(url.hostname, '127.0.0.1', 'External requests are forbidden in this fixture');
  return originalFetch(input, init);
}) as typeof fetch;
const ui = createServer();
await new Promise<void>(done => ui.listen(0, '127.0.0.1', done));
const uiOrigin = `http://127.0.0.1:${(ui.address() as AddressInfo).port}`;
Object.assign(process.env, {
  FILE_STORAGE_ROOT: resolve(work, 'private-files'),
  WEB_URL: uiOrigin, PUBLIC_API_URL: `${uiOrigin}/api`, COOKIE_SECURE: 'false',
  BILLING_PROVIDER: 'NONE', SUBSCRIPTION_BILLING_AUTHORITY: 'ALGOBACK',
  ALGOBACK_BILLING_API_BASE_URL: 'https://never-contact.invalid',
  ALGOBACK_BILLING_MODAL_BASE_URL: 'https://never-contact.invalid',
  ALGOBACK_BILLING_API_KEY: 'onboarding-synthetic-unused-key',
  ALGOBACK_BILLING_HMAC_SECRET: 'onboarding-synthetic-unused-hmac-secret-0001',
  ALGOBACK_BILLING_MAX_RETRIES: '0'
});
// Recuperación de contraseña: el correo de plataforma se escribe en un directorio
// privado del harness (spool, prohibido en producción) para leer el enlace.
if (process.env.RECOVERY_UI_E2E === '1') {
  Object.assign(process.env, { PLATFORM_MAIL_MODE: 'spool', PLATFORM_MAIL_SPOOL_DIR: resolve(work, 'mail-spool') });
}
// Cuentas de Clientes (160): la llave comercial solo existe en el simulador de
// desarrollo, que exige autoridad LOCAL. Nunca se usa fuera de este harness.
// La autorización regulatoria (161) se firma con una clave efímera cuyo
// almacén público solo se acepta en development/test.
let accountsSigner: import('../helpers/regulatory-signing.js').TestSigner | null = null;
if (process.env.ACCOUNTS_UI_E2E === '1') {
  Object.assign(process.env, { SUBSCRIPTION_BILLING_AUTHORITY: 'LOCAL', DEV_SUBSCRIPTION_SIMULATOR: 'true' });
  const { testSigner, trustFor } = await import('../helpers/regulatory-signing.js');
  accountsSigner = testSigner('e2e-harness');
  const trustFile = resolve(work, 'regulatory-trust.json');
  const browserProjects = ['desktop', 'tablet', 'mobile'];
const compliancePhases = [
  ...(process.env.C5_UI_E2E === '1' ? ['c5'] : []),
  ...(process.env.C6_UI_E2E === '1' ? ['c6'] : []),
  ...(process.env.C7_UI_E2E === '1' ? ['c7'] : [])
];
const fixtureProjects = process.env.BUSINESS_STRUCTURE_UI_E2E === '1'
  ? browserProjects.flatMap(project => [`k2-${project}`, `k3-${project}`, `k4-${project}`])
  : process.env.COMPLIANCE_SPLIT_UI_E2E === '1'
    ? browserProjects.flatMap(project => [project, ...compliancePhases.map(phase => `${phase}-${project}`)])
    : browserProjects;
if (process.env.CAPACITY_REUSE_FIXTURES !== '1')
    writeFileSync(trustFile, JSON.stringify(trustFor([{ signer: accountsSigner }])), { mode: 0o600 });
  process.env.REGULATORY_TRUST_FILE = trustFile;
}
const { createApp } = await import('../../src/app.js');
const { pool, withTenant, assertDatabaseMigrations, assertDatabaseSecurity } = await import('../../src/core/database/database.js');
const { createDefaultTenantRoles } = await import('../../src/core/security/permissions.js');
const { initializeOnboarding } = await import('../../src/modules/onboarding/onboarding.repository.js');
await assertDatabaseMigrations();
await assertDatabaseSecurity();
const accounts: Record<string, {
  tenantId: string;
  username: string;
  password: string;
  capacity?: { productId: string; note100Id: string };
  cash158?: Awaited<ReturnType<typeof import('./cash158-e2e-seed.js').seedCash158Ui>>;
  reconciliation?: Awaited<ReturnType<typeof import('./reconciliation-e2e-seed.js').seedReconciliationUi>>;
  compliance?: Awaited<ReturnType<typeof import('./compliance-e2e-seed.js').seedComplianceUi>>;
  accounts160?: Awaited<ReturnType<typeof import('./accounts-e2e-seed.js').seedAccountsUi>> & {
    loan?: Awaited<ReturnType<typeof import('./accounts-e2e-seed.js').seedAccountsUiLoan>>;
    integration?: Awaited<ReturnType<typeof import('./accounts-e2e-seed.js').seedAccountsIntegrationUi>>;
  };
}> = {};
const capacityTenants = Number(process.env.CAPACITY_FIXTURE_TENANTS ?? 0);
assert.ok(Number.isInteger(capacityTenants) && capacityTenants >= 0 && capacityTenants <= 20);
const capacityClients = Number(process.env.CAPACITY_CLIENTS_PER_TENANT ?? 250);
assert.ok(Number.isInteger(capacityClients) && capacityClients >= 0 && capacityClients <= 1000);
const browserProjects = ['desktop', 'tablet', 'mobile'];
const compliancePhases = [
  ...(process.env.C5_UI_E2E === '1' ? ['c5'] : []),
  ...(process.env.C6_UI_E2E === '1' ? ['c6'] : []),
  ...(process.env.C7_UI_E2E === '1' ? ['c7'] : [])
];
const fixtureProjects = process.env.BUSINESS_STRUCTURE_UI_E2E === '1'
  ? browserProjects.flatMap(project => [`k2-${project}`, `k3-${project}`, `k4-${project}`])
  : process.env.COMPLIANCE_SPLIT_UI_E2E === '1'
    ? browserProjects.flatMap(project => [project, ...compliancePhases.map(phase => `${phase}-${project}`)])
    : process.env.CASH_AUDITS_UI_E2E === '1'
      ? browserProjects.flatMap(project => [project, `cash-audit-closure-${project}`])
    : browserProjects;
if (process.env.CAPACITY_REUSE_FIXTURES === '1') {
  assert.ok(capacityTenants > 0);
  Object.assign(accounts, JSON.parse(readFileSync(resolve(work, 'capacity-fixtures.json'), 'utf8')));
} else for(const project of capacityTenants
  ? Array.from({ length: capacityTenants }, (_, i) => `tenant-${i}`) : fixtureProjects) {
  const tenantId = randomUUID(), ownerId = randomUUID();
  const username = `onboarding-${randomUUID().slice(0, 8)}`;
  const password = `Onboarding-${randomUUID()}`;
  let cash158: (typeof accounts)[string]['cash158'];
  let reconciliation: (typeof accounts)[string]['reconciliation'];
  let compliance: (typeof accounts)[string]['compliance'];
  let accounts160: (typeof accounts)[string]['accounts160'];
  await withTenant(tenantId, async (sql) => {
    await sql.query(`INSERT INTO organizations(id,name,slug,legal_name,address,contact_email,contact_phone)
    VALUES($1,'Empresa de prueba',$2,'Empresa de prueba SRL','Calle de prueba 1',$3,'8095550100')`, [tenantId, username, `${username}@example.test`]);
    await createDefaultTenantRoles(sql, tenantId);
    await sql.query(`INSERT INTO users(id,name,username,email,password_hash) VALUES($1,'Propietario de prueba',$2,$3,$4)`, [ownerId, username, `${username}@example.test`, await bcrypt.hash(password, 10)]);
    await sql.query(`INSERT INTO memberships(tenant_id,user_id,role,role_id)
    SELECT $1,$2,'OWNER',id FROM roles WHERE tenant_id=$1 AND code='OWNER'`, [tenantId, ownerId]);
    // Existing local trial path only, not a simulated paid subscription or provider activation.
    await sql.query(`INSERT INTO subscriptions(tenant_id,plan_id,status,trial_ends_at,billing_authority)
    SELECT $1,id,'TRIALING',now()+interval '7 days','LOCAL_LEGACY' FROM plans WHERE code='TRIAL'`, [tenantId]);
    await initializeOnboarding(sql, tenantId);
    if (process.env.COMPLIANCE_UI_E2E === '1') {
      const { seedComplianceUi } = await import('./compliance-e2e-seed.js');
      const phase = process.env.COMPLIANCE_SPLIT_UI_E2E === '1'
        ? compliancePhases.find(name => project.startsWith(`${name}-`))
        : undefined;
      compliance = await seedComplianceUi(sql, tenantId, ownerId, {
        investigations: phase === 'c5' || (process.env.COMPLIANCE_SPLIT_UI_E2E !== '1' && process.env.C5_UI_E2E === '1'),
        reports: phase === 'c6' || (process.env.COMPLIANCE_SPLIT_UI_E2E !== '1' && process.env.C6_UI_E2E === '1'),
        program: phase === 'c7' || (process.env.COMPLIANCE_SPLIT_UI_E2E !== '1' && process.env.C7_UI_E2E === '1')
      });
    }
    if (process.env.CASH158_UI_E2E === '1') {
      const { seedCash158Ui } = await import('./cash158-e2e-seed.js');
      cash158 = await seedCash158Ui(sql, tenantId, ownerId, project.startsWith('cash-audit-closure-'));
    }
    if (process.env.ACCOUNTS_UI_E2E === '1') {
      const { seedAccountsUi } = await import('./accounts-e2e-seed.js');
      accounts160 = await seedAccountsUi(sql, tenantId, ownerId);
      // This journey explicitly assigns review/document privileges to its
      // independent reviewer. Other financial/security fixtures keep their roles.
      if(process.env.MEMBER_COMPLIANCE_UI_E2E==='1')await sql.query(`UPDATE roles SET permissions=permissions||ARRAY['clients.compliance.view','clients.compliance.review','clients.documents.view']::text[] WHERE tenant_id=$1 AND code='ACCOUNTS_APPROVER'`,[tenantId]);
    }
  });
  if (accountsSigner) {
    const { authorizeAccountsUi } = await import('./accounts-e2e-seed.js');
    await authorizeAccountsUi(tenantId, accountsSigner);
  }
  if (accounts160) {
    const { seedAccountsUiLoan } = await import('./accounts-e2e-seed.js');
    accounts160 = { ...accounts160, loan: await seedAccountsUiLoan(tenantId, ownerId, accounts160.clientId) };
    // 2H: validación integral de la interfaz, con su propia semilla (solo en ese harness).
    if (process.env.ACCOUNTS_INTEGRATION_UI_E2E === '1') {
      const { seedAccountsIntegrationUi } = await import('./accounts-e2e-seed.js');
      accounts160 = { ...accounts160, integration: await seedAccountsIntegrationUi(tenantId, ownerId, accounts160,
        { deferInterestWorker: process.env.ACCOUNTS_RECOVERY_FIXTURE === '1' && project === 'desktop' }) };
    }
  }
  if (process.env.RECONCILIATION_UI_E2E === '1') {
    const { seedReconciliationUi } = await import('./reconciliation-e2e-seed.js');
    reconciliation = await seedReconciliationUi(tenantId, ownerId);
  }
  const capacity = capacityTenants && accounts160?.integration
    ? await withTenant(tenantId, async sql => (await sql.query<{ productId: string; note100Id: string }>(
      `SELECT product_id AS "productId", (SELECT id FROM currency_denominations WHERE currency='DOP' AND face_value=100) AS "note100Id"
       FROM customer_accounts WHERE tenant_id=$1 AND id=$2`, [tenantId, accounts160!.integration!.accountId])).rows[0]!)
    : undefined;
  if (process.env.REPORT_PORTFOLIO_UI_E2E === '1' && project === 'desktop') {
    const { recordPortfolioObservation } = await import('../../src/modules/reports/report-portfolio-capture.js');
    await withTenant(tenantId, sql => recordPortfolioObservation(sql, tenantId));
  }
  if (process.env.REPORT_COLLECTION_220_TEST === '1' && project === 'desktop' && accounts160?.loan) {
    const { seedCollectionCohort } = await import('./report-collection-e2e-seed.js');
    const reviewerId = await withTenant(tenantId, async sql => {
      await sql.query(`UPDATE roles SET permissions=permissions||ARRAY['payments.view','collections.view','branches.view-all',
        'reports.view','accounting.period.manage'] WHERE tenant_id=$1 AND code='ACCOUNTS_APPROVER'`,[tenantId]);
      return (await sql.query('SELECT id FROM users WHERE username=$1',[accounts160!.approver.username])).rows[0].id as string;
    });
    const dates = await seedCollectionCohort(tenantId,ownerId,reviewerId,accounts160.loan.loanId);
    if (process.env.REPORT_OBLIGATION_222_TEST === '1') {
      const { runWithBranchContext } = await import('../../src/core/database/branch-request-context.js');
      const { mutateCollectionRevision } = await import('../../src/modules/reports/report-collection-revisions.js');
      const scope = {mode:'ALL' as const,branchId:null,canViewAll:true,allowedBranchIds:[],branches:[]};
      const act = (review: boolean, userId: string, revisionId: string, body: unknown) => runWithBranchContext(scope, () =>
        new Promise<{id:string,status:string}>((resolve,reject) => {
          const req = {
            auth: {tenantId,userId,role:userId===ownerId ? 'OWNER' : 'CUSTOM',
              permissions:userId===ownerId ? ['*'] : ['reports.view','collections.view','payments.view','accounting.period.manage','branches.view-all']},
            branchContext:scope,params:{revisionId},body
          } as unknown as import('express').Request;
          const res = {status(){return this;},json(value:{id:string,status:string}){resolve(value);}} as unknown as import('express').Response;
          void Promise.resolve(mutateCollectionRevision(review)(req,res,reject)).catch(reject);
        }));
      const proposed=await act(false,ownerId,'',{opensOn:dates.start,closesOn:dates.finish,reason:'Recálculo sintético de navegador'});
      const approved=await act(true,reviewerId,proposed.id,{status:'APPROVED',reason:'Revisión independiente sintética de navegador'});
      assert.equal(approved.status,'APPROVED');
    }
    writeFileSync(resolve(work,'collection-cohort.json'),JSON.stringify(dates));
  }
  const syntheticClients = process.env.REPORT_EXPORT_UI_E2E === '1' && project === 'desktop'
    ? 5001 : capacityTenants ? capacityClients : 0;
  if (syntheticClients) await withTenant(tenantId, async sql => {
    await sql.query(`INSERT INTO clients(id,tenant_id,first_name,last_name,phone,created_by,reviewed_by,reviewed_at,
        approval_status,status,policy_version_id,policy_snapshot,origin_branch_id,servicing_branch_id)
      SELECT gen_random_uuid(),o.id,'Cliente','Sintético '||g.n,'8095550100',$2,$2,now(),
        'APPROVED','ACTIVE',o.current_policy_version_id,'{}',b.id,b.id
      FROM organizations o JOIN branches b ON b.tenant_id=o.id AND b.is_main
      CROSS JOIN generate_series(1,$3::int) g(n) WHERE o.id=$1`, [tenantId, ownerId, syntheticClients]);
  });
  accounts[project] = { tenantId, username, password, ...(capacity ? { capacity } : {}), ...(cash158 ? { cash158 } : {}), ...(reconciliation ? { reconciliation } : {}), ...(compliance ? { compliance } : {}), ...(accounts160 ? { accounts160 } : {}) };
}
if (capacityTenants) writeFileSync(resolve(work, 'capacity-fixtures.json'), JSON.stringify(accounts), { mode: 0o600 });
const amlLoop=process.env.AML_UI_E2E === '1'
  ? (await import('../../src/modules/compliance/aml.service.js')).startAmlWorker() : undefined;
const stopReportWorker = process.env.REPORT_EXPORT_UI_E2E === '1'
  ? (await import('../../src/modules/operations/job-worker.service.js')).startJobWorker() : undefined;
const api = createApp(), web = express();
web.use((req, res, next) => req.path.startsWith('/api/') || req.path.startsWith('/internal/') ? api(req, res, next) : next());
const dist = resolve(process.env.LOCAL_UI_FRONTEND_DIST ?? '../frontend/dist/algocredito-frontend');
// Cabeceras del borde de producción (deployment/nginx/app.conf.j2), solo si el arnés las pide: sin
// ellas un bloqueo de CSP del navegador no aparece en local, y con ellas sí.
const edgeCsp = process.env['E2E_FRONTEND_CSP'];
if (edgeCsp) {
  web.use((_req, res, next) => {
    res.setHeader('Content-Security-Policy', edgeCsp);
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    next();
  });
}
web.use(express.static(dist));
web.use((_req, res) => res.sendFile(resolve(dist, 'index.html')));
ui.on('request', web);
writeFileSync(resolve(work, 'ready.json'), JSON.stringify({ uiOrigin, accounts }), { mode: 0o600 });
process.on('SIGTERM', () => {
  ui.closeAllConnections();
  ui.close();
  void Promise.all([amlLoop?.stop(), stopReportWorker?.()])
    .then(() => import('../../src/modules/accounts/regulatory-import.repository.js'))
    .then(({ closeRegulatoryPool }) => closeRegulatoryPool())
    .finally(() => pool.end()).finally(() => process.exit(0));
});
