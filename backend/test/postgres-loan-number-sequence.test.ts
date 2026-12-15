import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import type { PoolClient } from 'pg';
import { purgeTenant } from './helpers/purge-tenant.js';

/*
 * Número comercial consecutivo de los préstamos nuevos: PRE-AAAA-NNNNNN por
 * empresa y año, asignado al crear el préstamo con los handlers reales. El
 * UUID sigue siendo la identidad; los números históricos aleatorios se
 * conservan y se siguen encontrando; un número predecible no abre préstamos
 * de otra empresa, sucursal o cartera.
 */

const enabled = process.env.RUN_POSTGRES_TESTS === '1';

test('PostgreSQL: número comercial consecutivo de préstamos', { skip: !enabled }, async (t) => {
  const { pool } = await import('../src/core/database/database.js');
  const { runWithBranchContext } = await import('../src/core/database/branch-request-context.js');
  const { recordTenantPolicyVersion } = await import('../src/core/policies/tenant-policy.service.js');
  const loans = await import('../src/modules/loans/loans.service.js');
  const { nextLoanNumber } = await import('../src/modules/loans/loan-number.js');
  const { globalSearch } = await import('../src/modules/search/search.service.js');
  const auditService = await import('../src/modules/audit/audit.service.js');
  const contracts = await import('../src/modules/contracts/contracts.service.js');
  const { transferLoan } = await import('../src/modules/branches/branches.service.js');
  const { postPayments } = await import('../src/modules/payments/payment-registration.service.js');

  interface Fixture {
    tenantId: string;
    ownerId: string;
    clientId: string;
    productId: string;
    mainBranch: string;
    northBranch: string;
    year: number;
  }

  const setup = await pool.connect();
  const fixtures: Fixture[] = [];
  t.after(async () => {
    for (const item of fixtures) await purgeTenant(setup, item.tenantId);
    if (fixtures.length) {
      await setup.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [fixtures.map((item) => item.ownerId)]);
    }
    setup.release();
  });

  const setTenant = (client: PoolClient, tenantId: string) =>
    client.query(`SELECT set_config('app.tenant_id', $1, false)`, [tenantId]);

  async function createTenant(label: string): Promise<Fixture> {
    const tenantId = randomUUID();
    const ownerId = randomUUID();
    const roleId = randomUUID();
    const clientId = randomUUID();
    const productId = randomUUID();
    const suffix = randomUUID().slice(0, 8);
    await setup.query(
      `INSERT INTO organizations (id, name, slug, currency, timezone)
       VALUES ($1, $2, $3, 'DOP', 'America/Santo_Domingo')`,
      [tenantId, `Numeración ${label}`, `loan-number-${suffix}`]
    );
    await setup.query(
      `INSERT INTO users (id, name, username, email, password_hash)
       VALUES ($1, $2, $3, $4, 'integration-test')`,
      [ownerId, `Owner ${label}`, `loan-number-${suffix}`, `loan-number-${suffix}@example.test`]
    );
    // Registrada antes de sembrar: si algo falla a mitad, la limpieza la encuentra.
    const fixture = { tenantId, ownerId, clientId, productId, mainBranch: '', northBranch: '', year: 0 };
    fixtures.push(fixture);
    await setTenant(setup, tenantId);
    await setup.query(
      `INSERT INTO roles (id, tenant_id, code, name, permissions, is_system, is_owner)
       VALUES ($1, $2, 'OWNER', 'Propietario', ARRAY['*']::text[], true, true)`,
      [roleId, tenantId]
    );
    await setup.query(
      `INSERT INTO memberships (tenant_id, user_id, role, role_id) VALUES ($1, $2, 'OWNER', $3)`,
      [tenantId, ownerId, roleId]
    );
    await setup.query(
      `INSERT INTO tenant_policy_versions (id, tenant_id, version, config, config_hash, change_reason, created_by)
       VALUES ($1,$2,1,'{}'::jsonb,repeat('a',64),'Prueba',$3)`,
      [randomUUID(), tenantId, ownerId]
    );
    await setup.query(
      `UPDATE organizations SET current_policy_version_id = (
         SELECT id FROM tenant_policy_versions WHERE tenant_id = $1) WHERE id = $1`,
      [tenantId]
    );
    await setup.query(
      `INSERT INTO subscriptions (tenant_id, plan_id, status, trial_ends_at)
       SELECT $1, id, 'TRIALING', CURRENT_TIMESTAMP + interval '14 days' FROM plans WHERE code = 'ESSENTIAL'`,
      [tenantId]
    );
    await setup.query(
      `INSERT INTO clients
        (id, tenant_id, first_name, last_name, phone, created_by, reviewed_by,
         reviewed_at, approval_status, status, policy_version_id, policy_snapshot)
       VALUES ($1, $2, 'Cliente', $3, '8095550101', $4, $4, CURRENT_TIMESTAMP, 'APPROVED', 'ACTIVE',
               (SELECT current_policy_version_id FROM organizations WHERE id=$2), '{}'::jsonb)`,
      [clientId, tenantId, `Numeración ${label}`, ownerId]
    );
    await recordTenantPolicyVersion(setup, tenantId, ownerId, 'Política inicial de la prueba.');
    await setup.query(
      `INSERT INTO loan_products
        (id, tenant_id, name, minimum_amount, maximum_amount, annual_interest_rate,
         calculation_method, minimum_installments, maximum_installments, allowed_frequencies,
         created_by, updated_by)
       VALUES ($1, $2, 'Producto de prueba', 100, 1000000, 12, 'FLAT_INTEREST', 1, 60,
               ARRAY['MONTHLY']::text[], $3, $3)`,
      [productId, tenantId, ownerId]
    );
    fixture.mainBranch = (await setup.query(
      'SELECT id FROM branches WHERE tenant_id = $1 AND is_main = true', [tenantId]
    )).rows[0].id;
    fixture.northBranch = (await setup.query(
      `INSERT INTO branches (tenant_id, code, name, status, is_main, timezone, created_by, currency)
       VALUES ($1,'NORTE','Norte','ACTIVE',false,'America/Santo_Domingo',$2,'DOP') RETURNING id`,
      [tenantId, ownerId]
    )).rows[0].id;
    fixture.year = (await setup.query(
      `SELECT date_part('year', timezone(timezone, CURRENT_TIMESTAMP))::int AS year
         FROM organizations WHERE id = $1`, [tenantId]
    )).rows[0].year;
    return fixture;
  }

  const ownerAuth = (fixture: Fixture) => ({
    userId: fixture.ownerId, tenantId: fixture.tenantId, membershipId: randomUUID(),
    sessionId: randomUUID(), role: 'OWNER', roleId: randomUUID(), roleCode: 'OWNER',
    roleName: 'Propietario', isTenantOwner: true, permissions: ['*'], authVersion: 1, requiresPasswordChange: false,
    email: 'owner@example.test', sessionDurationMinutes: 240, cnf: { jkt: 'integration-test' }
  });
  const branchesOf = (fixture: Fixture) => [
    { id: fixture.mainBranch, code: 'PRINCIPAL', name: 'Principal', isMain: true, isPrimary: true },
    { id: fixture.northBranch, code: 'NORTE', name: 'Norte', isMain: false, isPrimary: false }
  ];
  const allBranches = (fixture: Fixture) => ({
    mode: 'BRANCH', branchId: fixture.mainBranch, canViewAll: true,
    allowedBranchIds: [fixture.mainBranch, fixture.northBranch], branches: branchesOf(fixture)
  });
  // Quien ve todas las sucursales opera en modo ALL (sin sucursal de alta).
  const everyBranch = (fixture: Fixture) => ({
    mode: 'ALL', branchId: null, canViewAll: true,
    allowedBranchIds: [fixture.mainBranch, fixture.northBranch], branches: branchesOf(fixture)
  });
  const northOnly = (fixture: Fixture) => ({
    mode: 'BRANCH', branchId: fixture.northBranch, canViewAll: false,
    allowedBranchIds: [fixture.northBranch], branches: branchesOf(fixture).slice(1)
  });

  /** Ejecuta un handler real con identidad y sucursal dadas. */
  async function call(
    handler: (req: any, res: any, next: (error?: unknown) => void) => unknown,
    input: { auth: Record<string, unknown>; branch: Record<string, unknown>;
      body?: unknown; params?: Record<string, string>; query?: Record<string, string> }
  ): Promise<{ status: number; body: any }> {
    let status = 200;
    let body: any;
    let failure: unknown;
    const req = {
      auth: input.auth, branchContext: input.branch, body: input.body ?? {},
      params: input.params ?? {}, query: input.query ?? {}, headers: {}, get: () => undefined
    };
    const res = {
      status(code: number) { status = code; return res; },
      json(value: unknown) { body = value; return res; },
      setHeader() { return res; }, send(value: unknown) { body = value; return res; }
    };
    await runWithBranchContext(input.branch as never, () =>
      handler(req, res, (error?: unknown) => { failure = error; }) as Promise<void>);
    if (failure) {
      const error = failure as { status?: number; code?: string };
      if (error.status) return { status: error.status, body: error };
      throw failure;
    }
    return { status, body };
  }

  /** Igual que `call` para los servicios que devuelven el resultado. */
  async function serve(work: (req: any) => Promise<unknown>, auth: Record<string, unknown>,
    branch: Record<string, unknown>, extra: { query?: Record<string, string>; params?: Record<string, string>; body?: unknown } = {}) {
    const req = { auth, branchContext: branch, query: extra.query ?? {}, params: extra.params ?? {}, body: extra.body ?? {} };
    return runWithBranchContext(branch as never, () => work(req));
  }

  const firstPaymentDate = async (fixture: Fixture) => (await setup.query(
    `SELECT ((CURRENT_TIMESTAMP AT TIME ZONE timezone)::date + interval '1 month')::date::text AS date
       FROM organizations WHERE id = $1`, [fixture.tenantId]
  )).rows[0].date as string;

  async function createLoan(fixture: Fixture): Promise<{ status: number; body: any }> {
    return call(loans.postLoans as never, {
      auth: ownerAuth(fixture), branch: allBranches(fixture),
      body: {
        clientId: fixture.clientId, productId: fixture.productId, principal: 1000,
        annualInterestRate: 12, installmentCount: 2, frequency: 'MONTHLY',
        firstPaymentDate: await firstPaymentDate(fixture), purpose: 'Numeración comercial'
      }
    });
  }

  async function insertHistorical(fixture: Fixture, loanNumber: string, status = 'PENDING_APPROVAL') {
    const id = randomUUID();
    await setTenant(setup, fixture.tenantId);
    await setup.query(
      `INSERT INTO loans (id, tenant_id, client_id, loan_number, currency, principal,
         annual_interest_rate, installment_count, frequency, planned_first_payment_date,
         total_interest, total_payable, status, created_by, policy_version_id,
         policy_snapshot, origin_branch_id, servicing_branch_id)
       VALUES ($1,$2,$3,$4,'DOP',1000,12,1,'MONTHLY',CURRENT_DATE + 30,10,1010,$5::loan_status,$6,
               (SELECT current_policy_version_id FROM organizations WHERE id=$2),'{}'::jsonb,$7,$7)`,
      [id, fixture.tenantId, fixture.clientId, loanNumber, status, fixture.ownerId, fixture.mainBranch]
    );
    return id;
  }

  const numberOf = (fixture: Fixture, n: number, year = fixture.year) =>
    `PRE-${year}-${String(n).padStart(6, '0')}`;

  const a = await createTenant('A');
  const b = await createTenant('B');
  // Historia: aleatorios (uno solo con dígitos, diez cifras) y el consecutivo
  // de un año anterior. Ninguno desplaza la serie del año en curso.
  const legacyHex = `PRE-${a.year}-3192A29608`;
  const legacyDigits = `PRE-${a.year}-3192029608`;
  const legacyHexId = await insertHistorical(a, legacyHex);
  await insertHistorical(a, legacyDigits);
  await insertHistorical(a, numberOf(a, 7, a.year - 1));
  const created: Record<string, { id: string; loanNumber: string }> = {};

  await t.test('primer y segundo préstamo de la empresa en el año', async () => {
    const first = await createLoan(a);
    const second = await createLoan(a);
    assert.equal(first.status, 201, JSON.stringify(first.body));
    assert.equal(second.status, 201, JSON.stringify(second.body));
    assert.equal(first.body.loanNumber, numberOf(a, 1));
    assert.equal(second.body.loanNumber, numberOf(a, 2));
    assert.match(first.body.id, /^[0-9a-f-]{36}$/, 'el UUID sigue siendo la identidad');
    created.first = first.body;
    created.second = second.body;
    await setTenant(setup, a.tenantId);
    const kept = await setup.query(
      'SELECT loan_number FROM loans WHERE tenant_id = $1 AND loan_number = ANY($2::text[]) ORDER BY 1',
      [a.tenantId, [legacyHex, legacyDigits, numberOf(a, 7, a.year - 1)]]
    );
    assert.equal(kept.rowCount, 3, 'los históricos conservan su número');
  });

  await t.test('altas simultáneas reciben números distintos y consecutivos', async () => {
    const attempts = await Promise.all(Array.from({ length: 6 }, () => createLoan(a)));
    assert.deepEqual(attempts.map((item) => item.status), [201, 201, 201, 201, 201, 201]);
    const numbers = attempts.map((item) => item.body.loanNumber as string).sort();
    assert.deepEqual(numbers, [3, 4, 5, 6, 7, 8].map((n) => numberOf(a, n)));
    assert.equal(new Set(numbers).size, 6);
  });

  await t.test('cada empresa tiene su propia serie', async () => {
    const other = await createLoan(b);
    assert.equal(other.status, 201, JSON.stringify(other.body));
    assert.equal(other.body.loanNumber, numberOf(b, 1));
    created.other = other.body;
  });

  await t.test('el año es el de la zona horaria de la empresa', async () => {
    await setTenant(setup, a.tenantId);
    await setup.query('BEGIN');
    try {
      // 23:30 del 31 de diciembre en Santo Domingo ya es 1 de enero en UTC.
      const lastNight = await nextLoanNumber(setup, a.tenantId, new Date(`${a.year + 1}-01-01T03:30:00Z`));
      assert.equal(lastNight, numberOf(a, 9));
      const newYear = await nextLoanNumber(setup, a.tenantId, new Date(`${a.year + 1}-01-01T04:30:00Z`));
      assert.equal(newYear, numberOf(a, 1, a.year + 1));
    } finally { await setup.query('ROLLBACK'); }
  });

  await t.test('un alta revertida no consume número', async () => {
    await setTenant(setup, a.tenantId);
    await setup.query('BEGIN');
    try {
      const reserved = await nextLoanNumber(setup, a.tenantId);
      assert.equal(reserved, numberOf(a, 9));
      await setup.query(
        `INSERT INTO loans (tenant_id, client_id, loan_number, currency, principal,
           annual_interest_rate, installment_count, frequency, planned_first_payment_date,
           total_interest, total_payable, status, created_by, policy_version_id,
           policy_snapshot, origin_branch_id, servicing_branch_id)
         VALUES ($1,$2,$3,'DOP',1000,12,1,'MONTHLY',CURRENT_DATE + 30,10,1010,'PENDING_APPROVAL',$4,
                 (SELECT current_policy_version_id FROM organizations WHERE id=$1),'{}'::jsonb,$5,$5)`,
        [a.tenantId, a.clientId, reserved, a.ownerId, a.mainBranch]
      );
    } finally {
      await setup.query('ROLLBACK');
    }
    const next = await createLoan(a);
    assert.equal(next.body.loanNumber, numberOf(a, 9));
    created.ninth = next.body;
  });

  await t.test('rechazado y cancelado conservan su número y no se reutiliza', async () => {
    await setTenant(setup, a.tenantId);
    await setup.query(`UPDATE loans SET status = 'REJECTED' WHERE tenant_id = $1 AND id = $2`,
      [a.tenantId, created.ninth!.id]);
    await setup.query(`UPDATE loans SET status = 'CANCELED' WHERE tenant_id = $1 AND id = $2`,
      [a.tenantId, created.second!.id]);
    const after = await createLoan(a);
    assert.equal(after.body.loanNumber, numberOf(a, 10));
    const kept = await setup.query(
      'SELECT loan_number FROM loans WHERE tenant_id = $1 AND id = ANY($2::uuid[]) ORDER BY 1',
      [a.tenantId, [created.ninth!.id, created.second!.id]]
    );
    assert.deepEqual(kept.rows.map((row) => row.loan_number), [numberOf(a, 2), numberOf(a, 9)]);
  });

  await t.test('reintentar el alta crea otro préstamo con el número siguiente (sin idempotencia en el contrato)', async () => {
    const retried = await createLoan(a);
    assert.equal(retried.status, 201);
    assert.equal(retried.body.loanNumber, numberOf(a, 11));
  });

  await t.test('transferir de sucursal no cambia el número', async () => {
    const moved = await serve((req) => transferLoan(req), ownerAuth(a), everyBranch(a), {
      params: { loanId: created.first!.id },
      body: { newBranchId: a.northBranch, reason: 'Traslado de cartera de prueba.' }
    });
    assert.ok(moved);
    await setTenant(setup, a.tenantId);
    const row = await setup.query(
      'SELECT loan_number, servicing_branch_id FROM loans WHERE tenant_id = $1 AND id = $2',
      [a.tenantId, created.first!.id]
    );
    assert.equal(row.rows[0].servicing_branch_id, a.northBranch);
    assert.equal(row.rows[0].loan_number, numberOf(a, 1));
    const next = await createLoan(a);
    assert.equal(next.body.loanNumber, numberOf(a, 12));
  });

  await t.test('se encuentra por número nuevo e histórico, por UUID y en la búsqueda global', async () => {
    const byNumber = await call(loans.getLoans as never, {
      auth: ownerAuth(a), branch: everyBranch(a), query: { q: numberOf(a, 3) }
    });
    assert.deepEqual(byNumber.body.items.map((item: any) => item.loanNumber), [numberOf(a, 3)]);
    const byLegacy = await call(loans.getLoans as never, {
      auth: ownerAuth(a), branch: everyBranch(a), query: { q: legacyHex }
    });
    assert.deepEqual(byLegacy.body.items.map((item: any) => item.id), [legacyHexId]);
    const byId = await call(loans.getLoansById as never, {
      auth: ownerAuth(a), branch: everyBranch(a), params: { id: created.first!.id }
    });
    assert.equal(byId.status, 200);
    assert.equal(byId.body.id, created.first!.id);
    assert.equal(byId.body.loanNumber, numberOf(a, 1));
    const global = await serve((req) => globalSearch(req), ownerAuth(a), everyBranch(a),
      { query: { q: numberOf(a, 1) } });
    assert.ok(JSON.stringify(global).includes(numberOf(a, 1)));
  });

  await t.test('contrato y auditoría muestran el número comercial', async () => {
    // Plantilla activa de la empresa, creada por su handler real.
    const template = await call(contracts.postContractTemplate as never, {
      auth: ownerAuth(a), branch: everyBranch(a),
      body: { name: 'Contrato de prueba', templateBody: 'Contrato del préstamo {{loanNumber}} con {{clientName}}.',
        reason: 'Plantilla para la prueba de numeración.' }
    });
    assert.equal(template.status, 201, JSON.stringify(template.body));
    const generated = await call(contracts.postLoanContract as never, {
      auth: ownerAuth(a), branch: everyBranch(a), params: { loanId: created.first!.id }
    });
    assert.equal(generated.status, 201, JSON.stringify(generated.body));
    await setTenant(setup, a.tenantId);
    const terms = await setup.query(
      'SELECT terms_snapshot FROM loan_contracts WHERE tenant_id = $1 AND id = $2',
      [a.tenantId, generated.body.id]
    );
    assert.ok(JSON.stringify(terms.rows[0]?.terms_snapshot).includes(numberOf(a, 1)),
      'los términos del contrato llevan el número comercial');
    const logs = await call(auditService.getAuditLogs as never, {
      auth: ownerAuth(a), branch: everyBranch(a), query: { entityType: 'loan' }
    });
    assert.equal(logs.status, 200);
    assert.ok(JSON.stringify(logs.body).includes(numberOf(a, 1)), 'la bitácora resuelve el número vigente');
  });

  await t.test('recibo: el cobro de un préstamo con número comercial lo lleva en su snapshot', async () => {
    await setTenant(setup, a.tenantId);
    const loanId = randomUUID();
    await setup.query('BEGIN');
    let loanNumber = '';
    try {
      loanNumber = await nextLoanNumber(setup, a.tenantId);
      await setup.query(
        `INSERT INTO loans (id, tenant_id, client_id, loan_number, currency, principal,
           annual_interest_rate, installment_count, frequency, disbursement_date, first_payment_date,
           planned_first_payment_date, total_interest, total_payable, status, created_by,
           policy_version_id, policy_snapshot, origin_branch_id, servicing_branch_id)
         VALUES ($1,$2,$3,$4,'DOP',1000,12,1,'MONTHLY',CURRENT_DATE - 1,CURRENT_DATE + 30,CURRENT_DATE + 30,
                 10,1010,'DISBURSED',$5,(SELECT current_policy_version_id FROM organizations WHERE id=$2),
                 '{}'::jsonb,$6,$6)`,
        [loanId, a.tenantId, a.clientId, loanNumber, a.ownerId, a.mainBranch]
      );
      await setup.query(
        `INSERT INTO loan_disbursements (tenant_id, loan_id, idempotency_key, request_hash,
           operational_date, disbursed_by, status)
         VALUES ($1, $2, $3, repeat('a', 64), CURRENT_DATE - 1, $4, 'CONFIRMED')`,
        [a.tenantId, loanId, randomUUID(), a.ownerId]
      );
      await setup.query(
        `INSERT INTO installments (tenant_id, loan_id, installment_number, due_date, principal_amount,
           interest_amount, total_amount, paid_amount, balance_after, status)
         VALUES ($1, $2, 1, CURRENT_DATE + 30, 1000, 10, 1010, 0, 0, 'PENDING')`,
        [a.tenantId, loanId]
      );
      await setup.query('COMMIT');
    } catch (error) {
      await setup.query('ROLLBACK');
      throw error;
    }
    assert.equal(loanNumber, numberOf(a, 13));
    const paymentKey = randomUUID();
    const paymentBody = {
      loanId, amount: 100, paymentDate: new Date().toISOString(), method: 'TRANSFER',
      paymentType: 'INSTALLMENT', collectorIsRecorder: true, idempotencyKey: paymentKey,
      reference: 'NUM-1'
    };
    const paid = await call(postPayments as never, {
      auth: ownerAuth(a), branch: allBranches(a),
      body: paymentBody
    });
    assert.equal(paid.status, 201, JSON.stringify(paid.body));
    assert.equal(paid.body.receiptNumber, `REC-${a.year}-000001`);
    const retried = await call(postPayments as never, {
      auth: ownerAuth(a), branch: allBranches(a), body: paymentBody
    });
    assert.equal(retried.body.id, paid.body.id);
    assert.equal(retried.body.receiptNumber, paid.body.receiptNumber);
    await setTenant(setup, a.tenantId);
    const receipt = await setup.query(
      `SELECT snapshot->'loan'->>'number' AS number, receipt_number,
              snapshot->>'receiptNumber' AS snapshot_number FROM payment_receipts
        WHERE tenant_id = $1 AND payment_id = $2`,
      [a.tenantId, paid.body.id]
    );
    assert.equal(receipt.rows[0]?.number, loanNumber);
    assert.equal(receipt.rows[0]?.receipt_number, paid.body.receiptNumber);
    assert.equal(receipt.rows[0]?.snapshot_number, paid.body.receiptNumber);
    const second = await call(postPayments as never, {
      auth: ownerAuth(a), branch: allBranches(a),
      body: { ...paymentBody, idempotencyKey: randomUUID(), reference: 'NUM-2' }
    });
    assert.equal(second.status, 201, JSON.stringify(second.body));
    assert.equal(second.body.receiptNumber, `REC-${a.year}-000002`);

  });

  await t.test('un número predecible no abre préstamos de otra empresa, sucursal o cartera', async () => {
    // Otra empresa: mismo número en su propia serie, ningún acceso al ajeno.
    const crossTenant = await call(loans.getLoansById as never, {
      auth: ownerAuth(b), branch: allBranches(b), params: { id: created.first!.id }
    });
    assert.equal(crossTenant.status, 404);
    const crossSearch = await call(loans.getLoans as never, {
      auth: ownerAuth(b), branch: allBranches(b), query: { q: numberOf(a, 3) }
    });
    assert.deepEqual(crossSearch.body.items, []);
    const crossGlobal = await serve((req) => globalSearch(req), ownerAuth(b), allBranches(b),
      { query: { q: numberOf(a, 3) } });
    assert.ok(!JSON.stringify(crossGlobal).includes(created.first!.id));
    // Otra sucursal: el préstamo #3 está en la principal.
    const thirdId = (await setup.query(
      'SELECT id FROM loans WHERE tenant_id = $1 AND loan_number = $2', [a.tenantId, numberOf(a, 3)]
    )).rows[0].id;
    const crossBranch = await call(loans.getLoansById as never, {
      auth: ownerAuth(a), branch: northOnly(a), params: { id: thirdId }
    });
    assert.equal(crossBranch.status, 404);
    const branchSearch = await call(loans.getLoans as never, {
      auth: ownerAuth(a), branch: northOnly(a), query: { q: numberOf(a, 3) }
    });
    assert.deepEqual(branchSearch.body.items, []);
    // Otra cartera: un cobrador sin asignación no ve el préstamo por número ni por UUID.
    const collector = {
      ...ownerAuth(a), userId: randomUUID(), role: 'CUSTOM', roleCode: 'COLLECTOR', isTenantOwner: false,
      roleName: 'Cobrador', permissions: ['loans.view', 'portfolio.assigned']
    };
    const crossPortfolio = await call(loans.getLoansById as never, {
      auth: collector, branch: allBranches(a), params: { id: thirdId }
    });
    assert.equal(crossPortfolio.status, 404);
    const portfolioSearch = await call(loans.getLoans as never, {
      auth: collector, branch: allBranches(a), query: { q: numberOf(a, 3) }
    });
    assert.deepEqual(portfolioSearch.body.items, []);
  });

  await t.test('la serie es de la empresa: un alta no repite el número de otra sucursal', async () => {
    // El último número queda en la sucursal Norte; quien crea opera en la principal.
    const latest = await createLoan(a);
    assert.equal(latest.status, 201, JSON.stringify(latest.body));
    const moved = await serve((req) => transferLoan(req), ownerAuth(a), everyBranch(a), {
      params: { loanId: latest.body.id },
      body: { newBranchId: a.northBranch, reason: 'Traslado del último préstamo.' }
    });
    assert.ok(moved);
    const next = await createLoan(a);
    assert.equal(next.status, 201, JSON.stringify(next.body));
    const previous = Number(String(latest.body.loanNumber).slice(-6));
    assert.equal(next.body.loanNumber, numberOf(a, previous + 1));
  });
});
