import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import type { Request, RequestHandler, Response } from 'express';
import { seedCashTenant, withBranch, type CashFixture } from './helpers/cash-fixture.js';
import { purgeTenant } from './helpers/purge-tenant.js';
import { insertAssignment } from '../src/modules/business-officers/business-officers.repository.js';

/*
 * RBAC y autorización — PostgreSQL real con los handlers reales.
 *
 * - Hallazgos de conciliación: alcance de sucursal (listado, filtro, resumen,
 *   revisión por ID y exportación) y cartera asignada (`portfolio.assigned`,
 *   misma regla que aprobaciones, auditoría y exportaciones).
 * - Escalamiento: roles con permisos inexistentes, sensibles del propietario o
 *   que el actor no tiene; editarse a sí mismo; asignar el rol propietario;
 *   administrar a alguien con más permisos. Cambiar un rol revoca sesiones y
 *   los permisos efectivos se recalculan desde la base.
 */

const enabled = process.env.RUN_POSTGRES_TESTS === '1';

type Outcome = { status: number; body: any };

function call(handler: RequestHandler, req: Request): Promise<Outcome> {
  return new Promise((resolve, reject) => {
    let status = 200;
    const res = {
      status(value: number) { status = value; return res; },
      json(body: unknown) { resolve({ status, body }); return res; },
      send(body: unknown) { resolve({ status, body }); return res; },
      setHeader() { return res; }
    } as unknown as Response;
    void Promise.resolve(handler(req, res, (error?: any) => (error
      ? (typeof error?.status === 'number' ? resolve({ status: error.status, body: error }) : reject(error))
      : resolve({ status, body: undefined }))));
  });
}

test('PostgreSQL: RBAC, alcance de recursos y escalamiento', { skip: !enabled }, async (t) => {
  const { pool, withTenant } = await import('../src/core/database/database.js');
  const reconciliation = await import('../src/modules/reconciliation/reconciliation.controller.js');
  const exportsController = await import('../src/modules/exports/exports.controller.js');
  const roles = await import('../src/modules/roles/roles.controller.js');
  const users = await import('../src/modules/users/users.controller.js');

  let f!: CashFixture;
  let other!: CashFixture;
  let north = '';
  const marker = `RB${randomUUID().slice(0, 6)}`;
  const ids: Record<string, string> = {};
  const membership: Record<string, string> = {};
  const setup = await pool.connect();
  try {
    f = await seedCashTenant(setup, { label: 'RBAC' });
    other = await seedCashTenant(setup, { label: 'RBAC otra' });
    await setup.query(`SELECT set_config('app.tenant_id', $1, false)`, [f.tenantId]);
    north = (await setup.query(
      `INSERT INTO branches (tenant_id, code, name, currency, timezone, is_main, status)
       SELECT tenant_id, 'NORTE', 'Norte', currency, timezone, false, 'ACTIVE' FROM branches WHERE id = $1 RETURNING id`,
      [f.branchId])).rows[0].id;
    for (const row of (await setup.query(
      'SELECT id, user_id FROM memberships WHERE tenant_id = $1', [f.tenantId])).rows) {
      membership[row.user_id] = row.id;
    }

    for (const officerUserId of [f.officerId, f.cashierId]) {
      await insertAssignment(setup, { tenantId: f.tenantId, officerUserId, reason: 'Fixture de cartera',
        effectiveFrom: null, effectiveUntil: null, assignedBy: f.ownerId });
    }
    async function loan(key: string, assignedTo: string | null, branch: string) {
      const clientId = randomUUID();
      ids[`client${key}`] = clientId;
      await setup.query(
        `INSERT INTO clients (id, tenant_id, client_code, first_name, last_name, phone, status, approval_status,
           created_by, reviewed_by, reviewed_at, assigned_to, policy_version_id, policy_snapshot,
           origin_branch_id, servicing_branch_id)
         VALUES ($1,$2,$3,$4,'Prueba','8095550100','ACTIVE','APPROVED',$5,$5,CURRENT_TIMESTAMP,$6,$7,'{}'::jsonb,$8,$8)`,
        [clientId, f.tenantId, `CLI-${clientId.slice(0, 8)}`, `${marker}${key}`, f.ownerId, assignedTo,
          f.policyVersionId, branch]);
      const loanId = randomUUID();
      ids[`loan${key}`] = loanId;
      await setup.query(
        `INSERT INTO loans (id, tenant_id, client_id, loan_number, currency, principal, annual_interest_rate,
           installment_count, frequency, planned_first_payment_date, total_interest, total_payable, status,
           created_by, assigned_to, policy_version_id, policy_snapshot, origin_branch_id, servicing_branch_id)
         VALUES ($1,$2,$3,$4,'DOP',100,0,1,'MONTHLY',CURRENT_DATE+30,0,100,'ACTIVE',$5,$6,$7,'{}'::jsonb,$8,$8)`,
        [loanId, f.tenantId, clientId, `${marker}-${key}`, f.ownerId, assignedTo, f.policyVersionId, branch]);
    }
    await loan('MINE', f.officerId, f.branchId);
    await loan('THEIRS', f.cashierId, f.branchId);
    await loan('NORTH', null, north);

    async function finding(key: string, branch: string | null, loanKey: string | null) {
      const id = (await setup.query(
        `INSERT INTO financial_reconciliation_findings (tenant_id, branch_id, client_id, loan_id, finding_type,
           severity, expected_amount, found_amount, difference_amount, detail, operational_date, fingerprint)
         VALUES ($1,$2,$3,$4,'BALANCE_MISMATCH','WARNING',100,90,-10,$5::jsonb,CURRENT_DATE,$6) RETURNING id`,
        [f.tenantId, branch, loanKey ? ids[`client${loanKey}`] : null, loanKey ? ids[`loan${loanKey}`] : null,
          JSON.stringify({ marker, key }), `${marker}-${key}`])).rows[0].id as string;
      ids[`finding${key}`] = id;
    }
    await finding('MINE', f.branchId, 'MINE');
    await finding('THEIRS', f.branchId, 'THEIRS');
    await finding('NORTH', north, 'NORTH');
    await finding('UNLINKED', f.branchId, null);
  } finally {
    setup.release();
  }

  t.after(async () => {
    const cleanup = await pool.connect();
    try {
      for (const fixture of [f, other]) {
        await purgeTenant(cleanup, fixture.tenantId);
        await cleanup.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [[fixture.ownerId, fixture.officerId, fixture.cashierId]]);
      }
    } finally {
      cleanup.release();
      await pool.end();
    }
  });

  const companyContext = { ...f.branchContext, allowedBranchIds: [f.branchId, north] };
  const mainOnly = { ...f.branchContext, mode: 'ALL' as const, branchId: null, canViewAll: false,
    allowedBranchIds: [f.branchId] };
  const as = (userId: string, permissions: string[], options: {
    params?: Record<string, string>; query?: Record<string, unknown>; body?: unknown;
    context?: typeof companyContext; role?: string; roleCode?: string;
  } = {}) => ({
    auth: {
      tenantId: f.tenantId, userId, membershipId: membership[userId],
      role: options.role ?? 'CUSTOM', roleCode: options.roleCode ?? 'CUSTOM', permissions
    },
    branchContext: options.context ?? companyContext,
    params: options.params ?? {}, query: options.query ?? {}, body: options.body ?? {},
    get: () => undefined
  }) as unknown as Request;
  const run = <T>(work: () => Promise<T>, context = companyContext) => withBranch({ ...f, branchContext: context }, work);
  const listed = (outcome: Outcome) => (outcome.body.items as Array<{ id: string }>).map((item) => item.id);
  const csvLines = (body: unknown) => String(body).split('\n');

  await t.test('1. hallazgos: quien ve una sucursal no lista ni cuenta los de otra', async () => {
    const outcome = await run(() => call(reconciliation.getFindings,
      as(f.officerId, ['reconciliation.view'], { query: { limit: '100' }, context: mainOnly })), mainOnly);
    assert.equal(outcome.status, 200);
    assert.ok(listed(outcome).includes(ids.findingMINE));
    assert.equal(listed(outcome).includes(ids.findingNORTH), false, 'hallazgo de otra sucursal');
    assert.equal(outcome.body.summary.total, outcome.body.pagination.total, 'el resumen no cuenta otras sucursales');
  });

  await t.test('2. hallazgos: pedir otra sucursal por filtro es 403', async () => {
    const outcome = await run(() => call(reconciliation.getFindings,
      as(f.officerId, ['reconciliation.view'], { query: { branchId: north }, context: mainOnly })), mainOnly);
    assert.equal(outcome.status, 403);
  });

  await t.test('3. revisar por ID un hallazgo de otra sucursal no cambia nada', async () => {
    const outcome = await run(() => call(reconciliation.postFindingReview,
      as(f.officerId, ['reconciliation.view', 'reconciliation.review'], {
        params: { findingId: ids.findingNORTH }, context: mainOnly,
        body: { reviewStatus: 'FALSE_POSITIVE', notes: 'Intento fuera de alcance' }
      })), mainOnly);
    assert.ok([403, 404].includes(outcome.status), `status ${outcome.status}`);
    const state = (await withTenant(f.tenantId, (c) => c.query(
      'SELECT review_status FROM financial_reconciliation_findings WHERE id=$1', [ids.findingNORTH]))).rows[0];
    assert.equal(state.review_status, 'PENDING_REVIEW');
  });

  await t.test('4. cartera asignada: hallazgos de otra cartera fuera de lista, exportación y revisión', async () => {
    const permissions = ['reconciliation.view', 'reconciliation.review', 'portfolio.assigned'];
    const outcome = await run(() => call(reconciliation.getFindings,
      as(f.officerId, permissions, { query: { limit: '100' } })));
    const visible = listed(outcome);
    assert.ok(visible.includes(ids.findingMINE), 'su cartera');
    assert.ok(visible.includes(ids.findingUNLINKED), 'hallazgo sin préstamo ni cliente');
    assert.equal(visible.includes(ids.findingTHEIRS), false, 'cartera de otro gestor');
    const exported = await run(() => call(exportsController.getExport,
      as(f.officerId, permissions, { params: { code: 'RECONCILIATION_FINDINGS' } })));
    const lines = csvLines(exported.body);
    assert.ok(lines.some((line) => line.includes(`${marker}-MINE`)));
    assert.equal(lines.some((line) => line.includes(`${marker}-THEIRS`)), false, 'exportación de otra cartera');
    const review = await run(() => call(reconciliation.postFindingReview, as(f.officerId, permissions, {
      params: { findingId: ids.findingTHEIRS },
      body: { reviewStatus: 'UNDER_REVIEW', notes: 'Intento de otra cartera' }
    })));
    assert.ok([403, 404].includes(review.status), `status ${review.status}`);
  });

  await t.test('5. control: alcance de empresa ve y revisa todo', async () => {
    const outcome = await run(() => call(reconciliation.getFindings,
      as(f.ownerId, ['*'], { role: 'OWNER', roleCode: 'OWNER', query: { limit: '100' } })));
    for (const key of ['MINE', 'THEIRS', 'NORTH', 'UNLINKED']) assert.ok(listed(outcome).includes(ids[`finding${key}`]), key);
    const review = await run(() => call(reconciliation.postFindingReview, as(f.ownerId, ['*'], {
      role: 'OWNER', roleCode: 'OWNER', params: { findingId: ids.findingNORTH },
      body: { reviewStatus: 'UNDER_REVIEW', notes: 'Revisión de empresa' }
    })));
    assert.equal(review.status, 200);
  });

  await t.test('6. roles: inexistentes, sensibles del propietario y no poseídos se rechazan', async () => {
    const admin = ['roles.view', 'roles.manage', 'team.view', 'team.manage', 'clients.view', 'loans.view'];
    await assert.rejects(run(() => call(roles.postRoles, as(f.officerId, admin, {
      body: { name: 'Fantasma', permissions: ['loans.view', 'superpoderes.todo'] } }))));
    await assert.rejects(run(() => call(roles.postRoles, as(f.officerId, admin, {
      body: { name: 'Comodín', permissions: ['*'] } }))));
    const ownerOnly = await run(() => call(roles.postRoles, as(f.officerId, [...admin, 'clients.archive'], {
      body: { name: 'Archivo', permissions: ['clients.view', 'clients.archive'] } })));
    assert.equal(ownerOnly.status, 403);
    const notHeld = await run(() => call(roles.postRoles, as(f.officerId, admin, {
      body: { name: 'Más de lo mío', permissions: ['payments.view', 'payments.create', 'loans.view'] } })));
    assert.equal(notHeld.status, 403);
    const count = (await withTenant(f.tenantId, (c) => c.query(
      `SELECT count(*)::int AS n FROM roles WHERE tenant_id=$1 AND name IN ('Fantasma','Comodín','Archivo','Más de lo mío')`,
      [f.tenantId]))).rows[0].n;
    assert.equal(count, 0, 'ningún rol se creó');
  });

  await t.test('7. usuarios: no se edita a sí mismo, no recibe el rol propietario ni administra a alguien superior', async () => {
    const admin = ['roles.view', 'team.view', 'team.manage', 'cash.view', 'branches.view'];
    const self = await run(() => call(users.patchTeamByMembershipId, as(f.officerId, admin, {
      params: { membershipId: membership[f.officerId]! }, body: { firstName: 'Yo mismo' } })));
    assert.equal(self.status, 400, 'no puede cambiar su propio acceso');
    const ownerRole = (await withTenant(f.tenantId, (c) => c.query(
      'SELECT id FROM roles WHERE tenant_id=$1 AND is_owner', [f.tenantId]))).rows[0].id;
    const toOwner = await run(() => call(users.patchTeamByMembershipId, as(f.officerId, admin, {
      params: { membershipId: membership[f.cashierId]! }, body: { roleId: ownerRole } })));
    assert.ok(toOwner.status >= 400, `status ${toOwner.status}`);
    const higher = await run(() => call(users.patchTeamByMembershipId, as(f.cashierId, ['team.view', 'team.manage'], {
      params: { membershipId: membership[f.officerId]! }, body: { isActive: false } })));
    assert.equal(higher.status, 403, 'el oficial tiene permisos que el actor no tiene');
    const ownerTarget = await run(() => call(users.patchTeamByMembershipId, as(f.officerId, admin, {
      params: { membershipId: membership[f.ownerId]! }, body: { isActive: false } })));
    assert.equal(ownerTarget.status, 403);
    const state = (await withTenant(f.tenantId, (c) => c.query(
      'SELECT role_id, is_active FROM memberships WHERE id = ANY($1::uuid[]) ORDER BY id',
      [[membership[f.cashierId], membership[f.officerId], membership[f.ownerId]]]))).rows;
    assert.ok(state.every((row: any) => row.is_active && row.role_id !== ownerRole || row.role_id === ownerRole));
    assert.ok(state.every((row: any) => row.is_active), 'nadie quedó desactivado');
  });

  await t.test('8. retirar un permiso del rol: sesiones revocadas y permiso efectivo recalculado', async () => {
    const roleId = (await withTenant(f.tenantId, (c) => c.query(
      `SELECT role_id FROM memberships WHERE id=$1`, [membership[f.cashierId]]))).rows[0].role_id as string;
    const before = (await withTenant(f.tenantId, (c) => c.query(
      'SELECT membership_effective_permissions_058($1, $2) AS p', [f.tenantId, membership[f.cashierId]]))).rows[0].p as string[];
    assert.ok(before.includes('cash.movements.create'));
    const sessionId = randomUUID();
    await withTenant(f.tenantId, (c) => c.query(
      `INSERT INTO auth_sessions (id, tenant_id, membership_id, user_id, auth_version, expires_at, key_thumbprint,
         public_jwk, refresh_family_id, current_refresh_token_hash, refresh_expires_at, dpop_nonce)
       VALUES ($1,$2,$3,$4,1,CURRENT_TIMESTAMP + interval '1 hour',repeat('c',43),'{}'::jsonb,gen_random_uuid(),
         repeat('b',64),CURRENT_TIMESTAMP + interval '1 day','nonce')`,
      [sessionId, f.tenantId, membership[f.cashierId], f.cashierId]));
    const opened = (await withTenant(f.tenantId, (c) => c.query(
      'SELECT count(*)::int AS n FROM auth_sessions WHERE id=$1 AND revoked_at IS NULL', [sessionId]))).rows[0].n;
    assert.equal(opened, 1, 'la sesión del cajero estaba abierta');
    const remaining = before.filter((permission) => permission !== 'cash.movements.create');
    const outcome = await run(() => call(roles.patchRolesByRoleId, as(f.ownerId, ['*'], {
      role: 'OWNER', roleCode: 'OWNER', params: { roleId }, body: { name: 'Cajero', permissions: remaining } })));
    assert.equal(outcome.status, 200, JSON.stringify(outcome.body));
    const after = (await withTenant(f.tenantId, (c) => c.query(
      'SELECT membership_effective_permissions_058($1, $2) AS p', [f.tenantId, membership[f.cashierId]]))).rows[0].p as string[];
    assert.equal(after.includes('cash.movements.create'), false, 'el permiso retirado deja de ser efectivo');
    const open = (await withTenant(f.tenantId, (c) => c.query(
      'SELECT count(*)::int AS n FROM auth_sessions WHERE tenant_id=$1 AND membership_id=$2 AND revoked_at IS NULL',
      [f.tenantId, membership[f.cashierId]]))).rows[0].n;
    assert.equal(open, 0, 'ninguna sesión del rol sigue abierta');
  });

  await t.test('9. otra empresa: hallazgos ajenos invisibles y no revisables', async () => {
    const foreign = (await withTenant(other.tenantId, (c) => c.query(
      `INSERT INTO financial_reconciliation_findings (tenant_id, branch_id, finding_type, severity, detail,
         operational_date, fingerprint) VALUES ($1,$2,'BALANCE_MISMATCH','WARNING','{}'::jsonb,CURRENT_DATE,$3) RETURNING id`,
      [other.tenantId, other.branchId, `${marker}-FOREIGN`]))).rows[0].id;
    const outcome = await run(() => call(reconciliation.getFindings,
      as(f.ownerId, ['*'], { role: 'OWNER', roleCode: 'OWNER', query: { limit: '100' } })));
    assert.equal(listed(outcome).includes(foreign), false);
    const review = await run(() => call(reconciliation.postFindingReview, as(f.ownerId, ['*'], {
      role: 'OWNER', roleCode: 'OWNER', params: { findingId: foreign },
      body: { reviewStatus: 'UNDER_REVIEW', notes: 'Intento de otra empresa' }
    })));
    assert.equal(review.status, 404);
  });
});
