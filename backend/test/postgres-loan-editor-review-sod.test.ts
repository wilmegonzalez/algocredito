import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import type { PoolClient } from 'pg';
import { purgeTenant } from './helpers/purge-tenant.js';

/*
 * Segregación en la reaprobación: quien cambió condiciones materiales de un
 * préstamo en el ciclo de aprobación vigente no aprueba esas condiciones,
 * aunque no lo haya creado y aunque su rol combine editar y aprobar. Se
 * conservan la regla del creador (`LOAN_SELF_REVIEW_FORBIDDEN`) y la
 * excepción explícita del propietario. Handlers reales y PostgreSQL.
 */

const enabled = process.env.RUN_POSTGRES_TESTS === '1';

test('PostgreSQL: quien edita condiciones materiales no las aprueba', { skip: !enabled }, async (t) => {
  const { pool } = await import('../src/core/database/database.js');
  const { runWithBranchContext } = await import('../src/core/database/branch-request-context.js');
  const { recordTenantPolicyVersion } = await import('../src/core/policies/tenant-policy.service.js');
  const loans = await import('../src/modules/loans/loans.service.js');
  const { transferLoan } = await import('../src/modules/branches/branches.service.js');
  const approvals = await import('../src/modules/operations/approvals.service.js');
  const tasks = await import('../src/modules/operations/tasks.service.js');

  const setup = await pool.connect();
  const tenantId = randomUUID();
  const ownerId = randomUUID();
  const users = { A: randomUUID(), B: randomUUID(), C: randomUUID(), D: randomUUID() };
  const clientId = randomUUID();
  const productId = randomUUID();
  const suffix = randomUUID().slice(0, 8);
  let mainBranch = '';
  let northBranch = '';
  t.after(async () => {
    await purgeTenant(setup, tenantId);
    await setup.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [[ownerId, ...Object.values(users)]]);
    setup.release();
  });

  await setup.query(
    `INSERT INTO organizations (id, name, slug, currency, timezone)
     VALUES ($1, 'Segregación', $2, 'DOP', 'America/Santo_Domingo')`,
    [tenantId, `editor-sod-${suffix}`]
  );
  for (const [label, id] of [['owner', ownerId], ...Object.entries(users)] as Array<[string, string]>) {
    await setup.query(
      `INSERT INTO users (id, name, username, email, password_hash)
       VALUES ($1, $2, $3, $4, 'integration-test')`,
      [id, `Usuario ${label}`, `sod-${label.toLowerCase()}-${suffix}`, `sod-${label.toLowerCase()}-${suffix}@example.test`]
    );
  }
  await setup.query(`SELECT set_config('app.tenant_id', $1, false)`, [tenantId]);
  const ownerRole = randomUUID();
  const officerRole = randomUUID();
  await setup.query(
    `INSERT INTO roles (id, tenant_id, code, name, permissions, is_system, is_owner)
     VALUES ($1, $3, 'OWNER', 'Propietario', ARRAY['*']::text[], true, true),
            ($2, $3, 'OFICIAL', 'Oficial', ARRAY['loans.view','loans.create','loans.edit','loans.approve']::text[], false, false)`,
    [ownerRole, officerRole, tenantId]
  );
  await setup.query(
    `INSERT INTO memberships (tenant_id, user_id, role, role_id) VALUES ($1, $2, 'OWNER', $3)`,
    [tenantId, ownerId, ownerRole]
  );
  for (const id of Object.values(users)) {
    await setup.query(
      `INSERT INTO memberships (tenant_id, user_id, role, role_id) VALUES ($1, $2, 'CUSTOM', $3)`,
      [tenantId, id, officerRole]
    );
  }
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
     VALUES ($1, $2, 'Cliente', 'Segregación', '8095550101', $3, $3, CURRENT_TIMESTAMP, 'APPROVED', 'ACTIVE',
             (SELECT current_policy_version_id FROM organizations WHERE id=$2), '{}'::jsonb)`,
    [clientId, tenantId, ownerId]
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
  mainBranch = (await setup.query('SELECT id FROM branches WHERE tenant_id = $1 AND is_main = true', [tenantId])).rows[0].id;
  northBranch = (await setup.query(
    `INSERT INTO branches (tenant_id, code, name, status, is_main, timezone, created_by, currency)
     VALUES ($1,'NORTE','Norte','ACTIVE',false,'America/Santo_Domingo',$2,'DOP') RETURNING id`,
    [tenantId, ownerId]
  )).rows[0].id;
  const firstPaymentDate = (await setup.query(
    `SELECT ((CURRENT_TIMESTAMP AT TIME ZONE timezone)::date + interval '1 month')::date::text AS date
       FROM organizations WHERE id = $1`, [tenantId]
  )).rows[0].date as string;

  const branches = [
    { id: mainBranch, code: 'PRINCIPAL', name: 'Principal', isMain: true, isPrimary: true },
    { id: northBranch, code: 'NORTE', name: 'Norte', isMain: false, isPrimary: false }
  ];
  const mainContext = { mode: 'BRANCH', branchId: mainBranch, canViewAll: true, allowedBranchIds: [mainBranch, northBranch], branches };
  const allContext = { mode: 'ALL', branchId: null, canViewAll: true, allowedBranchIds: [mainBranch, northBranch], branches };
  const northContext = { mode: 'BRANCH', branchId: northBranch, canViewAll: false, allowedBranchIds: [northBranch], branches: branches.slice(1) };

  const officer = (userId: string) => ({
    userId, tenantId, membershipId: randomUUID(), sessionId: randomUUID(), role: 'CUSTOM',
    roleId: officerRole, roleCode: 'OFICIAL', roleName: 'Oficial',
    permissions: ['loans.view', 'loans.create', 'loans.edit', 'loans.approve'],
    authVersion: 1, requiresPasswordChange: false, email: 'oficial@example.test',
    sessionDurationMinutes: 240, cnf: { jkt: 'integration-test' }
  });
  const owner = () => ({ ...officer(ownerId), role: 'OWNER', roleId: ownerRole, roleCode: 'OWNER',
    roleName: 'Propietario', isTenantOwner: true, permissions: ['*'] });

  async function call(handler: (req: any, res: any, next: (error?: unknown) => void) => unknown,
    auth: Record<string, unknown>, branch: Record<string, unknown>, body: unknown, params: Record<string, string> = {}) {
    let status = 200;
    let response: any;
    let failure: unknown;
    const req = { auth, branchContext: branch, body, params, query: {}, headers: {}, get: () => undefined };
    const res = {
      status(code: number) { status = code; return res; },
      json(value: unknown) { response = value; return res; }
    };
    await runWithBranchContext(branch as never, () =>
      handler(req, res, (error?: unknown) => { failure = error; }) as Promise<void>);
    if (failure) throw failure;
    return { status, body: response };
  }

  const create = async (userId: string) => {
    const created = await call(loans.postLoans as never, officer(userId), mainContext, {
      clientId, productId, principal: 1000, annualInterestRate: 12, installmentCount: 2,
      frequency: 'MONTHLY', firstPaymentDate, purpose: 'Capital de trabajo'
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    return created.body.id as string;
  };
  const edit = (auth: Record<string, unknown>, loanId: string, body: Record<string, unknown>, branch: Record<string, unknown> = mainContext) =>
    call(loans.patchLoan as never, auth, branch, { reason: 'Ajuste solicitado por el cliente.', ...body }, { id: loanId });
  const review = (auth: Record<string, unknown>, loanId: string, branch: Record<string, unknown> = mainContext) =>
    call(loans.postLoanReview as never, auth, branch, { action: 'APPROVE', reason: 'Condiciones verificadas.' }, { id: loanId });
  const state = async (loanId: string) => {
    await setup.query(`SELECT set_config('app.tenant_id', $1, false)`, [tenantId]);
    return (await setup.query(
      `SELECT l.status::text AS status, l.terms_revision AS revision,
              (SELECT count(*)::int FROM loan_approval_decisions d
                WHERE d.tenant_id = l.tenant_id AND d.loan_id = l.id AND d.terms_revision = l.terms_revision) AS decisions
         FROM loans l WHERE l.tenant_id = $1 AND l.id = $2`, [tenantId, loanId]
    )).rows[0] as { status: string; revision: number; decisions: number };
  };

  await t.test('B cambia el capital e intenta aprobar: denegado sin decisión; C aprueba', async () => {
    const loanId = await create(users.A);
    const edited = await edit(officer(users.B), loanId, { principal: 1500 });
    assert.equal(edited.status, 200, JSON.stringify(edited.body));
    const before = await state(loanId);
    assert.equal(before.status, 'PENDING_APPROVAL');
    const denied = await review(officer(users.B), loanId);
    assert.equal(denied.status, 403, JSON.stringify(denied.body));
    assert.equal(denied.body.code, 'LOAN_EDITOR_REVIEW_FORBIDDEN');
    assert.deepEqual(await state(loanId), before, 'sin decisión ni cambio de estado');
    // El creador sigue sujeto a su regla.
    const creator = await review(officer(users.A), loanId);
    assert.equal(creator.status, 403);
    assert.equal(creator.body.code, 'LOAN_SELF_REVIEW_FORBIDDEN');
    const approved = await review(officer(users.C), loanId);
    assert.equal(approved.status, 200, JSON.stringify(approved.body));
    assert.equal((await state(loanId)).status, 'APPROVED_PENDING_DOCUMENTS');
  });

  await t.test('varios editores materiales en el mismo ciclo: ninguno aprueba', async () => {
    const loanId = await create(users.A);
    assert.equal((await edit(officer(users.B), loanId, { installmentCount: 3 })).status, 200);
    assert.equal((await edit(officer(users.D), loanId, { principal: 1800 })).status, 200);
    assert.equal((await review(officer(users.B), loanId)).status, 403);
    assert.equal((await review(officer(users.D), loanId)).status, 403);
    assert.equal((await review(officer(users.C), loanId)).status, 200);
  });

  await t.test('una edición sin cambio material no impide aprobar', async () => {
    const loanId = await create(users.A);
    // Reenvía el mismo propósito: no cambia ninguna condición.
    assert.equal((await edit(officer(users.B), loanId, { purpose: 'Capital de trabajo' })).status, 200);
    const approved = await review(officer(users.B), loanId);
    assert.equal(approved.status, 200, JSON.stringify(approved.body));
  });

  await t.test('un cambio material posterior abre otro ciclo: aprueba quien no lo hizo', async () => {
    const loanId = await create(users.A);
    assert.equal((await edit(officer(users.B), loanId, { principal: 1200 })).status, 200);
    assert.equal((await review(officer(users.C), loanId)).status, 200);
    // D cambia condiciones ya aprobadas: vuelve a aprobación.
    assert.equal((await edit(officer(users.D), loanId, { principal: 1300 })).status, 200);
    assert.equal((await state(loanId)).status, 'PENDING_APPROVAL');
    assert.equal((await review(officer(users.D), loanId)).status, 403);
    // B cambió el ciclo anterior, ya aprobado por otra persona.
    const fresh = await review(officer(users.B), loanId);
    assert.equal(fresh.status, 200, JSON.stringify(fresh.body));
  });

  await t.test('trasladar el préstamo de sucursal no borra quién lo editó', async () => {
    const loanId = await create(users.A);
    assert.equal((await edit(officer(users.B), loanId, { principal: 1700 })).status, 200);
    const moved = await runWithBranchContext(allContext as never, () => transferLoan({
      auth: owner(), branchContext: allContext, params: { loanId },
      body: { newBranchId: northBranch, reason: 'Traslado de cartera de prueba.' }
    } as never));
    assert.ok(moved);
    const denied = await review(officer(users.B), loanId, northContext);
    assert.equal(denied.status, 403, JSON.stringify(denied.body));
    assert.equal(denied.body.code, 'LOAN_EDITOR_REVIEW_FORBIDDEN');
  });

  await t.test('propietario: su excepción explícita también cubre lo que editó', async () => {
    const loanId = await create(users.A);
    assert.equal((await edit(owner(), loanId, { principal: 1100 })).status, 200);
    const approved = await review(owner(), loanId);
    assert.equal(approved.status, 200, JSON.stringify(approved.body));
  });

  await t.test('editor y otro aprobador a la vez: solo el ajeno decide', async () => {
    const loanId = await create(users.A);
    assert.equal((await edit(officer(users.B), loanId, { principal: 1400 })).status, 200);
    const both = await Promise.all([review(officer(users.B), loanId), review(officer(users.C), loanId)]);
    assert.deepEqual(both.map((item) => item.status).sort(), [200, 403]);
    const final = await state(loanId);
    assert.equal(final.status, 'APPROVED_PENDING_DOCUMENTS');
    assert.equal(final.decisions, 1);
  });

  const detail = (auth: Record<string, unknown>, loanId: string) =>
    call(loans.getLoansById as never, auth, mainContext, {}, { id: loanId });
  const edits = async (loanId: string) => (await setup.query(
    `SELECT terms_revision AS revision, edited_by AS editor, material, invalidated_approval AS invalidated, source
       FROM loan_term_edits WHERE tenant_id = $1 AND loan_id = $2 ORDER BY terms_revision`, [tenantId, loanId]
  )).rows;

  await t.test('la constancia vive en loan_term_edits: tres editores y la purga de la bitácora no la borran', async () => {
    const loanId = await create(users.A);
    assert.equal((await edit(officer(users.B), loanId, { principal: 1100 })).status, 200);
    assert.equal((await edit(officer(users.C), loanId, { principal: 1200 })).status, 200);
    assert.equal((await edit(officer(users.D), loanId, { principal: 1300 })).status, 200);
    await setup.query(`SELECT set_config('app.tenant_id', $1, false)`, [tenantId]);
    assert.deepEqual((await edits(loanId)).map((row) => [row.revision, row.editor, row.material]),
      [[2, users.B, true], [3, users.C, true], [4, users.D, true]]);
    // La retención de 24 meses purga la bitácora no contable: aquí se borra ya.
    await setup.query(`DELETE FROM audit_logs WHERE tenant_id = $1 AND entity_id = $2 AND action = 'LOAN_UPDATED'`,
      [tenantId, loanId]);
    for (const editor of [users.B, users.C, users.D]) {
      const denied = await review(officer(editor), loanId);
      assert.equal(denied.body.code, 'LOAN_EDITOR_REVIEW_FORBIDDEN');
    }
    assert.equal((await review(owner(), loanId)).status, 200, 'el propietario conserva su excepción');
    // La constancia no se corrige ni se borra.
    await assert.rejects(setup.query(`UPDATE loan_term_edits SET material = false WHERE tenant_id = $1 AND loan_id = $2`,
      [tenantId, loanId]), (error: any) => String(error.message).includes('LOAN_TERM_EDIT_IMMUTABLE'));
    await assert.rejects(setup.query(`DELETE FROM loan_term_edits WHERE tenant_id = $1 AND loan_id = $2`,
      [tenantId, loanId]), (error: any) => String(error.message).includes('LOAN_TERM_EDIT_IMMUTABLE'));
  });

  await t.test('histórico: sin constancia de una revisión solo aprueba el propietario; con ella, la regla normal', async () => {
    // Revisión 3 sin quién la produjo (préstamo anterior a la constancia).
    const incomplete = await create(users.A);
    await setup.query(`SELECT set_config('app.tenant_id', $1, false)`, [tenantId]);
    await setup.query(`UPDATE loans SET terms_revision = 3, status = 'PENDING_APPROVAL' WHERE tenant_id = $1 AND id = $2`,
      [tenantId, incomplete]);
    const denied = await review(officer(users.C), incomplete);
    assert.deepEqual({ status: denied.status, code: denied.body.code }, { status: 403, code: 'LOAN_REVIEW_EVIDENCE_INCOMPLETE' });
    assert.equal((await state(incomplete)).decisions, 0);
    assert.equal((await review(owner(), incomplete)).status, 200);
    // Revisión 2 rellenada desde la bitácora: la regla se aplica igual.
    const complete = await create(users.A);
    await setup.query(`SELECT set_config('app.tenant_id', $1, false)`, [tenantId]);
    await setup.query(`UPDATE loans SET terms_revision = 2, status = 'PENDING_APPROVAL' WHERE tenant_id = $1 AND id = $2`,
      [tenantId, complete]);
    await setup.query(
      `INSERT INTO loan_term_edits (tenant_id, loan_id, terms_revision, edited_by, material, source)
       VALUES ($1, $2, 2, $3, true, 'AUDIT_BACKFILL')`, [tenantId, complete, users.B]);
    assert.equal((await review(officer(users.B), complete)).body.code, 'LOAN_EDITOR_REVIEW_FORBIDDEN');
    assert.equal((await review(officer(users.C), complete)).status, 200);
  });

  await t.test('una edición rechazada no deja constancia; otra cartera no revisa', async () => {
    const loanId = await create(users.A);
    const refused = await edit(officer(users.B), loanId, { principal: 5000000 });
    assert.equal(refused.status, 409);
    assert.deepEqual(await edits(loanId), []);
    const collector = { ...officer(users.D), permissions: ['loans.view', 'loans.approve', 'portfolio.assigned'] };
    assert.equal((await review(collector, loanId)).status, 404);
  });

  await t.test('ficha y bandejas muestran el motivo que aplica la revisión', async () => {
    const loanId = await create(users.A);
    assert.equal((await edit(officer(users.B), loanId, { principal: 1900 })).status, 200);
    assert.equal((await detail(officer(users.A), loanId)).body.reviewRestriction, 'CREATOR');
    assert.equal((await detail(officer(users.B), loanId)).body.reviewRestriction, 'MATERIAL_EDITOR');
    assert.equal((await detail(officer(users.C), loanId)).body.reviewRestriction, null);
    assert.equal((await detail(owner(), loanId)).body.reviewRestriction, null);
    const center = async (userId: string) => {
      const listed = await runWithBranchContext(mainContext as never, () => approvals.listApprovals({
        auth: officer(userId), branchContext: mainContext, query: { kind: 'LOAN' }, params: {}
      } as never)) as any;
      return listed.items.find((item: any) => item.id === loanId);
    };
    const forEditor = await center(users.B);
    assert.deepEqual({ actions: forEditor.allowedActions, reason: forEditor.reviewBlockedReason },
      { actions: ['REJECT'], reason: 'MATERIAL_EDITOR' });
    assert.equal(forEditor.reviewRestriction, undefined, 'no se expone el dato interno');
    const forCreator = await center(users.A);
    assert.equal(forCreator.reviewBlockedReason, 'SELF_REVIEW');
    const forOther = await center(users.C);
    assert.deepEqual(forOther.allowedActions, ['APPROVE', 'REJECT']);
    assert.equal(forOther.reviewBlockedReason, undefined);
    const inbox = async (userId: string) => {
      const listed = await runWithBranchContext(mainContext as never, () => tasks.listTasks({
        auth: officer(userId), branchContext: mainContext, query: {}, params: {}
      } as never)) as any;
      return (listed.items as any[]).filter((item) => item.entityId === loanId);
    };
    const editorTasks = await inbox(users.B);
    assert.ok(editorTasks.length > 0);
    assert.ok(editorTasks.every((item) => item.kindLabel === 'No puedes aprobarlo: modificaste sus condiciones'
      && item.requiresAction === false));
    assert.ok((await inbox(users.C)).every((item) => item.requiresAction !== false || item.kindLabel !== 'No puedes aprobarlo: modificaste sus condiciones'));
  });
});
