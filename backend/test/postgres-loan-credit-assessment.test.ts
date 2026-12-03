import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import express from 'express';
import pg from 'pg';
import { seedCashTenant, type CashFixture } from './helpers/cash-fixture.js';
import { insertAssignment } from '../src/modules/business-officers/business-officers.repository.js';
import { purgeAsOwner } from './helpers/owner-cleanup.js';

test('Evaluación crediticia: los contratos de simulación y préstamos conservan permisos y alcance', {
  skip: process.env.RUN_POSTGRES_TESTS !== '1'
}, async t => {
  const { pool, withTenant } = await import('../src/core/database/database.js');
  const { runWithBranchContext } = await import('../src/core/database/branch-request-context.js');
  const { customersRouter } = await import('../src/modules/customers/customers.routes.js');
  const { clientIncomeAvailable } = await import('../src/modules/customers/client-income.service.js');
  const { loansRouter } = await import('../src/modules/loans/loans.routes.js');
  const { errorHandler } = await import('../src/core/http/error.middleware.js');
  const tenants: CashFixture[] = [];
  const fixtures = [];
  try {
    const setup = await pool.connect();
    try {
      for (const label of ['EvaluacionA', 'EvaluacionB']) {
        const fixture = await seedCashTenant(setup, { label });
        tenants.push(fixture);
        await insertAssignment(setup, {
          tenantId: fixture.tenantId, officerUserId: fixture.cashierId, assignedBy: fixture.ownerId,
          reason: 'Prueba sintética', effectiveFrom: null, effectiveUntil: null
        });
        const productId = randomUUID();
        const clientId = randomUUID();
        await setup.query(`INSERT INTO loan_products
          (id,tenant_id,name,minimum_amount,maximum_amount,annual_interest_rate,calculation_method,
           minimum_installments,maximum_installments,allowed_frequencies,created_by,updated_by)
          VALUES($1,$2,$3,100,50000,24,'FRENCH_AMORTIZATION',1,60,ARRAY['MONTHLY','WEEKLY']::text[],$4,$4)`,
        [productId, fixture.tenantId, label, fixture.ownerId]);
        await setup.query(`INSERT INTO clients
          (id,tenant_id,first_name,last_name,phone,status,approval_status,created_by,reviewed_by,reviewed_at,
           assigned_to,policy_version_id,policy_snapshot,origin_branch_id,servicing_branch_id)
          VALUES($1,$2,'Cliente','Sintetico','8095550100','ACTIVE','APPROVED',$3,$3,now(),$4,$5,'{}',$6,$6)`,
        [clientId, fixture.tenantId, fixture.ownerId, fixture.cashierId, fixture.policyVersionId, fixture.branchId]);
        const loanId = randomUUID();
        await setup.query(`INSERT INTO loans
          (id,tenant_id,client_id,loan_number,currency,principal,annual_interest_rate,installment_count,
           frequency,planned_first_payment_date,total_interest,total_payable,status,created_by,
           assigned_to,policy_version_id,policy_snapshot,origin_branch_id,servicing_branch_id)
          VALUES($1,$2,$3,'PRE-EVAL-SINTETICO','DOP',5000,0,2,'MONTHLY',CURRENT_DATE+30,0,5000,
            'PENDING_APPROVAL',$4,$5,$6,'{}',$7,$7)`,
        [loanId, fixture.tenantId, clientId, fixture.ownerId, fixture.cashierId, fixture.policyVersionId, fixture.branchId]);
        const otherBranchId = randomUUID();
        await setup.query(`INSERT INTO branches (id,tenant_id,code,name,currency,timezone,is_main,status)
          VALUES($1,$2,'EVAL-OTRA','Otra sucursal sintética','DOP','America/Santo_Domingo',false,'ACTIVE')`,
        [otherBranchId, fixture.tenantId]);
        fixtures.push({ fixture, productId, clientId, loanId, otherBranchId });
      }
    } finally { setup.release(); }

    const [local, foreign] = fixtures;
    const usesProfileIncome = await withTenant(local.fixture.tenantId, clientIncomeAvailable);
    const incomeRead = usesProfileIncome ? ['clients.income.view'] : [];
    const reader = ['loans.view', 'loan-products.view'];
    const actors = new Map([
      ['reader', { userId: local.fixture.officerId, permissions: reader }],
      ['writer', { userId: local.fixture.officerId, permissions: [...reader, ...incomeRead, 'loans.edit'] }],
      ['profile-editor', { userId: local.fixture.ownerId, permissions: ['clients.view', 'clients.income.edit'] }],
      ['with-documents', { userId: local.fixture.officerId, permissions: [...reader, ...incomeRead, 'loans.edit', 'loans.contracts.view'] }],
      ['assigned-writer', { userId: local.fixture.cashierId, permissions: [...reader, ...incomeRead, 'loans.edit', 'portfolio.assigned'] }],
      ['override', { userId: local.fixture.officerId, permissions: [...reader, 'loans.interest-rate.override'] }],
      ['create', { userId: local.fixture.officerId, permissions: ['loans.create', 'loan-products.view'] }],
      ['restricted', { userId: local.fixture.officerId, permissions: [...reader, 'portfolio.assigned'] }],
      ['assigned', { userId: local.fixture.cashierId, permissions: [...reader, 'portfolio.assigned'] }],
      ['other-branch', { userId: local.fixture.officerId, permissions: reader }],
      ['no-product', { userId: local.fixture.officerId, permissions: ['loans.view'] }]
    ]);
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      const actorName = req.get('x-test-actor') ?? '';
      const actor = actors.get(actorName)!;
      const branchContext = actorName === 'other-branch'
        ? { mode: 'BRANCH' as const, branchId: local.otherBranchId, canViewAll: false,
            allowedBranchIds: [local.otherBranchId], branches: [] }
        : local.fixture.branchContext;
      Object.assign(req, {
        auth: { tenantId: local.fixture.tenantId, role: 'CUSTOM', ...actor },
        branchContext
      });
      runWithBranchContext(branchContext, next);
    });
    app.use(customersRouter, loansRouter, errorHandler);
    const server = app.listen(0, '127.0.0.1');
    try {
      await once(server, 'listening');
      const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      const call = (actor: string, url: string, body?: object) => fetch(origin + url, {
        method: body ? 'POST' : 'GET',
        headers: { 'x-test-actor': actor, 'content-type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined
      });
      const base = { productId: local.productId, principal: 12000, installmentCount: 6, frequency: 'MONTHLY' };
      const simulate = (actor: string, data = {}) => call(actor, '/loans/simulate', { ...base, ...data });

      await t.test('simula alternativas y tasa autorizada con el motor vigente, sin persistir un préstamo', async () => {
        const count = () => withTenant(local.fixture.tenantId, async db =>
          (await db.query('SELECT count(*)::int AS total FROM loans WHERE tenant_id=$1', [local.fixture.tenantId])).rows[0].total);
        const before = await count();
        const baseline = await simulate('create');
        assert.equal(baseline.status, 200);
        const standard = await baseline.json();
        assert.equal(standard.annualInterestRate, 24);
        assert.equal(standard.schedule.length, 6);
        const alternative = await simulate('override', { principal: 13000, installmentCount: 8, frequency: 'WEEKLY', annualInterestRate: 30 });
        assert.equal(alternative.status, 200);
        const weekly = await alternative.json();
        assert.equal(weekly.currency, 'DOP');
        assert.equal(weekly.frequency, 'WEEKLY');
        assert.equal(weekly.interestRateSource, 'OVERRIDE');
        assert.equal(weekly.annualInterestRate, 30);
        assert.equal(weekly.schedule.length, 8);
        assert.notEqual(weekly.summary.totalPayable, standard.summary.totalPayable);
        assert.equal(await count(), before);
      });

      await t.test('rechaza catálogo sin permiso, tasas no autorizadas y productos de otra empresa', async () => {
        assert.equal((await simulate('no-product')).status, 403);
        const rejected = await simulate('reader', { annualInterestRate: 30 });
        assert.equal(rejected.status, 400);
        assert.equal((await rejected.json()).code, 'RATE_NOT_ALLOWED');
        const inaccessible = await simulate('reader', { productId: foreign.productId });
        assert.equal(inaccessible.status, 404);
        assert.equal((await inaccessible.json()).code, 'PRODUCT_NOT_FOUND');
      });

      await t.test('la consulta de obligaciones visibles requiere permiso y conserva tenant, sucursal y cartera', async () => {
        const url = `/clients/${local.clientId}/loans?page=1&limit=5`;
        assert.equal((await call('create', url)).status, 403);
        assert.equal((await call('restricted', url)).status, 404);
        assert.equal((await call('other-branch', url)).status, 404);
        assert.equal((await call('reader', `/clients/${foreign.clientId}/loans`)).status, 404);
        const authorized = await call('assigned', url);
        assert.equal(authorized.status, 200);
        const visible = await authorized.json();
        assert.deepEqual(visible.items.map((row: { id: string }) => row.id), [local.loanId]);
        assert.equal(visible.pagination.total, 1);
      });

      const history = `/loans/${local.loanId}/credit-assessments`;
      const historyInput = (overrides: object = {}) => ({
        expectedVersion: 0, idempotencyKey: randomUUID(), reason: 'Primera evaluación sintética', reviewDate: null,
        sources: '', observations: 'Verificación sintética', entries: [], scenarios: [], selectedScenario: null, documentIds: [],
        ...(usesProfileIncome ? { profileIncomeRef: { clientId: local.clientId, version: 1 } } : {}), ...overrides
      });

      await t.test('instantánea firmada, versionado, reintento y concurrencia sin reescribir la primera versión', async () => {
        const simulated = await (await simulate('writer')).json();
        if (usesProfileIncome) {
          const recorded = await call('profile-editor', `/clients/${local.clientId}/income`, {
            expectedVersion: 0, effectiveOn: simulated.operationalDate, reason: 'Alta sintética de ingreso',
            salary: { amount: '20000.00', currency: 'DOP', frequency: 'MONTHLY' }
          });
          assert.equal(recorded.status, 201, await recorded.clone().text());
          assert.equal((await recorded.json()).version, 1);
        }
        const manualEntries = [
          { kind: 'income', currency: 'DOP', amount: 20000 },
          { kind: 'expenses', currency: 'DOP', amount: 8000 },
          { kind: 'obligations', currency: 'DOP', amount: 2000 },
          { kind: 'income', currency: 'USD', amount: 400 },
          { kind: 'expenses', currency: 'USD', amount: 300 },
          { kind: 'obligations', currency: 'USD', amount: 0 }
        ];
        const request = historyInput({
          reviewDate: simulated.operationalDate, sources: 'Datos sintéticos',
          entries: usesProfileIncome ? manualEntries.filter(item => item.currency === 'DOP' && item.kind !== 'income') : manualEntries,
          scenarios: [{ capture: simulated.assessmentCapture }], selectedScenario: 0
        });
        if (usesProfileIncome) {
          const manual = await call('writer', history, { ...request, entries: manualEntries });
          assert.equal(manual.status, 400);
          assert.equal((await manual.json()).code, 'CLIENT_INCOME_FROM_PROFILE');
        }
        assert.equal((await call('reader', history, request)).status, 403);
        assert.equal((await call('assigned-writer', history, request)).status, 400, 'un actor diferente no puede reutilizar la captura');
        const [value, signature] = simulated.assessmentCapture.split('.');
        const forged = (value.startsWith('A') ? 'B' : 'A') + value.slice(1);
        assert.equal((await call('writer', history, { ...request, scenarios: [{ capture: forged + '.' + signature }] })).status, 400);
        const response = await call('writer', history, request);
        assert.equal(response.status, 201, await response.clone().text());
        const v1 = await response.json();
        assert.equal(v1.version, 1);
        assert.equal(v1.status, 'REFERENCE_ONLY');
        assert.equal(v1.snapshot.indicators.comparison.currency, 'DOP');
        assert.deepEqual(v1.snapshot.indicators.budgets[0],
          { currency: 'DOP', income: 20000, expenses: 8000, obligations: 2000, available: 10000 });
        if (usesProfileIncome) {
          assert.equal(v1.snapshot.profileIncome.version, 1);
          assert.deepEqual(v1.snapshot.entries.filter((item: { kind: string }) => item.kind === 'income'),
            [{ kind: 'income', currency: 'DOP', amount: 20000 }]);
          assert.equal(v1.snapshot.indicators.budgets.length, 1);
        } else {
          assert.equal(v1.snapshot.indicators.budgets[1].available, 100);
        }
        assert.deepEqual(v1.snapshot.scenarios[0].dueAmounts, simulated.schedule.map((row: { dueDate: string; totalAmount: number }) => [row.dueDate, row.totalAmount]));
        assert.match(v1.sha256, /^[a-f0-9]{64}$/);
        assert.deepEqual(await (await call('writer', history, request)).json(), v1);
        assert.equal((await call('writer', history, { ...request, reason: 'Texto distinto' })).status, 409);
        await withTenant(local.fixture.tenantId, db => db.query(
          'UPDATE loan_products SET annual_interest_rate=32 WHERE tenant_id=$1 AND id=$2', [local.fixture.tenantId, local.productId]));
        const alternatives = [
          historyInput({ expectedVersion: 1, scenarios: [{ previousIndex: 0 }], selectedScenario: 0 }),
          historyInput({ expectedVersion: 1, scenarios: [{ previousIndex: 0 }], selectedScenario: 0 })
        ];
        const attempts = await Promise.all(alternatives.map(input => call('writer', history, input)));
        assert.deepEqual(attempts.map(item => item.status).sort(), [201, 409]);
        const v2 = await attempts.find(item => item.status === 201)!.json();
        assert.equal(v2.status, 'INCOMPLETE');
        assert.equal(v2.snapshot.indicators.comparison, null);
        assert.deepEqual(v2.snapshot.scenarios[0], v1.snapshot.scenarios[0]);
        assert.deepEqual(await (await call('writer', history + '/1')).json(), v1);
        const count = await withTenant(local.fixture.tenantId, db => db.query(
          "SELECT count(*)::int n FROM audit_logs WHERE entity_id=$1 AND action='LOAN_CREDIT_ASSESSMENT_RECORDED'", [local.loanId]));
        assert.equal(count.rows[0].n, 2);
      });

      await t.test('lectura de historial y anexos respetan los permisos y la RLS de la cartera y sucursal actual', async () => {
        assert.equal((await call('create', history)).status, 403);
        assert.equal((await call('restricted', history + '/1')).status, 404);
        assert.equal((await call('other-branch', history)).status, 404);
        assert.equal((await call('writer', `/loans/${foreign.loanId}/credit-assessments`)).status, 404);
        assert.equal((await call('writer', history, historyInput({ expectedVersion: 2, documentIds: [randomUUID()] }))).status, 403);
        const read = await (await call('reader', history)).json();
        assert.deepEqual(read.items.map((item: { version: number }) => item.version), [2, 1]);
        await withTenant(local.fixture.tenantId, async db => {
          assert.equal((await db.query('SELECT count(*)::int n FROM loan_credit_assessments')).rows[0].n, 0, 'sin contexto de evaluación no hay lectura SQL');
        });
        const runtimeUrl = process.env.ACCOUNTS_RUNTIME_DATABASE_URL;
        const runtime = runtimeUrl ? new pg.Pool({ connectionString: runtimeUrl, max: 1 }) : pool;
        try {
          const acl = await runtime.query(`SELECT has_table_privilege(current_user,'loan_credit_assessments','UPDATE') AS update,
            has_table_privilege(current_user,'loan_credit_assessments','DELETE') AS delete`);
          assert.deepEqual(acl.rows[0], { update: false, delete: false });
        } finally {
          if (runtime !== pool) await runtime.end();
        }
      });

      await t.test('congela referencia y hash de un anexo del mismo préstamo; oculta su metadata sin permiso', async () => {
        const fileId = randomUUID();
        const documentId = randomUUID();
        const sha256 = 'f'.repeat(64);
        await withTenant(local.fixture.tenantId, async db => {
          await db.query(`INSERT INTO stored_files
            (id,tenant_id,storage_key,original_name,mime_type,extension,byte_size,sha256,malware_scan_status,created_by)
            VALUES($1,$2,$3,'evidencia-sintetica.pdf','application/pdf','.pdf',100,$4,'CLEAN',$5)`,
          [fileId, local.fixture.tenantId, 'synthetic/' + fileId + '.pdf', sha256, local.fixture.ownerId]);
          await db.query(`INSERT INTO loan_supporting_documents
            (id,tenant_id,loan_id,file_id,document_type,title,version,integrity_sha256,uploaded_by)
            VALUES($1,$2,$3,$4,'ADDITIONAL','Soporte sintético',1,$5,$6)`,
          [documentId, local.fixture.tenantId, local.loanId, fileId, sha256, local.fixture.ownerId]);
        });
        assert.equal((await call('with-documents', history, historyInput({
          expectedVersion: 2, documentIds: [randomUUID()]
        }))).status, 400);
        const response = await call('with-documents', history, historyInput({ expectedVersion: 2, documentIds: [documentId] }));
        assert.equal(response.status, 201);
        const version = await response.json();
        assert.deepEqual(version.snapshot.documents, [{ id: documentId, title: 'Soporte sintético', version: 1, sha256 }]);
        const redacted = await (await call('reader', history + '/3')).json();
        assert.equal(redacted.snapshot.documents, undefined);
        assert.equal(redacted.sha256, version.sha256);
      });
    } finally {
      server.close();
      server.closeAllConnections();
    }
  } finally {
    try {
      await purgeAsOwner(pool, tenants.map(f => f.tenantId), tenants.flatMap(f => [f.ownerId, f.officerId, f.cashierId]));
    } finally {
      await pool.end();
    }
  }
});
