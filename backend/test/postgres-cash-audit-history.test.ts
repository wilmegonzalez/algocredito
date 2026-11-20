import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import bcrypt from 'bcryptjs';
import { assertSchemaIncludes } from './helpers/schema-version.js';
import { purgeTenant } from './helpers/purge-tenant.js';
import {
  fakeRequest, note, seedCashTenant, withBranch, type CashFixture
} from './helpers/cash-fixture.js';
import { runWithBranchContext } from '../src/core/database/branch-request-context.js';
import type { BranchContext } from '../src/shared/types.js';

/**
 * Arqueos, diferencias e historial por los SERVICIOS, contra PostgreSQL.
 *
 * Recorre un arqueo exacto, uno con sobrante y otro con faltante sobre la
 * bóveda, con un supervisor que no es el propietario. Comprueba que la
 * diferencia nunca toca el saldo, que la revisión es independiente, que el
 * cierre del día espera a que se resuelvan, y que el historial paginado, sus
 * filtros y el detalle siguen las mismas reglas de visibilidad y sucursal.
 */

const enabled = process.env.RUN_POSTGRES_TESTS === '1';

test('PostgreSQL: arqueos, diferencias e historial de caja', { skip: !enabled }, async (t) => {
  const { pool, withTenant } = await import('../src/core/database/database.js');
  const vaultRepository = await import('../src/modules/cash/cash-vault.repository.js');
  const vaultService = await import('../src/modules/cash/cash-vault.service.js');
  const vaultDayService = await import('../src/modules/cash/cash-vault-day.service.js');
  const auditsService = await import('../src/modules/cash/cash-audits.service.js');
  const differencesService = await import('../src/modules/cash/cash-differences.service.js');

  const PASSWORD = 'Prueba-Arqueo-2026!';
  const SUPERVISOR_PERMISSIONS = [
    'cash.view', 'cash.audits.request', 'cash.audits.resolve', 'cash.differences.review'
  ];
  let f: CashFixture;
  let other: CashFixture;
  let supervisorId: string;
  let northBranchId: string;

  const setup = await pool.connect();
  try {
    await assertSchemaIncludes(setup, 159);
    f = await seedCashTenant(setup, { label: 'ArqueosHist' });
    other = await seedCashTenant(setup, { label: 'ArqueosOtra' });
    supervisorId = randomUUID();
    const suffix = supervisorId.slice(0, 8);
    await setup.query(`SELECT set_config('app.tenant_id', $1, false)`, [f.tenantId]);
    await setup.query(
      `INSERT INTO users (id,name,username,email,password_hash)
       VALUES ($1,'Supervisora de arqueos',$2,$3,$4)`,
      [supervisorId, `sup-${suffix}`, `sup-${suffix}@example.test`, await bcrypt.hash(PASSWORD, 4)]
    );
    const role = randomUUID();
    await setup.query(
      `INSERT INTO roles (id,tenant_id,code,name,permissions,is_system,is_owner)
       VALUES ($1,$2,'AUDIT_SUP','Supervisión de arqueos',$3::text[],false,false)`,
      [role, f.tenantId, SUPERVISOR_PERMISSIONS]
    );
    await setup.query(
      `INSERT INTO memberships (tenant_id,user_id,role,role_id) VALUES ($1,$2,'CUSTOM',$3)`,
      [f.tenantId, supervisorId, role]
    );
    await setup.query('UPDATE users SET password_hash = $2 WHERE id = $1',
      [f.ownerId, await bcrypt.hash(PASSWORD, 4)]);
    northBranchId = (await setup.query(
      `INSERT INTO branches (tenant_id, code, name, currency, timezone, is_main, status)
       SELECT tenant_id, 'NORTE', 'Sucursal Norte Arqueos', currency, timezone, false, 'ACTIVE'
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

  const owner = (body: unknown = {}, params: Record<string, string> = {}, query: Record<string, string> = {}) =>
    ({ ...(fakeRequest(f, f.ownerId, { role: 'OWNER', body, params }) as object), query }) as never;
  const supervisor = (body: unknown = {}, params: Record<string, string> = {}, query: Record<string, string> = {}) =>
    ({ ...(fakeRequest(f, supervisorId, { permissions: SUPERVISOR_PERMISSIONS, body, params }) as object), query }) as never;
  const officer = (body: unknown = {}, params: Record<string, string> = {}, query: Record<string, string> = {}) =>
    ({ ...(fakeRequest(f, f.officerId, { permissions: ['cash.view'], body, params }) as object), query }) as never;
  const cashier = (body: unknown = {}, params: Record<string, string> = {}, query: Record<string, string> = {}) =>
    ({ ...(fakeRequest(f, f.cashierId, { permissions: ['cash.view'], body, params }) as object), query }) as never;
  const rejects = (work: Promise<unknown>, code: string) =>
    assert.rejects(work, (error: any) => error?.code === code || error?.errorCode === code
      || String(error?.message ?? '').includes(code));

  const vaultBalance = async () => withTenant(f.tenantId, async (client) => {
    const vault = await vaultRepository.ensureVault(client, {
      tenantId: f.tenantId, branchId: f.branchId, currency: f.currency, actorId: f.ownerId
    });
    return vaultRepository.vaultBalance(client, f.tenantId, vault.id);
  });

  const audits: Record<'exact' | 'overage' | 'shortage', string> = { exact: '', overage: '', shortage: '' };

  const runAudit = async (count: number, result: 'APPROVED' | 'OBSERVED' | 'ESCALATED') => {
    const created: any = await withBranch(f, () => auditsService.requestAudit(supervisor({
      auditType: 'VAULT', branchId: f.branchId, custodianUserId: f.officerId,
      password: PASSWORD, idempotencyKey: randomUUID()
    })));
    await withBranch(f, () => auditsService.declareAudit(supervisor(
      { lines: [note(f, '2000.00', count)], evidenceUrls: [] }, { auditId: created.id }
    )));
    await withBranch(f, () => auditsService.resolveAudit(supervisor(
      { result, resolutionNotes: `Conteo de ${count} billetes`, password: PASSWORD }, { auditId: created.id }
    )));
    return created.id as string;
  };

  await t.test('1. exacto, sobrante y faltante: la diferencia se registra y el saldo no cambia', async () => {
    await withBranch(f, () => vaultDayService.openVaultDay(owner({
      branchId: f.branchId, currency: f.currency, lines: [], notes: 'Apertura', idempotencyKey: randomUUID()
    })));
    await withBranch(f, () => vaultService.fundVault(owner({
      branchId: f.branchId, currency: f.currency, amount: 20000, lines: [note(f, '2000.00', 10)],
      reason: 'Fondeo', idempotencyKey: randomUUID()
    })));
    assert.equal(await vaultBalance(), '20000.00');

    audits.exact = await runAudit(10, 'APPROVED');

    // Con el arqueo en curso la bóveda no recibe ni entrega efectivo.
    const inProgress: any = await withBranch(f, () => auditsService.requestAudit(supervisor({
      auditType: 'VAULT', branchId: f.branchId, custodianUserId: f.officerId,
      password: PASSWORD, idempotencyKey: randomUUID()
    })));
    await rejects(withBranch(f, () => vaultService.fundVault(owner({
      branchId: f.branchId, currency: f.currency, amount: 2000, lines: [note(f, '2000.00', 1)],
      reason: 'Durante el arqueo', idempotencyKey: randomUUID()
    }))), 'CASH_AUDIT_IN_PROGRESS');
    // Un sobrante no se aprueba como si cuadrara: el resultado pasa a
    // observado y la diferencia viaja a su expediente.
    await withBranch(f, () => auditsService.declareAudit(supervisor(
      { lines: [note(f, '2000.00', 11)], evidenceUrls: [] }, { auditId: inProgress.id }
    )));
    const forced: any = await withBranch(f, () => auditsService.resolveAudit(supervisor(
      { result: 'APPROVED', resolutionNotes: 'Sobran dos mil pesos', password: PASSWORD }, { auditId: inProgress.id }
    )));
    assert.equal(forced.result, 'OBSERVED');
    assert.ok(forced.differenceId);
    audits.overage = inProgress.id;
    audits.shortage = await runAudit(9, 'ESCALATED');

    const exact: any = await withBranch(f, () => auditsService.getAudit(supervisor({}, { auditId: audits.exact })));
    assert.equal(exact.difference_amount, '0.00');
    assert.equal(exact.difference_id, null);
    const over: any = await withBranch(f, () => auditsService.getAudit(supervisor({}, { auditId: audits.overage })));
    assert.ok(over.difference_id, 'El sobrante abre su expediente.');
    assert.deepEqual(
      over.lines.map((line: any) => [line.faceValue, line.declaredQuantity]),
      [['2000.00', 11]], 'El detalle conserva el conteo por denominación.'
    );
    assert.ok(over.participants.some((p: any) => p.participantRole === 'CUSTODIAN' && p.userId === f.officerId));

    const rows = await withTenant(f.tenantId, (client) => client.query(
      `SELECT audit.id, difference.difference_type AS type, difference.amount::text AS amount,
              difference.status
         FROM cash_audits AS audit
         JOIN cash_reconciliation_differences AS difference ON difference.id = audit.difference_id
        WHERE audit.tenant_id = $1 ORDER BY difference.difference_type`, [f.tenantId]));
    assert.deepEqual(rows.rows.map((row) => [row.type, row.amount, row.status]), [
      ['OVERAGE', '2000.00', 'PENDING_EXPLANATION'],
      ['SHORTAGE', '2000.00', 'PENDING_EXPLANATION']
    ]);
    assert.equal(await vaultBalance(), '20000.00', 'Una diferencia de arqueo no modifica el saldo.');
    const entries = await withTenant(f.tenantId, (client) => client.query(
      `SELECT count(*)::int AS n FROM accounting_events
        WHERE tenant_id = $1 AND operation_type IN ('SHORTAGE','OVERAGE')`, [f.tenantId]));
    assert.equal(entries.rows[0].n, 0, 'Ni genera asientos: eso solo lo hace el cierre explícito del expediente.');
  });

  await t.test('2. el día no cierra con diferencias pendientes y la revisión es independiente', async () => {
    await rejects(withBranch(f, () => vaultDayService.closeVaultDay(owner({
      branchId: f.branchId, currency: f.currency,
      lines: [{ denominationId: note(f, '2000.00', 10).denominationId, declaredQuantity: 10 }],
      notes: 'Cierre', idempotencyKey: randomUUID()
    }))), 'CASH_VAULT_DAY_HAS_PENDING_WORK');

    const differenceId = (await withBranch(f, () => auditsService.getAudit(supervisor({}, { auditId: audits.shortage }))) as any).difference_id;
    // Sin explicación no se decide; la explicación es del responsable.
    await rejects(withBranch(f, () => differencesService.explainDifference(cashier(
      { classification: 'COUNTING_ERROR', explanation: 'No me corresponde', evidenceUrls: [] }, { differenceId }
    ))), 'CASH_DIFFERENCE_EXPLANATION_DENIED');
    await withBranch(f, () => differencesService.explainDifference(officer(
      { classification: 'COUNTING_ERROR', explanation: 'Billete contado dos veces en la apertura', evidenceUrls: [] },
      { differenceId }
    )));
    // El responsable no revisa su propia diferencia.
    await rejects(withBranch(f, () => differencesService.decideDifference(({
      ...(fakeRequest(f, f.officerId, {
        permissions: ['cash.view', 'cash.differences.review'],
        body: { decision: 'JUSTIFY', notes: 'Me justifico' }, params: { differenceId }
      }) as object), query: {}
    }) as never)), 'CASH_DIFFERENCE_SELF_REVIEW_DENIED');
    const decided: any = await withBranch(f, () => differencesService.decideDifference(supervisor(
      { decision: 'JUSTIFY', notes: 'Error de conteo verificado' }, { differenceId }
    )));
    assert.equal(decided.status, 'JUSTIFIED');
    const detail: any = await withBranch(f, () => differencesService.getDifference(supervisor({}, { differenceId })));
    assert.ok(detail.events.length >= 2, 'El historial conserva explicación y decisión.');
    assert.equal(await vaultBalance(), '20000.00');
  });

  await t.test('3. historial paginado, filtros y compatibilidad de la lista completa', async () => {
    const today = (await withTenant(f.tenantId, (client) => client.query(
      `SELECT operational_date::text AS d FROM cash_audits WHERE tenant_id = $1 LIMIT 1`, [f.tenantId]
    ))).rows[0].d as string;

    const legacy: any = await withBranch(f, () => auditsService.listAudits(supervisor({}, {}, {})));
    assert.ok(Array.isArray(legacy), 'Sin página la respuesta sigue siendo la lista completa.');
    assert.equal(legacy.length, 3);
    assert.equal('totalCount' in legacy[0], false);

    const first: any = await withBranch(f, () => auditsService.listAudits(supervisor({}, {}, { page: '1', pageSize: '10' })));
    assert.equal(first.total, 3);
    assert.equal(first.items.length, 3);
    const twoPerPage: any = await withBranch(f, () => auditsService.listAudits(supervisor({}, {}, { page: '2', pageSize: '10' })));
    assert.deepEqual([twoPerPage.items.length, twoPerPage.total], [0, 3], 'Más allá del final conserva el total.');

    const ranged: any = await withBranch(f, () => auditsService.listAudits(supervisor({}, {}, {
      page: '1', pageSize: '10', auditType: 'VAULT', status: 'RESOLVED', from: today, to: today
    })));
    assert.equal(ranged.total, 3);
    const yesterday: any = await withBranch(f, () => auditsService.listAudits(supervisor({}, {}, {
      page: '1', pageSize: '10', to: '2000-01-01'
    })));
    assert.equal(yesterday.total, 0);
    await assert.rejects(withBranch(f, () => auditsService.listAudits(supervisor({}, {}, {
      page: '1', from: '2026-02-02', to: '2026-02-01'
    }))));
    await assert.rejects(withBranch(f, () => auditsService.listAudits(supervisor({}, {}, { page: '1', pageSize: '7' }))));

    const shortages: any = await withBranch(f, () => differencesService.listDifferences(supervisor({}, {}, {
      page: '1', pageSize: '10', differenceType: 'SHORTAGE'
    })));
    assert.deepEqual([shortages.total, shortages.items[0].differenceType], [1, 'SHORTAGE']);
    const all: any = await withBranch(f, () => differencesService.listDifferences(supervisor({}, {}, {})));
    assert.equal(all.length, 2);
  });

  await t.test('4. el detalle sigue la visibilidad del listado y el aislamiento por sucursal y empresa', async () => {
    // El cajero no participa del arqueo ni responde por la diferencia.
    await rejects(withBranch(f, () => auditsService.getAudit(cashier({}, { auditId: audits.overage }))), 'CASH_AUDIT_NOT_FOUND');
    const mine: any = await withBranch(f, () => auditsService.listAudits(cashier({}, {}, { page: '1' })));
    assert.equal(mine.total, 0);
    // El oficial arqueado sí los ve.
    const asCustodian: any = await withBranch(f, () => auditsService.getAudit(officer({}, { auditId: audits.overage })));
    assert.equal(asCustodian.id, audits.overage);

    const differenceId = asCustodian.difference_id as string;
    await rejects(withBranch(f, () => differencesService.getDifference(cashier({}, { differenceId }))), 'CASH_DIFFERENCE_NOT_FOUND');
    const own: any = await withBranch(f, () => differencesService.getDifference(officer({}, { differenceId })));
    assert.equal(own.id, differenceId);

    // Una persona limitada a otra sucursal no ve arqueos ni diferencias de esta.
    const north: BranchContext = {
      mode: 'BRANCH', branchId: northBranchId, canViewAll: false, allowedBranchIds: [northBranchId],
      branches: [{ id: northBranchId, code: 'NORTE', name: 'Sucursal Norte Arqueos', isMain: false, isPrimary: true }]
    };
    const northRequest = (params: Record<string, string> = {}, query: Record<string, string> = {}) => ({
      auth: { tenantId: f.tenantId, userId: supervisorId, role: 'CUSTOM', permissions: SUPERVISOR_PERMISSIONS },
      branchContext: north, body: {}, params, query
    }) as never;
    const northList: any = await runWithBranchContext(north, () => auditsService.listAudits(northRequest({}, { page: '1' })));
    assert.equal(northList.total, 0);
    const northDifferences: any = await runWithBranchContext(north, () => differencesService.listDifferences(northRequest({}, { page: '1' })));
    assert.equal(northDifferences.total, 0);
    await assert.rejects(runWithBranchContext(north, () => auditsService.getAudit(northRequest({ auditId: audits.overage }))));
    await assert.rejects(runWithBranchContext(north, () => differencesService.getDifference(northRequest({ differenceId }))));

    // Otra empresa no ve nada de esta.
    const foreign = (params: Record<string, string> = {}, query: Record<string, string> = {}) =>
      ({ ...(fakeRequest(other, other.ownerId, { role: 'OWNER', params }) as object), query }) as never;
    await rejects(withBranch(other, () => auditsService.getAudit(foreign({ auditId: audits.overage }))), 'CASH_AUDIT_NOT_FOUND');
    const foreignList: any = await withBranch(other, () => auditsService.listAudits(foreign({}, { page: '1' })));
    assert.equal(foreignList.total, 0);
  });
});
