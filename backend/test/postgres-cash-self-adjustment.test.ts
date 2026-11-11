import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { purgeAsOwner } from './helpers/owner-cleanup.js';
import { fakeRequest, note, seedCashTenant, withBranch, type CashFixture } from './helpers/cash-fixture.js';

/**
 * C-07 / F2: nadie ajusta formalmente la gaveta de la que responde, salvo el propietario.
 *
 * Un ajuste formal sobre la propia gaveta bajaba el esperado hasta el conteo: el faltante no generaba expediente de
 * diferencia, que el responsable no puede decidir (`CASH_DIFFERENCE_SELF_REVIEW_DENIED`). La restricción es de
 * identidad: combinar roles no la relaja. Otra persona con el permiso sigue corrigiendo; el propietario, que cierra su
 * propia jornada sin revisión, también ajusta la suya.
 */
const enabled = process.env.RUN_POSTGRES_TESTS === '1';

test('PostgreSQL: el responsable no ajusta formalmente su propia gaveta', { skip: !enabled }, async (t) => {
  const { pool, withTenant } = await import('../src/core/database/database.js');
  const cashRepository = await import('../src/modules/cash/cash.repository.js');
  const denominations = await import('../src/modules/cash/cash-denomination.repository.js');
  const cashService = await import('../src/modules/cash/cash.service.js');

  let f: CashFixture; let other: CashFixture;
  const setup = await pool.connect();
  try {
    f = await seedCashTenant(setup, { label: 'AjustePropio' });
    other = await seedCashTenant(setup, { label: 'AjustePropioB' });
  } finally { setup.release(); }
  // Con el rol real del barrido, la limpieza la hace el dueño y antes se comprueba que el rol no tenía más privilegios.
  t.after(async () => {
    try {
      await purgeAsOwner(pool, [f.tenantId, other.tenantId], [f, other].flatMap((x) => [x.ownerId, x.officerId, x.cashierId]));
    } finally { await pool.end(); }
  });

  const q = (sql: string, params: unknown[] = []) => withTenant(f.tenantId, (client) => client.query(sql, params));
  const today = async () => (await q(`SELECT (CURRENT_TIMESTAMP AT TIME ZONE 'America/Santo_Domingo')::date::text AS d`)).rows[0].d as string;
  const TELLER = ['cash.view', 'cash.sessions.operate', 'cash.movements.create', 'payments.view'];
  const ADJUST = 'cash.reconciliation.approve-exception';
  type Who = { userId: string; role: 'OWNER' | 'CUSTOM'; permissions: string[] };
  const OWNER: Who = { userId: f.ownerId, role: 'OWNER', permissions: ['*'] };
  const service = (who: Who, body: unknown, params: Record<string, string>, fixture = f) =>
    fakeRequest(fixture, who.userId, { role: who.role, permissions: who.permissions, body, params });
  const rejectsWith = (work: Promise<unknown>, status: number, code: string) =>
    assert.rejects(work, (error: any) => error?.status === status && error?.code === code, `esperaba ${status} ${code}`);

  const openDrawer = async (responsible: string, code: string) => {
    const registerId = randomUUID(); const date = await today();
    await q(`INSERT INTO cash_registers(id,tenant_id,branch_id,code,name,currency) VALUES($1,$2,$3,$4,$4,'DOP')`, [registerId, f.tenantId, f.branchId, code]);
    return withBranch(f, () => withTenant(f.tenantId, async (client) => {
      const session = await cashRepository.openSession(client, {
        tenantId: f.tenantId, branchId: f.branchId, registerId, actorId: f.ownerId, responsibleUserId: responsible, currency: f.currency,
        operationalDate: date, openingAmount: 20000, idempotencyKey: randomUUID(), sessionCode: `CAJ-${randomUUID().slice(0, 8).toUpperCase()}`
      });
      await denominations.recordDenominationMovements(client, {
        tenantId: f.tenantId, branchId: f.branchId, cashRegisterId: registerId, cashSessionId: session.id, cashierUserId: responsible, currency: f.currency,
        direction: 'IN', sourceType: 'FUND_DELIVERY', sourceId: randomUUID(), operationalDate: date, actorId: f.ownerId, lines: [note(f, '2000.00', 10)]
      });
      return session.id as string;
    }));
  };
  const cashierDrawer = await openDrawer(f.cashierId, 'PROPIA1');
  const ownerDrawer = await openDrawer(f.ownerId, 'PROPIA2');
  const adjustment = (direction: 'INFLOW' | 'OUTFLOW') => ({
    movementType: 'FORMAL_ADJUSTMENT', direction, category: 'Ajuste', amount: 2000, reason: 'Ajuste formal de prueba',
    evidenceUrls: [], denominationLines: [note(f, '2000.00', 1)], idempotencyKey: randomUUID()
  });
  const footprint = async () => (await q(
    `SELECT (SELECT count(*)::int FROM cash_movements WHERE tenant_id=$1 AND cash_session_id=$2) AS movements,
            (SELECT count(*)::int FROM cash_denomination_movements WHERE tenant_id=$1 AND cash_session_id=$2) AS notes`,
    [f.tenantId, cashierDrawer]
  )).rows[0];

  await t.test('el responsable con permiso de ajuste no ajusta su gaveta, en ningún sentido; nada queda escrito', async () => {
    const cashier: Who = { userId: f.cashierId, role: 'CUSTOM', permissions: [...TELLER, ADJUST] };
    const before = await footprint();
    for (const direction of ['OUTFLOW', 'INFLOW'] as const) {
      await rejectsWith(withBranch(f, () => cashService.addMovement(service(cashier, adjustment(direction), { sessionId: cashierDrawer }))),
        403, 'CASH_ADJUSTMENT_SELF_DENIED');
    }
    assert.deepEqual(await footprint(), before);
  });

  await t.test('combinar roles no relaja la restricción', async () => {
    const combined: Who = { userId: f.cashierId, role: 'CUSTOM',
      permissions: [...TELLER, ADJUST, 'cash.sessions.review', 'cash.reconciliation.bypass', 'cash.movements.reverse'] };
    await rejectsWith(withBranch(f, () => cashService.addMovement(service(combined, adjustment('OUTFLOW'), { sessionId: cashierDrawer }))),
      403, 'CASH_ADJUSTMENT_SELF_DENIED');
  });

  await t.test('otra persona con el permiso sigue corrigiendo la gaveta; sin el permiso, no', async () => {
    const supervisor: Who = { userId: f.officerId, role: 'CUSTOM', permissions: ['cash.view', 'cash.sessions.review', ADJUST] };
    const done = await withBranch(f, () => cashService.addMovement(service(supervisor, adjustment('OUTFLOW'), { sessionId: cashierDrawer }))) as { id: string };
    assert.ok(done.id);
    await rejectsWith(withBranch(f, () => cashService.addMovement(service({ ...supervisor, permissions: ['cash.view', 'cash.sessions.review'] },
      adjustment('OUTFLOW'), { sessionId: cashierDrawer }))), 403, 'CASH_ADJUSTMENT_DENIED');
  });

  await t.test('el propietario ajusta su propia gaveta: cierra sin revisión, como ya establece la política', async () => {
    const done = await withBranch(f, () => cashService.addMovement(service(OWNER, adjustment('OUTFLOW'), { sessionId: ownerDrawer }))) as { id: string };
    assert.ok(done.id);
  });

  await t.test('otra empresa no alcanza la gaveta', async () => {
    const outsider: Who = { userId: other.ownerId, role: 'OWNER', permissions: ['*'] };
    await assert.rejects(withBranch(other, () => cashService.addMovement(service(outsider, adjustment('OUTFLOW'), { sessionId: cashierDrawer }, other))),
      (error: any) => error?.status === 404);
  });
});
