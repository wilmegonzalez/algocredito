import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import test from 'node:test';
import bcrypt from 'bcryptjs';
import express, { type Request, type Response } from 'express';
import { ZodError } from 'zod';
import { assertSchemaIncludes } from './helpers/schema-version.js';
import { purgeTenant } from './helpers/purge-tenant.js';
import { note, seedCashTenant, type CashFixture } from './helpers/cash-fixture.js';

/**
 * Operación de desembolso de extremo a extremo, sobre el motor existente.
 *
 * Auditoría 1.3.16: no prueba un motor nuevo; invoca el servicio real de
 * desembolso y la ruta real de reverso (permiso propio + reautenticación) y
 * comprueba que préstamo, desembolso, caja, contabilidad y auditoría cuenten
 * la misma historia, que la revalidación de readiness ocurra en el backend,
 * que el alcance (sucursal, cartera) y la idempotencia no dejen efectos dobles
 * y que el reverso compense sin borrar. Los casos de caja de
 * `postgres-cash-disbursement` y de serialización de
 * `postgres-loan-disbursement` (P0) siguen siendo su evidencia; aquí se
 * recorren juntos los dominios.
 */

const enabled = process.env.RUN_POSTGRES_TESTS === '1';
const PASSWORD = 'Clave-desembolso-2026';

test('PostgreSQL: operación de desembolso de extremo a extremo', {
  skip: !enabled
}, async (t) => {
  const { pool, withTenant } = await import('../src/core/database/database.js');
  const { runWithBranchContext } = await import('../src/core/database/branch-request-context.js');
  const { errorHandler } = await import('../src/core/http/error.middleware.js');
  const { postLoanDisbursement } = await import('../src/modules/loans/loans.service.js');
  const { postDisbursementReversal } = await import(
    '../src/modules/financial-operations/financial-operations.service.js'
  );
  const { financialOperationsRouter } = await import(
    '../src/modules/financial-operations/financial-operations.routes.js'
  );
  const cashRepository = await import('../src/modules/cash/cash.repository.js');
  const denominations = await import('../src/modules/cash/cash-denomination.repository.js');

  let fixture!: CashFixture;
  let clientId!: string;
  let otherBranchId!: string;
  const approverId = randomUUID();
  const collectorId = randomUUID();
  const viewerId = randomUUID();

  const setup = await pool.connect();
  try {
    await assertSchemaIncludes(setup, 146);
    fixture = await seedCashTenant(setup, { label: 'Desembolso operativo' });
    const hash = await bcrypt.hash(PASSWORD, 10);
    const suffix = randomUUID().slice(0, 8);
    await setup.query('UPDATE users SET password_hash = $2 WHERE id = $1', [fixture.ownerId, hash]);
    // Readiness documental la cubren sus propias suites; aquí se activa a
    // propósito solo en B2 para probar la revalidación del backend.
    await setup.query(
      `UPDATE organizations
          SET require_identity_document_for_disbursement = false,
              require_signed_contract_for_disbursement = false,
              require_signed_contract_copy_for_disbursement = false
        WHERE id = $1`,
      [fixture.tenantId]
    );
    for (const [id, name] of [[approverId, 'aprobador'], [collectorId, 'cobrador'], [viewerId, 'consulta']]) {
      await setup.query(
        `INSERT INTO users (id, name, username, email, password_hash) VALUES ($1,$2,$3,$4,$5)`,
        [id, name, `${name}-${suffix}`, `${name}-${suffix}@example.test`, hash]
      );
    }
    const roles = { approver: randomUUID(), collector: randomUUID(), viewer: randomUUID() };
    await setup.query(
      `INSERT INTO roles (id, tenant_id, code, name, permissions, is_system, is_owner)
       VALUES ($1,$4,'CREDIT_MANAGER','Gerente de crédito',
               ARRAY['loans.view','loans.approve','loans.disburse']::text[],false,false),
              ($2,$4,'COLLECTOR','Cobrador',
               ARRAY['loans.view','loans.disburse','portfolio.assigned']::text[],false,false),
              ($3,$4,'LOAN_VIEWER','Consulta',
               ARRAY['loans.view','loans.disburse']::text[],false,false)`,
      [roles.approver, roles.collector, roles.viewer, fixture.tenantId]
    );
    await setup.query(
      `INSERT INTO memberships (tenant_id, user_id, role, role_id)
       VALUES ($1,$2,'CUSTOM',$3), ($1,$4,'CUSTOM',$5), ($1,$6,'CUSTOM',$7)`,
      [fixture.tenantId, approverId, roles.approver, collectorId, roles.collector,
        viewerId, roles.viewer]
    );
    otherBranchId = (await setup.query(
      `INSERT INTO branches (tenant_id, code, name, status, is_main, timezone, created_by, currency)
       VALUES ($1, 'NORTE', 'Sucursal Norte', 'ACTIVE', false, 'America/Santo_Domingo', $2, $3)
       RETURNING id`,
      [fixture.tenantId, fixture.ownerId, fixture.currency]
    )).rows[0].id;
    clientId = randomUUID();
    await setup.query(
      `INSERT INTO clients (
         id, tenant_id, first_name, last_name, phone, created_by, status,
         approval_status, reviewed_by, reviewed_at,
         policy_version_id, policy_snapshot, origin_branch_id, servicing_branch_id
       ) VALUES ($1,$2,'Rosa','Peña','809-555-0199',$3,'ACTIVE','APPROVED',$3,
                 CURRENT_TIMESTAMP,$4,'{}'::jsonb,$5,$5)`,
      [clientId, fixture.tenantId, fixture.ownerId, fixture.policyVersionId, fixture.branchId]
    );
  } finally {
    setup.release();
  }

  t.after(async () => {
    const cleanup = await pool.connect();
    try {
      await purgeTenant(cleanup, fixture.tenantId);
      await cleanup.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [[
        fixture.ownerId, fixture.officerId, fixture.cashierId,
        approverId, collectorId, viewerId
      ]]);
    } finally {
      cleanup.release();
      await pool.end();
    }
  });

  type Actor = { userId: string; role: 'OWNER' | 'CUSTOM'; roleCode: string; permissions: string[] };
  const owner: Actor = { userId: fixture.ownerId, role: 'OWNER', roleCode: 'OWNER', permissions: ['*'] };
  const approver: Actor = {
    userId: approverId, role: 'CUSTOM', roleCode: 'CREDIT_MANAGER',
    permissions: ['loans.view', 'loans.approve', 'loans.disburse']
  };
  const collector: Actor = {
    userId: collectorId, role: 'CUSTOM', roleCode: 'COLLECTOR',
    permissions: ['loans.view', 'loans.disburse', 'portfolio.assigned']
  };

  function authFor(actor: Actor) {
    return {
      userId: actor.userId, tenantId: fixture.tenantId, membershipId: randomUUID(),
      sessionId: randomUUID(), role: actor.role, roleId: randomUUID(),
      roleCode: actor.roleCode, roleName: actor.roleCode, permissions: actor.permissions,
      authVersion: 1, requiresPasswordChange: false, email: 'actor@example.test',
      sessionDurationMinutes: 240, cnf: { jkt: 'postgres-test' }
    };
  }

  async function seedLoan(input: {
    status?: string; branchId?: string; assignedTo?: string | null;
    approvedBy?: string | null; principal?: string;
  } = {}) {
    const loanId = randomUUID();
    await withTenant(fixture.tenantId, (client) => client.query(
      `INSERT INTO loans (
         id, tenant_id, client_id, loan_number, principal, annual_interest_rate,
         installment_count, frequency, total_interest, total_payable,
         created_by, currency, planned_first_payment_date, policy_version_id,
         policy_snapshot, origin_branch_id, servicing_branch_id, status,
         assigned_to, approved_by, approved_at
       ) VALUES (
         $1,$2,$3,$4,$5,24,4,'MONTHLY','0','0',$6,$7,CURRENT_DATE + 30,$8,
         '{}'::jsonb,$9,$9,$10,$11,$12,
         CASE WHEN $12::uuid IS NULL THEN NULL ELSE CURRENT_TIMESTAMP END
       )`,
      [
        loanId, fixture.tenantId, clientId, `DS-${randomUUID().slice(0, 8).toUpperCase()}`,
        input.principal ?? '10000.00', fixture.ownerId, fixture.currency,
        fixture.policyVersionId, input.branchId ?? fixture.branchId,
        input.status ?? 'READY_FOR_DISBURSEMENT', input.assignedTo ?? null,
        input.approvedBy ?? fixture.ownerId
      ]
    ));
    return loanId;
  }

  async function disburse(actor: Actor, loanId: string, key: string, body: Record<string, unknown> = {},
    branchContext = fixture.branchContext) {
    const req = {
      params: { id: loanId },
      body: { expectedLoanId: loanId, reason: 'Desembolso de prueba', ...body },
      get: (name: string) => name.toLowerCase() === 'idempotency-key' ? key : undefined,
      auth: authFor(actor),
      branchContext
    } as unknown as Request;
    let status = 200;
    let payload: any;
    let failure: unknown;
    await runWithBranchContext(branchContext, () => postLoanDisbursement(req, {
      status(value: number) { status = value; return this; },
      json(value: unknown) { payload = value; return this; }
    } as unknown as Response, (error?: unknown) => { failure = error; }));
    if (failure) throw failure;
    return { status, body: payload };
  }

  /** Lo que el desembolso dejó escrito en cada dominio, contado en la base. */
  async function footprint(loanId: string) {
    return withTenant(fixture.tenantId, async (client) => {
      const row = (await client.query(
        `SELECT loan.status::text AS "loanStatus",
                loan.disbursement_date::text AS "loanDate",
                (SELECT count(*)::int FROM loan_disbursements d
                  WHERE d.tenant_id = loan.tenant_id AND d.loan_id = loan.id) AS disbursements,
                (SELECT count(*)::int FROM loan_disbursements d
                  WHERE d.tenant_id = loan.tenant_id AND d.loan_id = loan.id
                    AND d.status = 'CONFIRMED') AS confirmed,
                (SELECT count(*)::int FROM installments i
                  WHERE i.tenant_id = loan.tenant_id AND i.loan_id = loan.id
                    AND i.is_active) AS "activeInstallments",
                (SELECT count(*)::int FROM accounting_events e
                  JOIN loan_disbursements d ON d.tenant_id = e.tenant_id AND d.id = e.source_id
                  WHERE e.tenant_id = loan.tenant_id AND d.loan_id = loan.id
                    AND e.source_type = 'loan_disbursement'
                    AND e.reversal_of_event_id IS NULL) AS "accountingEvents",
                (SELECT count(*)::int FROM accounting_events e
                  JOIN loan_disbursements d ON d.tenant_id = e.tenant_id AND d.id = e.source_id
                  WHERE e.tenant_id = loan.tenant_id AND d.loan_id = loan.id
                    AND e.reversal_of_event_id IS NOT NULL) AS "accountingReversals",
                (SELECT count(*)::int FROM cash_movements m
                  JOIN loan_disbursements d ON d.tenant_id = m.tenant_id AND d.id = m.source_id
                  WHERE m.tenant_id = loan.tenant_id AND d.loan_id = loan.id) AS "cashMovements",
                (SELECT count(*)::int FROM financial_reversals r
                  JOIN loan_disbursements d ON d.tenant_id = r.tenant_id AND d.id = r.operation_id
                  WHERE r.tenant_id = loan.tenant_id AND d.loan_id = loan.id
                    AND r.operation_type = 'DISBURSEMENT') AS "financialReversals",
                (SELECT count(*)::int FROM audit_logs a
                  WHERE a.tenant_id = loan.tenant_id AND a.entity_id = loan.id
                    AND a.action = 'LOAN_DISBURSED') AS "disbursedAudits",
                (SELECT count(*)::int FROM audit_logs a
                  WHERE a.tenant_id = loan.tenant_id AND a.entity_id = loan.id
                    AND a.action = 'LOAN_DISBURSEMENT_REVERSED') AS "reversalAudits"
           FROM loans loan WHERE loan.tenant_id = $1 AND loan.id = $2`,
        [fixture.tenantId, loanId]
      )).rows[0];
      return row;
    });
  }

  const empty = {
    disbursements: 0, confirmed: 0, activeInstallments: 0, accountingEvents: 0,
    accountingReversals: 0, cashMovements: 0, financialReversals: 0,
    disbursedAudits: 0, reversalAudits: 0
  };

  function pick(row: Record<string, unknown>, keys: string[]) {
    return Object.fromEntries(keys.map((key) => [key, row[key]]));
  }

  /** Ruta real de reverso: permiso, reautenticación y servicio sin cambios. */
  async function withReversalApi(run: (call: (actor: Actor, disbursementId: string,
    body: Record<string, unknown>) => Promise<{ status: number; body: any }>) => Promise<void>) {
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      const actor = JSON.parse(String(req.headers['x-test-actor'])) as Actor;
      Object.assign(req, { auth: authFor(actor), branchContext: fixture.branchContext });
      next();
    });
    app.use('/api', financialOperationsRouter);
    app.use(errorHandler);
    const server = app.listen(0, '127.0.0.1');
    try {
      await once(server, 'listening');
      const address = server.address();
      assert.ok(address && typeof address !== 'string');
      await run(async (actor, disbursementId, body) => {
        const response = await fetch(
          `http://127.0.0.1:${address.port}/api/disbursements/${disbursementId}/reverse`,
          {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-test-actor': JSON.stringify(actor) },
            body: JSON.stringify(body)
          }
        );
        return { status: response.status, body: await response.json() };
      });
    } finally {
      server.close();
      await once(server, 'close');
    }
  }

  async function disbursementOf(loanId: string) {
    return withTenant(fixture.tenantId, async (client) => (await client.query(
      `SELECT d.id, d.method, d.amount::text AS amount, d.currency,
              d.operational_date::text AS "operationalDate", d.status,
              d.branch_id AS "branchId", d.disbursed_by AS "disbursedBy",
              (CURRENT_TIMESTAMP AT TIME ZONE o.timezone)::date::text AS "tenantToday"
         FROM loan_disbursements d JOIN organizations o ON o.id = d.tenant_id
        WHERE d.tenant_id = $1 AND d.loan_id = $2
        ORDER BY d.disbursed_at DESC LIMIT 1`,
      [fixture.tenantId, loanId]
    )).rows[0]);
  }

  // --- A. Camino válido: un relato coherente en todos los dominios -----------
  let transferLoan!: string;
  let transferKey!: string;
  await t.test('A: READY → desembolso por transferencia coherente en préstamo, contabilidad y auditoría', async () => {
    transferLoan = await seedLoan();
    transferKey = randomUUID();
    const result = await disburse(owner, transferLoan, transferKey, { method: 'TRANSFER' });
    assert.equal(result.status, 201, JSON.stringify(result.body));
    assert.equal(result.body.status, 'DISBURSED');

    const after = await footprint(transferLoan);
    assert.deepEqual(pick(after, Object.keys(empty)), {
      ...empty, disbursements: 1, confirmed: 1, activeInstallments: 4,
      accountingEvents: 1, disbursedAudits: 1
    });
    assert.equal(after.loanStatus, 'DISBURSED');

    const disbursement = await disbursementOf(transferLoan);
    assert.equal(disbursement.method, 'TRANSFER');
    assert.equal(disbursement.amount, '10000.00', 'el importe sale del préstamo, no del cliente');
    assert.equal(disbursement.currency, fixture.currency);
    assert.equal(disbursement.operationalDate, disbursement.tenantToday,
      'la fecha es la operativa de la empresa');
    assert.equal(after.loanDate, disbursement.operationalDate);

    const ledger = await withTenant(fixture.tenantId, async (client) => (await client.query(
      `SELECT e.operation_type AS "operationType", e.status, e.amount::text AS amount,
              e.currency, e.business_date::text AS "businessDate",
              COALESCE(SUM(l.amount) FILTER (WHERE l.direction = 'DEBIT'), 0)::text AS debit,
              COALESCE(SUM(l.amount) FILTER (WHERE l.direction = 'CREDIT'), 0)::text AS credit
         FROM accounting_events e
         LEFT JOIN accounting_journal_lines l
           ON l.tenant_id = e.tenant_id AND l.entry_id = e.journal_entry_id
        WHERE e.tenant_id = $1 AND e.source_type = 'loan_disbursement' AND e.source_id = $2
        GROUP BY e.id`,
      [fixture.tenantId, disbursement.id]
    )).rows);
    assert.equal(ledger.length, 1);
    assert.equal(ledger[0].operationType, 'LOAN_DISBURSEMENT');
    assert.equal(ledger[0].status, 'POSTED');
    assert.equal(ledger[0].amount, '10000.00');
    assert.equal(ledger[0].currency, fixture.currency);
    assert.equal(ledger[0].businessDate, disbursement.operationalDate);
    assert.equal(ledger[0].debit, '10000.00');
    assert.equal(ledger[0].credit, '10000.00');
  });

  // --- C/F. Reintento e idempotencia ---------------------------------------
  await t.test('C: repetir la misma petición devuelve el mismo hecho sin segundo efecto', async () => {
    const replay = await disburse(owner, transferLoan, transferKey, { method: 'TRANSFER' });
    assert.equal(replay.status, 200, JSON.stringify(replay.body));
    assert.equal(replay.body.idempotentReplay, true);
    const after = await footprint(transferLoan);
    assert.equal(after.disbursements, 1);
    assert.equal(after.accountingEvents, 1);
    assert.equal(after.disbursedAudits, 1);
  });

  // --- DIS-01: la clave identifica una operación, no solo un préstamo -------
  async function assertNoSecondEffect(loanId: string, expected: Record<string, unknown>) {
    const after = await footprint(loanId);
    assert.deepEqual(pick(after, Object.keys(expected)), expected);
  }

  await t.test('DIS-01: misma clave con otro método → 409 IDEMPOTENCY_CONFLICT sin efectos', async () => {
    for (const body of [
      { method: 'CHECK' },
      { method: 'CASH', denominationLines: [note(fixture, '2000.00', 5)] }
    ]) {
      const changed = await disburse(owner, transferLoan, transferKey, body);
      assert.equal(changed.status, 409, JSON.stringify(changed.body));
      assert.equal(changed.body.code, 'IDEMPOTENCY_CONFLICT');
      assert.equal(JSON.stringify(changed.body).includes('TRANSFER'), false,
        'el conflicto no revela la solicitud original');
    }
    const stored = await disbursementOf(transferLoan);
    assert.equal(stored.method, 'TRANSFER');
    await assertNoSecondEffect(transferLoan, {
      disbursements: 1, accountingEvents: 1, cashMovements: 0, disbursedAudits: 1
    });
  });

  await t.test('DIS-01: la misma operación normalizada sigue siendo replay legítimo', async () => {
    const original = await disbursementOf(transferLoan);
    // Sin método (TRANSFER por defecto), motivo con espacios y otro orden de propiedades.
    const req = await disburse(owner, transferLoan, transferKey,
      { denominationLines: [], reason: '  Desembolso de prueba  ' });
    assert.equal(req.status, 200, JSON.stringify(req.body));
    assert.equal(req.body.idempotentReplay, true);
    assert.equal(req.body.id, original.id);
    await assertNoSecondEffect(transferLoan, { disbursements: 1, accountingEvents: 1, disbursedAudits: 1 });
  });

  await t.test('DIS-01: otro motivo u otra persona con la misma clave → 409', async () => {
    const otherReason = await disburse(owner, transferLoan, transferKey,
      { method: 'TRANSFER', reason: 'Otro motivo distinto' });
    assert.equal(otherReason.status, 409, JSON.stringify(otherReason.body));
    assert.equal(otherReason.body.code, 'IDEMPOTENCY_CONFLICT');
    const otherActor = await disburse(approver, transferLoan, transferKey, { method: 'TRANSFER' });
    assert.equal(otherActor.status, 409, JSON.stringify(otherActor.body));
    assert.equal(otherActor.body.code, 'IDEMPOTENCY_CONFLICT');
    await assertNoSecondEffect(transferLoan, { disbursements: 1, accountingEvents: 1, disbursedAudits: 1 });
  });

  await t.test('DIS-01: la misma clave en otro préstamo del tenant → 409 sin efectos', async () => {
    const otherLoan = await seedLoan();
    const reused = await disburse(owner, otherLoan, transferKey, { method: 'TRANSFER' });
    assert.equal(reused.status, 409, JSON.stringify(reused.body));
    assert.equal(reused.body.code, 'IDEMPOTENCY_CONFLICT');
    assert.deepEqual(pick(await footprint(otherLoan), Object.keys(empty)), empty);
  });

  await t.test('DIS-01: la misma clave en otra empresa es otra operación (alcance tenant)', async () => {
    const setupOther = await pool.connect();
    let other: CashFixture | undefined;
    try {
      other = await seedCashTenant(setupOther, { label: 'Desembolso aislado' });
      await setupOther.query(
        `UPDATE organizations
            SET require_identity_document_for_disbursement = false,
                require_signed_contract_for_disbursement = false,
                require_signed_contract_copy_for_disbursement = false
          WHERE id = $1`,
        [other.tenantId]
      );
      const otherClient = randomUUID();
      const otherLoan = randomUUID();
      await setupOther.query(
        `INSERT INTO clients (
           id, tenant_id, first_name, last_name, phone, created_by, status,
           approval_status, reviewed_by, reviewed_at,
           policy_version_id, policy_snapshot, origin_branch_id, servicing_branch_id
         ) VALUES ($1,$2,'Luis','Soto','809-555-0188',$3,'ACTIVE','APPROVED',$3,
                   CURRENT_TIMESTAMP,$4,'{}'::jsonb,$5,$5)`,
        [otherClient, other.tenantId, other.ownerId, other.policyVersionId, other.branchId]
      );
      await setupOther.query(
        `INSERT INTO loans (
           id, tenant_id, client_id, loan_number, principal, annual_interest_rate,
           installment_count, frequency, total_interest, total_payable,
           created_by, currency, planned_first_payment_date, policy_version_id,
           policy_snapshot, origin_branch_id, servicing_branch_id, status,
           approved_by, approved_at
         ) VALUES ($1,$2,$3,'DS-OTRO',10000,24,4,'MONTHLY','0','0',$4,$5,
                   CURRENT_DATE + 30,$6,'{}'::jsonb,$7,$7,'READY_FOR_DISBURSEMENT',
                   $4,CURRENT_TIMESTAMP)`,
        [otherLoan, other.tenantId, otherClient, other.ownerId, other.currency,
          other.policyVersionId, other.branchId]
      );
      const otherOwner: Actor = { userId: other.ownerId, role: 'OWNER', roleCode: 'OWNER', permissions: ['*'] };
      const req = {
        params: { id: otherLoan },
        body: { expectedLoanId: otherLoan, reason: 'Desembolso de prueba', method: 'TRANSFER' },
        get: (name: string) => name.toLowerCase() === 'idempotency-key' ? transferKey : undefined,
        auth: { ...authFor(otherOwner), tenantId: other.tenantId },
        branchContext: other.branchContext
      } as unknown as Request;
      let status = 0;
      let failure: unknown;
      await runWithBranchContext(other.branchContext, () => postLoanDisbursement(req, {
        status(value: number) { status = value; return this; },
        json() { return this; }
      } as unknown as Response, (error?: unknown) => { failure = error; }));
      if (failure) throw failure;
      assert.equal(status, 201, 'la clave de otra empresa no interfiere');
    } finally {
      if (other) {
        await purgeTenant(setupOther, other.tenantId);
        await setupOther.query('DELETE FROM users WHERE id = ANY($1::uuid[])',
          [[other.ownerId, other.officerId, other.cashierId]]);
      }
      setupOther.release();
    }
    await assertNoSecondEffect(transferLoan, { disbursements: 1, accountingEvents: 1, disbursedAudits: 1 });
  });

  await t.test('DIS-01: simultáneas con la misma clave y distinto método → 201 + 409', async () => {
    const loanId = await seedLoan();
    const key = randomUUID();
    const results = await Promise.all([
      disburse(owner, loanId, key, { method: 'TRANSFER' }),
      disburse(owner, loanId, key, { method: 'CHECK' })
    ]);
    assert.deepEqual(results.map((r) => r.status).sort(), [201, 409], JSON.stringify(results.map((r) => r.body)));
    assert.equal(results.find((r) => r.status === 409)!.body.code, 'IDEMPOTENCY_CONFLICT');
    await assertNoSecondEffect(loanId, { disbursements: 1, accountingEvents: 1, disbursedAudits: 1 });
  });

  await t.test('una clave nueva sobre un préstamo ya desembolsado no desembolsa otra vez', async () => {
    const second = await disburse(owner, transferLoan, randomUUID(), { method: 'TRANSFER' });
    assert.equal(second.status, 409);
    assert.equal(second.body.code, 'NOT_READY');
    assert.equal((await footprint(transferLoan)).disbursements, 1);
  });

  await t.test('F: dos peticiones simultáneas con la misma clave → un efecto', async () => {
    const loanId = await seedLoan();
    const key = randomUUID();
    const results = await Promise.all([
      disburse(owner, loanId, key, { method: 'TRANSFER' }),
      disburse(owner, loanId, key, { method: 'TRANSFER' })
    ]);
    assert.deepEqual(results.map((r) => r.status).sort(), [200, 201]);
    const after = await footprint(loanId);
    assert.equal(after.disbursements, 1);
    assert.equal(after.accountingEvents, 1);
    assert.equal(after.disbursedAudits, 1);
  });

  await t.test('D: dos usuarios con claves distintas a la vez → un ganador', async () => {
    const loanId = await seedLoan({ approvedBy: approverId });
    const results = await Promise.all([
      disburse(owner, loanId, randomUUID(), { method: 'TRANSFER' }),
      disburse(approver, loanId, randomUUID(), { method: 'CHECK' })
    ]);
    assert.deepEqual(results.map((r) => r.status).sort(), [201, 409]);
    const after = await footprint(loanId);
    assert.equal(after.disbursements, 1);
    assert.equal(after.accountingEvents, 1);
  });

  // --- B. Readiness y entrada ----------------------------------------------
  await t.test('B: préstamo no listo → 409 sin ningún efecto', async () => {
    const loanId = await seedLoan({ status: 'APPROVED_PENDING_DOCUMENTS' });
    const result = await disburse(owner, loanId, randomUUID(), { method: 'TRANSFER' });
    assert.equal(result.status, 409);
    assert.equal(result.body.code, 'NOT_READY');
    assert.deepEqual(pick(await footprint(loanId), Object.keys(empty)), empty);
  });

  await t.test('B2: estado READY pero readiness ya no se cumple → el backend revalida y rechaza', async () => {
    const loanId = await seedLoan();
    await withTenant(fixture.tenantId, (client) => client.query(
      `UPDATE organizations SET require_signed_contract_for_disbursement = true WHERE id = $1`,
      [fixture.tenantId]
    ));
    try {
      const result = await disburse(owner, loanId, randomUUID(), { method: 'TRANSFER' });
      assert.equal(result.status, 409);
      assert.equal(result.body.code, 'NOT_READY');
      assert.ok(result.body.missingRequirements.length > 0);
      assert.deepEqual(pick(await footprint(loanId), Object.keys(empty)), empty);
    } finally {
      await withTenant(fixture.tenantId, (client) => client.query(
        `UPDATE organizations SET require_signed_contract_for_disbursement = false WHERE id = $1`,
        [fixture.tenantId]
      ));
    }
  });

  await t.test('el importe, el cliente y el préstamo no se eligen desde el cliente HTTP', async () => {
    const loanId = await seedLoan();
    const otherLoan = await seedLoan();
    await assert.rejects(
      () => disburse(owner, loanId, randomUUID(), { method: 'TRANSFER', amount: 1 }),
      (error) => error instanceof ZodError
    );
    await assert.rejects(
      () => disburse(owner, loanId, randomUUID(), { method: 'TRANSFER', clientId: randomUUID() }),
      (error) => error instanceof ZodError
    );
    const swapped = await disburse(owner, loanId, randomUUID(),
      { method: 'TRANSFER', expectedLoanId: otherLoan });
    assert.equal(swapped.status, 400);
    assert.deepEqual(pick(await footprint(loanId), Object.keys(empty)), empty);
    assert.deepEqual(pick(await footprint(otherLoan), Object.keys(empty)), empty);
  });

  // --- Alcance ---------------------------------------------------------------
  await t.test('otra sucursal: el préstamo no existe para quien no la ve (RLS) y no hay efectos', async () => {
    const loanId = await seedLoan({ branchId: otherBranchId });
    const mainOnly = {
      ...fixture.branchContext, mode: 'BRANCH' as const, branchId: fixture.branchId,
      canViewAll: false, allowedBranchIds: [fixture.branchId]
    };
    const result = await disburse(approver, loanId, randomUUID(), { method: 'TRANSFER' }, mainOnly);
    assert.equal(result.status, 404);
    assert.deepEqual(pick(await footprint(loanId), Object.keys(empty)), empty);
  });

  await t.test('cartera asignada: un préstamo que no es de la propia cartera responde 404', async () => {
    // El préstamo no está asignado a quien opera con alcance de cartera.
    const foreign = await seedLoan({ assignedTo: null });
    const denied = await disburse(collector, foreign, randomUUID(), { method: 'TRANSFER' });
    assert.equal(denied.status, 404);
    assert.deepEqual(pick(await footprint(foreign), Object.keys(empty)), empty);
  });

  await t.test('SoD actual: quien aprobó también puede desembolsar (decisión de negocio pendiente)', async () => {
    const loanId = await seedLoan({ approvedBy: approverId });
    const result = await disburse(approver, loanId, randomUUID(), { method: 'CHECK' });
    assert.equal(result.status, 201, JSON.stringify(result.body));
    const stored = await disbursementOf(loanId);
    assert.equal(stored.disbursedBy, approverId);
    assert.equal(stored.method, 'CHECK');
  });

  // --- E. Efectivo de punta a punta, ida y vuelta ---------------------------
  let cashLoan!: string;
  let cashDisbursementId!: string;
  let sessionId!: string;
  await t.test('E: efectivo sale de la jornada con billetes reales, caja y asiento enlazados', async () => {
    sessionId = await withTenant(fixture.tenantId, async (client) => {
      const session = await cashRepository.openSession(client, {
        tenantId: fixture.tenantId, branchId: fixture.branchId,
        registerId: fixture.registerId, actorId: fixture.ownerId,
        responsibleUserId: fixture.ownerId, currency: fixture.currency,
        operationalDate: (await cashRepository.operationalDate(client, fixture.tenantId)),
        openingAmount: 20000, idempotencyKey: randomUUID(),
        sessionCode: `CAJ-${randomUUID().slice(0, 8).toUpperCase()}`
      });
      await denominations.recordDenominationMovements(client, {
        tenantId: fixture.tenantId, branchId: fixture.branchId,
        cashRegisterId: fixture.registerId, cashSessionId: session.id,
        cashierUserId: fixture.ownerId, currency: fixture.currency,
        direction: 'IN', sourceType: 'FUND_DELIVERY', sourceId: randomUUID(),
        operationalDate: await cashRepository.operationalDate(client, fixture.tenantId),
        actorId: fixture.ownerId, lines: [note(fixture, '2000.00', 10)]
      });
      return session.id as string;
    });
    cashLoan = await seedLoan();
    const result = await disburse(owner, cashLoan, randomUUID(), {
      method: 'CASH', cashSessionId: sessionId, denominationLines: [note(fixture, '2000.00', 5)]
    });
    assert.equal(result.status, 201, JSON.stringify(result.body));
    cashDisbursementId = result.body.id;
    const after = await footprint(cashLoan);
    assert.equal(after.cashMovements, 1);
    assert.equal(after.accountingEvents, 1);
    const linked = await withTenant(fixture.tenantId, async (client) => (await client.query(
      `SELECT d.cash_session_id AS "sessionId", m.direction, m.amount::text AS amount,
              m.status AS "movementStatus", e.operation_type AS "operationType",
              (SELECT COALESCE(SUM(dm.quantity), 0)::int FROM cash_denomination_movements dm
                WHERE dm.tenant_id = d.tenant_id AND dm.source_id = d.id
                  AND dm.direction = 'OUT') AS "notesOut"
         FROM loan_disbursements d
         JOIN cash_movements m ON m.tenant_id = d.tenant_id AND m.id = d.cash_movement_id
         JOIN accounting_events e ON e.tenant_id = d.tenant_id
          AND e.source_type = 'loan_disbursement' AND e.source_id = d.id
          AND e.reversal_of_event_id IS NULL
        WHERE d.tenant_id = $1 AND d.id = $2`,
      [fixture.tenantId, cashDisbursementId]
    )).rows[0]);
    assert.equal(linked.sessionId, sessionId);
    assert.equal(linked.direction, 'OUTFLOW');
    assert.equal(linked.amount, '10000.00');
    assert.equal(linked.operationType, 'LOAN_DISBURSEMENT_CASH');
    assert.equal(linked.notesOut, 5);
  });

  await t.test('efectivo: billetes que la caja no tiene no se fabrican (todo se deshace)', async () => {
    const loanId = await seedLoan();
    await assert.rejects(
      () => disburse(owner, loanId, randomUUID(), {
        method: 'CASH', cashSessionId: sessionId, denominationLines: [note(fixture, '1000.00', 10)]
      }),
      (error: any) => error?.status >= 400 && typeof error.code === 'string'
    );
    assert.deepEqual(pick(await footprint(loanId), Object.keys(empty)), empty);
  });

  await t.test('DIS-01 efectivo: mismos billetes → replay; otros billetes u otra caja → 409', async () => {
    const loanId = await seedLoan({ principal: '2000.00' });
    const key = randomUUID();
    const created = await disburse(owner, loanId, key, {
      method: 'CASH', cashSessionId: sessionId, denominationLines: [note(fixture, '2000.00', 1)]
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    // Misma operación: la caja por defecto y el mismo desglose.
    const replay = await disburse(owner, loanId, key, {
      method: 'CASH', denominationLines: [note(fixture, '2000.00', 1)]
    });
    assert.equal(replay.status, 200, JSON.stringify(replay.body));
    assert.equal(replay.body.id, created.body.id);
    for (const body of [
      { method: 'CASH', cashSessionId: sessionId, denominationLines: [note(fixture, '1000.00', 2)] },
      { method: 'CASH', cashSessionId: randomUUID(), denominationLines: [note(fixture, '2000.00', 1)] }
    ]) {
      const changed = await disburse(owner, loanId, key, body);
      assert.equal(changed.status, 409, JSON.stringify(changed.body));
      assert.equal(changed.body.code, 'IDEMPOTENCY_CONFLICT');
    }
    await assertNoSecondEffect(loanId, {
      disbursements: 1, accountingEvents: 1, cashMovements: 1, disbursedAudits: 1
    });
    const notes = await withTenant(fixture.tenantId, async (client) => (await client.query(
      `SELECT COALESCE(SUM(quantity), 0)::int AS quantity FROM cash_denomination_movements
        WHERE tenant_id = $1 AND source_id = $2`,
      [fixture.tenantId, created.body.id]
    )).rows[0].quantity);
    assert.equal(notes, 1, 'ningún billete adicional');
  });

  // --- G/H/I. Reverso por la ruta real -------------------------------------
  await t.test('H: reverso sin permiso o sin reautenticación válida → sin efectos', async () => {
    const viewer: Actor = { userId: viewerId, role: 'CUSTOM', roleCode: 'LOAN_VIEWER',
      permissions: ['loans.view', 'loans.disburse'] };
    const disbursement = await disbursementOf(transferLoan);
    await withReversalApi(async (call) => {
      const denied = await call(viewer, disbursement.id, { reason: 'Error de captura del préstamo', password: PASSWORD });
      assert.equal(denied.status, 403);
      const missing = await call(owner, disbursement.id, { reason: 'Error de captura del préstamo' });
      assert.equal(missing.status, 403);
      assert.equal(missing.body.code, 'REAUTHENTICATION_REQUIRED');
      const wrong = await call(owner, disbursement.id, { reason: 'Error de captura del préstamo', password: 'otra' });
      assert.equal(wrong.status, 401);
      assert.equal(wrong.body.code, 'REAUTHENTICATION_FAILED');
    });
    const after = await footprint(transferLoan);
    assert.equal(after.confirmed, 1);
    assert.equal(after.financialReversals, 0);
    assert.equal(after.accountingReversals, 0);
    assert.equal(after.loanStatus, 'DISBURSED');
  });

  await t.test('G: reverso autorizado y reautenticado compensa sin borrar el original', async () => {
    const disbursement = await disbursementOf(transferLoan);
    await withReversalApi(async (call) => {
      const reversed = await call(owner, disbursement.id,
        { reason: 'Error de captura del préstamo', password: PASSWORD });
      assert.equal(reversed.status, 200, JSON.stringify(reversed.body));
      assert.equal(reversed.body.status, 'REVERSED');
    });
    const after = await footprint(transferLoan);
    assert.equal(after.disbursements, 1, 'el original sigue en la historia');
    assert.equal(after.confirmed, 0);
    assert.equal(after.activeInstallments, 0);
    assert.equal(after.accountingEvents, 1);
    assert.equal(after.accountingReversals, 1);
    assert.equal(after.financialReversals, 1);
    assert.equal(after.reversalAudits, 1);
    assert.match(after.loanStatus, /^(APPROVED_PENDING_DOCUMENTS|READY_FOR_DISBURSEMENT)$/);

    const ledger = await withTenant(fixture.tenantId, async (client) => (await client.query(
      `SELECT original.status AS "originalStatus",
              reversal.amount::text AS amount, reversal.currency,
              reversal.reversal_of_event_id = original.id AS linked
         FROM accounting_events original
         JOIN accounting_events reversal
           ON reversal.tenant_id = original.tenant_id
          AND reversal.reversal_of_event_id = original.id
        WHERE original.tenant_id = $1 AND original.source_type = 'loan_disbursement'
          AND original.source_id = $2`,
      [fixture.tenantId, disbursement.id]
    )).rows);
    assert.equal(ledger.length, 1);
    assert.equal(ledger[0].originalStatus, 'REVERSED');
    assert.equal(ledger[0].amount, '10000.00');
    assert.equal(ledger[0].currency, fixture.currency);
    assert.equal(ledger[0].linked, true);

    const audits = await withTenant(fixture.tenantId, async (client) => (await client.query(
      `SELECT metadata::text AS details FROM audit_logs
        WHERE tenant_id = $1 AND entity_id = $2
          AND action IN ('LOAN_DISBURSED', 'LOAN_DISBURSEMENT_REVERSED')`,
      [fixture.tenantId, transferLoan]
    )).rows);
    assert.equal(audits.length, 2);
    for (const audit of audits) {
      assert.doesNotMatch(audit.details, new RegExp(PASSWORD));
      assert.doesNotMatch(audit.details, /"password"|"totpCode"/);
    }
  });

  await t.test('I: reverso repetido y simultáneo → una sola compensación', async () => {
    const disbursement = await disbursementOf(transferLoan);
    await withReversalApi(async (call) => {
      const again = await call(owner, disbursement.id,
        { reason: 'Segundo intento de reverso', password: PASSWORD });
      assert.equal(again.status, 409);
    });
    const loanId = await seedLoan();
    const fresh = await disburse(owner, loanId, randomUUID(), { method: 'TRANSFER' });
    assert.equal(fresh.status, 201);
    await withReversalApi(async (call) => {
      const results = await Promise.all([
        call(owner, fresh.body.id, { reason: 'Reverso simultáneo uno', password: PASSWORD }),
        call(owner, fresh.body.id, { reason: 'Reverso simultáneo dos', password: PASSWORD })
      ]);
      assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
    });
    for (const id of [transferLoan, loanId]) {
      const after = await footprint(id);
      assert.equal(after.financialReversals, 1);
      assert.equal(after.accountingReversals, 1);
    }
  });

  await t.test('DIS-01 tras el reverso: la misma clave responde el hecho original; otra operación → 409', async () => {
    const replay = await disburse(owner, transferLoan, transferKey, { method: 'TRANSFER' });
    assert.equal(replay.status, 200, JSON.stringify(replay.body));
    assert.equal(replay.body.idempotentReplay, true);
    const changed = await disburse(owner, transferLoan, transferKey, { method: 'CHECK' });
    assert.equal(changed.status, 409);
    assert.equal(changed.body.code, 'IDEMPOTENCY_CONFLICT');
    const after = await footprint(transferLoan);
    assert.equal(after.disbursements, 1, 'un reverso no habilita un segundo desembolso con la misma clave');
    assert.equal(after.confirmed, 0);
  });

  await t.test('reverso de efectivo: el dinero vuelve a la jornada de origen con sus billetes', async () => {
    const reversed = await new Promise<{ status: number; body: any }>((resolve, reject) => {
      let status = 200;
      const req = {
        params: { id: cashDisbursementId }, body: { reason: 'Cliente desistió del préstamo' },
        auth: authFor(owner), branchContext: fixture.branchContext, query: {}
      } as unknown as Request;
      Promise.resolve(postDisbursementReversal(req, {
        status(value: number) { status = value; return this; },
        json(value: unknown) { resolve({ status, body: value }); return this; }
      } as unknown as Response, reject)).catch(reject);
    });
    assert.equal(reversed.status, 200, JSON.stringify(reversed.body));
    const cash = await withTenant(fixture.tenantId, async (client) => (await client.query(
      `SELECT m.direction, m.status, m.cash_session_id AS "sessionId",
              m.source_type AS "sourceType"
         FROM cash_movements m
        WHERE m.tenant_id = $1 AND m.source_id = $2
        ORDER BY m.direction`,
      [fixture.tenantId, cashDisbursementId]
    )).rows);
    assert.deepEqual(cash.map((row) => [row.direction, row.status, row.sessionId]), [
      ['INFLOW', 'POSTED', sessionId],
      ['OUTFLOW', 'POSTED', sessionId]
    ], 'la salida original no se edita; la entrada compensa en la misma jornada');
    const notes = await withTenant(fixture.tenantId, async (client) => (await client.query(
      `SELECT direction, SUM(quantity)::int AS quantity FROM cash_denomination_movements
        WHERE tenant_id = $1 AND source_id = $2 GROUP BY direction ORDER BY direction`,
      [fixture.tenantId, cashDisbursementId]
    )).rows);
    assert.deepEqual(notes.map((row) => [row.direction, row.quantity]), [['IN', 5], ['OUT', 5]]);
  });

  // Al final: cerrar el día afecta a todo lo que siga en este tenant.
  await t.test('fecha operativa cerrada: 409 con código de dominio y sin efectos, no un 500', async () => {
    const loanId = await seedLoan();
    await withTenant(fixture.tenantId, async (client) => client.query(
      `INSERT INTO operational_day_closures (tenant_id, operational_date, closed_by)
       VALUES ($1, (CURRENT_TIMESTAMP AT TIME ZONE 'America/Santo_Domingo')::date, $2)`,
      [fixture.tenantId, fixture.ownerId]
    ));
    let failure: unknown;
    try {
      await disburse(owner, loanId, randomUUID(), { method: 'TRANSFER' });
    } catch (error) {
      failure = error;
    }
    assert.ok(failure, 'la base rechaza el desembolso en un día cerrado');
    let status = 0;
    let body: any;
    errorHandler(failure, { method: 'POST', originalUrl: '/api/loans/x/disburse' } as never, {
      locals: {},
      setHeader() { return this; },
      status(value: number) { status = value; return this; },
      json(value: unknown) { body = value; return this; }
    } as never, () => undefined);
    assert.equal(status, 409, JSON.stringify(body));
    assert.equal(body.code, 'CASH_OPERATIONAL_DAY_CLOSED');
    assert.deepEqual(pick(await footprint(loanId), Object.keys(empty)), empty);
  });
});
