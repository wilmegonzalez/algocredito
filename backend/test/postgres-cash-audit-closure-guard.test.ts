import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import bcrypt from 'bcryptjs';
import type { PoolClient } from 'pg';
import { assertSchemaIncludes } from './helpers/schema-version.js';
import { purgeTenant } from './helpers/purge-tenant.js';
import {
  fakeRequest, note, seedCashTenant, withBranch, type CashFixture
} from './helpers/cash-fixture.js';

/**
 * Ningún cierre de Caja termina con un arqueo activo en su alcance (195).
 *
 * Recorre por los SERVICIOS el cuadre y el cierre de la jornada, el cuadre y
 * el cierre de la custodia y el cierre del día de bóveda, con arqueos en
 * conteo, declarados, resueltos y cancelados. Comprueba que el bloqueo no
 * toca saldos, asientos ni diferencias; que un arqueo de otra caja, sucursal
 * o empresa no bloquea; que quien no tiene permiso recibe su rechazo y no el
 * código del arqueo; que la guarda resiste SQL directo; y que un arqueo y un
 * cierre de la misma sucursal no se cruzan.
 */

const enabled = process.env.RUN_POSTGRES_TESTS === '1';

test('PostgreSQL: cierres de Caja bloqueados por arqueos activos', { skip: !enabled }, async (t) => {
  const { pool, withTenant } = await import('../src/core/database/database.js');
  const vaultRepository = await import('../src/modules/cash/cash-vault.repository.js');
  const auditsRepository = await import('../src/modules/cash/cash-audits.repository.js');
  const vaultService = await import('../src/modules/cash/cash-vault.service.js');
  const vaultDayService = await import('../src/modules/cash/cash-vault-day.service.js');
  const cashService = await import('../src/modules/cash/cash.service.js');
  const deliveryService = await import('../src/modules/cash/cash-fund-delivery.service.js');
  const auditsService = await import('../src/modules/cash/cash-audits.service.js');
  const officers = await import('../src/modules/cash/cash-officers.repository.js');
  const cashiers = await import('../src/modules/cash/cash-cashiers.repository.js');

  const PASSWORD = 'Prueba-Cierre-2026!';
  const SUPERVISOR_PERMISSIONS = ['cash.view', 'cash.audits.request', 'cash.audits.resolve'];
  let f: CashFixture;
  let other: CashFixture;
  let supervisorId: string;
  let northBranchId: string;

  const setup = await pool.connect();
  try {
    await assertSchemaIncludes(setup, 195);
    f = await seedCashTenant(setup, { label: 'CierreArqueo', cashFunctions: true });
    other = await seedCashTenant(setup, { label: 'CierreArqueoOtra', cashFunctions: true });
    supervisorId = randomUUID();
    const suffix = supervisorId.slice(0, 8);
    await setup.query(`SELECT set_config('app.tenant_id', $1, false)`, [f.tenantId]);
    await setup.query(
      `INSERT INTO users (id,name,username,email,password_hash) VALUES ($1,'Supervisora',$2,$3,$4)`,
      [supervisorId, `csup-${suffix}`, `csup-${suffix}@example.test`, await bcrypt.hash(PASSWORD, 4)]
    );
    const role = randomUUID();
    await setup.query(
      `INSERT INTO roles (id,tenant_id,code,name,permissions,is_system,is_owner)
       VALUES ($1,$2,'AUDIT_SUP','Supervisión',$3::text[],false,false)`,
      [role, f.tenantId, SUPERVISOR_PERMISSIONS]
    );
    await setup.query(
      `INSERT INTO memberships (tenant_id,user_id,role,role_id) VALUES ($1,$2,'CUSTOM',$3)`,
      [f.tenantId, supervisorId, role]
    );
    northBranchId = (await setup.query(
      `INSERT INTO branches (tenant_id, code, name, currency, timezone, is_main, status)
       SELECT tenant_id, 'NORTE', 'Sucursal Norte Cierres', currency, timezone, false, 'ACTIVE'
         FROM branches WHERE id = $1 RETURNING id`,
      [f.branchId])).rows[0].id;
  } finally {
    setup.release();
  }

  t.after(async () => {
    const cleanup = await pool.connect();
    try {
      for (const fixture of [f, other]) await purgeTenant(cleanup, fixture.tenantId);
      await cleanup.query('DELETE FROM users WHERE id = ANY($1::uuid[])',
        [[f.ownerId, f.officerId, f.cashierId, other.ownerId, other.officerId, other.cashierId, supervisorId]]);
    } finally {
      cleanup.release();
    }
  });

  const owner = (body: unknown = {}, params: Record<string, string> = {}) =>
    fakeRequest(f, f.ownerId, { role: 'OWNER', body, params });
  const supervisor = (body: unknown = {}, params: Record<string, string> = {}) =>
    fakeRequest(f, supervisorId, { permissions: SUPERVISOR_PERMISSIONS, body, params });
  const officer = (body: unknown = {}, params: Record<string, string> = {}) =>
    fakeRequest(f, f.officerId, {
      permissions: ['cash.view', 'cash.sessions.fund', 'cash.custody.open', 'cash.vault.manage'],
      body, params
    });
  const cashier = (body: unknown = {}, params: Record<string, string> = {}) =>
    fakeRequest(f, f.cashierId, {
      permissions: ['cash.view', 'cash.sessions.operate', 'cash.movements.create'], body, params
    });
  const viewer = (body: unknown = {}, params: Record<string, string> = {}) =>
    fakeRequest(f, supervisorId, { permissions: ['cash.view'], body, params });
  const q = (sql: string, params: unknown[] = []) =>
    withBranch(f, () => withTenant(f.tenantId, (client) => client.query(sql, params)));

  /** Lo que el bloqueo no debe tocar: libros, asientos y diferencias. */
  const ledger = async () => (await q(
    `SELECT (SELECT count(*) FROM accounting_journal_lines WHERE tenant_id = $1)::int AS lines,
            (SELECT count(*) FROM cash_reconciliation_differences WHERE tenant_id = $1)::int AS differences,
            (SELECT count(*) FROM cash_movements WHERE tenant_id = $1)::int AS movements,
            (SELECT count(*) FROM cash_vault_movements WHERE tenant_id = $1)::int AS vault_movements`,
    [f.tenantId])).rows[0];

  const blocked = async (work: () => Promise<unknown>, auditCode: string) => {
    const before = await ledger();
    await assert.rejects(work(), (error: any) => {
      assert.equal(error?.code, 'CASH_AUDIT_BLOCKS_CLOSURE', String(error?.message));
      assert.equal(error.details?.auditCode, auditCode);
      assert.match(String(error.message), new RegExp(auditCode));
      assert.doesNotMatch(String(error.message), /RD\$|\d+\.\d{2}/, 'El mensaje no expone importes.');
      return true;
    });
    assert.deepEqual(await ledger(), before, 'El bloqueo no mueve libros, asientos ni diferencias.');
  };
  const rejects = (work: Promise<unknown>, code: string) =>
    assert.rejects(work, (error: any) => error?.code === code, `esperaba ${code}`);

  const requestAudit = async (auditType: 'CASHIER' | 'OFFICER' | 'VAULT', extra: Record<string, unknown> = {}) =>
    withBranch(f, () => auditsService.requestAudit(supervisor({
      auditType, branchId: f.branchId, password: PASSWORD, idempotencyKey: randomUUID(), ...extra
    }))) as Promise<{ id: string; auditCode: string }>;
  const cancel = (auditId: string) =>
    withBranch(f, () => auditsService.cancelAudit(supervisor({}, { auditId })));

  /** Conexión propia con el contexto de empresa, para SQL directo y carreras. */
  const connection = async (tenantId: string): Promise<PoolClient> => {
    const client = await pool.connect();
    await client.query(
      `SELECT set_config('app.tenant_id', $1, false),
              set_config('app.branch_scope_enabled', 'true', false),
              set_config('app.branch_all', 'true', false),
              set_config('app.branch_ids', '', false)`,
      [tenantId]
    );
    return client;
  };

  /** SQL directo con el rol de la aplicación: la base rechaza el cierre y nada cambia. */
  const directRejected = async (sql: string, params: unknown[]) => {
    const direct = await connection(f.tenantId);
    try {
      await direct.query('BEGIN');
      await assert.rejects(direct.query(sql, params), /CASH_AUDIT_BLOCKS_CLOSURE/);
      await direct.query('ROLLBACK');
    } finally {
      direct.release();
    }
  };

  let vaultId: string;
  let custodyId: string;
  let sessionId: string;

  await t.test('0. bóveda, custodia y jornada abiertas por los servicios', async () => {
    await withBranch(f, () => vaultDayService.openVaultDay(owner({
      branchId: f.branchId, currency: f.currency, lines: [], notes: 'Apertura', idempotencyKey: randomUUID()
    })));
    await withBranch(f, () => vaultService.fundVault(owner({
      branchId: f.branchId, currency: f.currency, amount: 400000,
      lines: [note(f, '2000.00', 200)], reason: 'Fondeo', idempotencyKey: randomUUID()
    })));
    vaultId = (await withTenant(f.tenantId, (client) => vaultRepository.ensureVault(client, {
      tenantId: f.tenantId, branchId: f.branchId, currency: f.currency, actorId: f.ownerId
    }))).id;
    await withTenant(f.tenantId, async (client) => {
      await officers.createAssignment(client, {
        tenantId: f.tenantId, branchId: f.branchId, vaultId, officerUserId: f.officerId,
        reason: 'Oficial de prueba', actorId: f.ownerId, effectiveFrom: '2026-01-01', effectiveUntil: null
      });
      await cashiers.createAssignment(client, {
        tenantId: f.tenantId, branchId: f.branchId, vaultId, cashRegisterId: f.registerId,
        currency: f.currency, cashierUserId: f.cashierId, reason: 'Cajero de prueba',
        actorId: f.ownerId, effectiveFrom: '2026-01-01', effectiveUntil: null
      });
    });
    custodyId = (await withBranch(f, () => vaultService.openCustody(officer({
      branchId: f.branchId, currency: f.currency, lines: [note(f, '2000.00', 100)], idempotencyKey: randomUUID()
    })))).id;
    const delivery = await withBranch(f, () => deliveryService.registerDelivery(officer({
      cashierUserId: f.cashierId, cashRegisterId: f.registerId, deliveryType: 'OPENING',
      amount: 20000, lines: [note(f, '2000.00', 10)], reason: 'Fondo', idempotencyKey: randomUUID()
    })));
    await withBranch(f, () => deliveryService.confirmDelivery(cashier({
      confirmedAmount: 20000, lines: [note(f, '2000.00', 10)]
    }, { deliveryId: delivery.id })));
    sessionId = (await q(`SELECT id FROM cash_sessions WHERE tenant_id=$1 AND cash_register_id=$2 AND status='OPEN'`,
      [f.tenantId, f.registerId])).rows[0].id;
  });

  const submitSession = () => withBranch(f, () => cashService.submit(cashier({
    declarations: [{ method: 'CASH', declaredAmount: 20000, evidenceUrls: [], denominationLines: [note(f, '2000.00', 10)] }],
    idempotencyKey: randomUUID()
  }, { sessionId })));

  await t.test('1. cuadre de caja: bloqueado en conteo y declarado; permitido tras resolver', async () => {
    const audit = await requestAudit('CASHIER', { cashRegisterId: f.registerId });
    await blocked(() => submitSession(), audit.auditCode);
    await directRejected(`UPDATE cash_sessions SET status='SUBMITTED' WHERE id=$1`, [sessionId]);
    // Quien no opera la caja recibe su propio rechazo: no se le dice qué arqueo hay.
    await assert.rejects(withBranch(f, () => cashService.submit(viewer({
      declarations: [], idempotencyKey: randomUUID()
    }, { sessionId }))), (error: any) => error?.code !== 'CASH_AUDIT_BLOCKS_CLOSURE'
      && !String(error?.message).includes(audit.auditCode));

    await withBranch(f, () => auditsService.declareAudit(supervisor(
      { lines: [note(f, '2000.00', 10)], evidenceUrls: [] }, { auditId: audit.id }
    )));
    await blocked(() => submitSession(), audit.auditCode);
    assert.equal((await q(`SELECT status FROM cash_sessions WHERE id=$1`, [sessionId])).rows[0].status, 'OPEN');

    await withBranch(f, () => auditsService.resolveAudit(supervisor(
      { result: 'APPROVED', resolutionNotes: 'Cuadra', password: PASSWORD }, { auditId: audit.id }
    )));
    await submitSession();
    assert.equal((await q(`SELECT status FROM cash_sessions WHERE id=$1`, [sessionId])).rows[0].status, 'SUBMITTED');
  });

  await t.test('2. cierre de jornada: bloqueado con arqueo de la caja; permitido tras cancelarlo', async () => {
    await withBranch(f, () => cashService.decide(owner({ decision: 'APPROVE', reason: 'Cuadre aprobado' }, { sessionId })));
    const audit = await requestAudit('CASHIER', { cashRegisterId: f.registerId });
    await blocked(() => withBranch(f, () => cashService.close(owner({ reason: 'Cierre' }, { sessionId }))), audit.auditCode);
    await cancel(audit.id);
    const devolution = await withBranch(f, () => deliveryService.registerReturn(cashier({
      cashSessionId: sessionId, amount: 20000, lines: [note(f, '2000.00', 10)], reason: 'Devolución', idempotencyKey: randomUUID()
    })));
    await withBranch(f, () => deliveryService.confirmDelivery(officer({
      confirmedAmount: 20000, lines: [note(f, '2000.00', 10)]
    }, { deliveryId: devolution.id })));
    await withBranch(f, () => cashService.close(owner({ reason: 'Cierre' }, { sessionId })));
    assert.equal((await q(`SELECT status FROM cash_sessions WHERE id=$1`, [sessionId])).rows[0].status, 'CLOSED');
  });

  // Arqueos que NO están en el alcance de los cierres de esta sucursal.
  await t.test('3. arqueos de otra sucursal y de otra empresa no bloquean', async () => {
    const north = await connection(f.tenantId);
    try {
      const northVault = await vaultRepository.ensureVault(north, {
        tenantId: f.tenantId, branchId: northBranchId, currency: f.currency, actorId: f.ownerId
      });
      await auditsRepository.createAudit(north, {
        tenantId: f.tenantId, auditCode: `ARQ-NORTE-${randomUUID().slice(0, 6).toUpperCase()}`, auditType: 'VAULT',
        branchId: northBranchId, vaultId: northVault.id, cashRegisterId: null, cashSessionId: null,
        custodianUserId: null, currency: f.currency, operationalDate: '2026-08-01',
        actorId: supervisorId, idempotencyKey: randomUUID()
      });
    } finally {
      north.release();
    }
    const foreign = await connection(other.tenantId);
    try {
      await auditsRepository.createAudit(foreign, {
        tenantId: other.tenantId, auditCode: `ARQ-OTRA-${randomUUID().slice(0, 6).toUpperCase()}`, auditType: 'CASHIER',
        branchId: other.branchId, vaultId: null, cashRegisterId: other.registerId, cashSessionId: null,
        custodianUserId: other.cashierId, currency: other.currency, operationalDate: '2026-08-01',
        actorId: other.ownerId, idempotencyKey: randomUUID()
      });
    } finally {
      foreign.release();
    }
    // Un arqueo del cajero no alcanza la custodia del oficial.
    const cashierAudit = await requestAudit('CASHIER', { cashRegisterId: f.registerId });
    const closure = await withBranch(f, () => vaultService.submitCustodyClosure(officer({
      declaredTotal: 200000, denominationLines: [note(f, '2000.00', 100)]
    }, { custodyId })));
    assert.ok(closure.id, 'La custodia se cuadra: el arqueo es de otra caja y de otro custodio.');
    await cancel(cashierAudit.id);
  });

  await t.test('4. cierre de custodia: bloqueado por arqueo de bóveda y del oficial', async () => {
    await withBranch(f, () => vaultService.decideCustody(owner({ decision: 'APPROVE', reason: 'Aprobada' }, { custodyId })));
    const vaultAudit = await requestAudit('VAULT', { custodianUserId: f.officerId });
    await blocked(() => withBranch(f, () => vaultService.closeCustody(owner({ reason: 'Cierre' }, { custodyId }))), vaultAudit.auditCode);
    await directRejected(`UPDATE cash_officer_custodies SET status='CLOSED' WHERE id=$1`, [custodyId]);
    await cancel(vaultAudit.id);
    const officerAudit = await requestAudit('OFFICER', { custodianUserId: f.officerId });
    await blocked(() => withBranch(f, () => vaultService.closeCustody(owner({ reason: 'Cierre' }, { custodyId }))), officerAudit.auditCode);
    await cancel(officerAudit.id);
    await withBranch(f, () => vaultService.closeCustody(owner({ reason: 'Cierre de custodia' }, { custodyId })));
    assert.equal((await q(`SELECT status FROM cash_officer_custodies WHERE id=$1`, [custodyId])).rows[0].status, 'CLOSED');
  });

  const closeDay = (request = owner) => withBranch(f, () => vaultDayService.closeVaultDay(request({
    branchId: f.branchId, currency: f.currency,
    lines: [{ denominationId: f.denominations.get('2000.00'), declaredQuantity: 200 }],
    notes: 'Cierre', idempotencyKey: randomUUID()
  })));

  await t.test('5. guarda en PostgreSQL: el SQL directo tampoco cierra con arqueo activo', async () => {
    const audit = await requestAudit('VAULT', { custodianUserId: f.officerId });
    await directRejected(
      `UPDATE cash_vault_days SET status='CLOSED' WHERE tenant_id=$1 AND vault_id=$2 AND status='OPEN'`,
      [f.tenantId, vaultId]
    );
    // Sin permiso de bóveda, el rechazo es el de permiso, sin código de arqueo.
    await rejects(closeDay(viewer), 'CASH_VAULT_DAY_DENIED');
    await blocked(() => closeDay(), audit.auditCode);
    await cancel(audit.id);
  });

  await t.test('6. carrera: un arqueo y un cierre de la misma sucursal no se cruzan', async () => {
    const first = await connection(f.tenantId);
    const second = await connection(f.tenantId);
    try {
      // a) El arqueo nace primero: el cierre espera y, al confirmarse, lo ve.
      await first.query('BEGIN');
      const audit = await auditsRepository.createAudit(first, {
        tenantId: f.tenantId, auditCode: `ARQ-RACE-${randomUUID().slice(0, 6).toUpperCase()}`, auditType: 'VAULT',
        branchId: f.branchId, vaultId, cashRegisterId: null, cashSessionId: null, custodianUserId: null,
        currency: f.currency, operationalDate: '2026-08-01', actorId: supervisorId, idempotencyKey: randomUUID()
      });
      await second.query('BEGIN');
      const secondPid = (await second.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
      const closing = second.query(
        `UPDATE cash_vault_days SET status='CLOSED' WHERE tenant_id=$1 AND vault_id=$2 AND status='OPEN'`,
        [f.tenantId, vaultId]
      ).then(() => 'closed', (error) => String(error?.message));
      await waitBlocked(first, secondPid);
      await first.query('COMMIT');
      assert.match(await closing, /CASH_AUDIT_BLOCKS_CLOSURE/);
      await second.query('ROLLBACK');

      // b) El cierre empieza primero: el arqueo nuevo espera a que termine.
      await second.query('BEGIN');
      await auditsRepository.cancelAudit(second, { tenantId: f.tenantId, auditId: audit.id, actorId: supervisorId });
      await second.query('COMMIT');
      await second.query('BEGIN');
      await second.query(`SELECT * FROM cash_audit_closure_blocker_195($1,'VAULT_DAY',$2,$3,NULL,NULL,$4,NULL)`,
        [f.tenantId, f.branchId, f.currency, vaultId]);
      await first.query('BEGIN');
      const firstPid = (await first.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
      const creating = auditsRepository.createAudit(first, {
        tenantId: f.tenantId, auditCode: `ARQ-RACE2-${randomUUID().slice(0, 6).toUpperCase()}`, auditType: 'VAULT',
        branchId: f.branchId, vaultId, cashRegisterId: null, cashSessionId: null, custodianUserId: null,
        currency: f.currency, operationalDate: '2026-08-01', actorId: supervisorId, idempotencyKey: randomUUID()
      });
      await waitBlocked(second, firstPid);
      await second.query('ROLLBACK');
      await creating;
      await first.query('ROLLBACK');
    } finally {
      first.release();
      second.release();
    }
  });

  await t.test('7. cierre del día de bóveda: sin arqueos activos en su alcance, cierra', async () => {
    const day = await closeDay();
    assert.equal(day.balanced, true);
    assert.equal((await q(`SELECT status FROM cash_vault_days WHERE tenant_id=$1 AND vault_id=$2 ORDER BY business_date DESC LIMIT 1`,
      [f.tenantId, vaultId])).rows[0].status, 'CLOSED');
  });

  async function waitBlocked(observer: PoolClient, pid: number) {
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const result = await observer.query(
        `SELECT cardinality(pg_blocking_pids($1)) > 0 AS waiting`, [pid]
      );
      if (result.rows[0].waiting) return;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error('La segunda transacción nunca esperó el candado de la sucursal.');
  }
});
