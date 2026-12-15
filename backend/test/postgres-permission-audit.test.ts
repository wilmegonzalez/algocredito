import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import type { Request, Response } from 'express';
import { seedCashTenant, withBranch } from './helpers/cash-fixture.js';

test('consulta inversa de permisos respeta empresa, sucursal y excepciones del comodín',
  { skip: process.env.RUN_PERMISSION_AUDIT_TEST !== '1' }, async t => {
    const { pool, withTenant } = await import('../src/core/database/database.js');
    const { permissionAudit } = await import('../src/modules/roles/permission-audit.service.js');
    t.after(() => pool.end());
    const client = await pool.connect();
    let first: Awaited<ReturnType<typeof seedCashTenant>>;
    let other: typeof first;
    try {
      first = await seedCashTenant(client, { label: 'Permisos' });
      other = await seedCashTenant(client, { label: 'Empresa ajena' });
    } finally { client.release(); }
    const membership = (await withTenant(first.tenantId, c => c.query(
      'SELECT id FROM memberships WHERE tenant_id=$1 AND user_id=$2', [first.tenantId,first.ownerId]))).rows[0].id;
    const roleId = randomUUID();
    const secondRoleId = randomUUID();
    await withTenant(first.tenantId, async c => {
      await c.query(`INSERT INTO roles(id,tenant_id,code,name,permissions)
        VALUES($1,$2,'AUDIT_SYNTH','Consulta',ARRAY['clients.view'])`, [roleId,first.tenantId]);
      await c.query(`INSERT INTO roles(id,tenant_id,code,name,permissions)
        VALUES($1,$2,'AUDIT_SYNTH_TWO','Consulta adicional',ARRAY['clients.view'])`, [secondRoleId,first.tenantId]);
      await c.query(`INSERT INTO membership_roles(tenant_id,membership_id,user_id,role_id,is_primary,assigned_by)
        SELECT tenant_id,id,user_id,$3,false,$4 FROM memberships WHERE tenant_id=$1 AND user_id=$2`,
      [first.tenantId,first.cashierId,secondRoleId,first.ownerId]);
      await c.query(`INSERT INTO membership_roles(tenant_id,membership_id,user_id,role_id,is_primary,assigned_by)
        SELECT tenant_id,id,user_id,$3,false,$4 FROM memberships WHERE tenant_id=$1 AND user_id=$2`,
      [first.tenantId,first.cashierId,roleId,first.ownerId]);
      await c.query(`INSERT INTO user_branch_assignments(tenant_id,user_id,branch_id)
        VALUES($1,$2,$3) ON CONFLICT DO NOTHING`, [first.tenantId,first.cashierId,first.branchId]);
    });
    const branchContext = { ...first.branchContext, mode: 'BRANCH' as const, branchId: first.branchId,
      canViewAll: false, allowedBranchIds: [first.branchId] };
    const request = (permission: string) => ({
      auth: { tenantId:first.tenantId,userId:first.ownerId,membershipId:membership,role:'OWNER',roleCode:'OWNER',
        permissions:['*'] }, branchContext, query: { permission }, params: {}
    } as unknown as Request);
    async function query(permission: string) {
      return withBranch({ ...first, branchContext }, () => new Promise<any>((resolve,reject) => {
        const res = { setHeader() {}, json(body: unknown) { resolve(body); } } as unknown as Response;
        void Promise.resolve(permissionAudit(request(permission),res,error => reject(error))).catch(reject);
      }));
    }
    const result = await query('clients.view');
    const target = result.users.find((item: { userId: string }) => item.userId===first.cashierId);
    assert.ok(target);
    assert.deepEqual(new Set(target.roles.map((role: { id: string }) => role.id)),new Set([roleId,secondRoleId]));
    assert.equal(result.users.filter((item: { userId: string }) => item.userId===first.cashierId).length,1);
    assert.ok(!result.users.some((item: { userId: string }) => item.userId===other.cashierId));
    const protectedPermission = await query('compliance.reports.view');
    assert.ok(!protectedPermission.roles.some((role: { isOwner: boolean }) => role.isOwner));
    assert.ok(!protectedPermission.users.some((item: { userId: string }) => item.userId===first.ownerId));
    await withTenant(first.tenantId, db => db.query(`UPDATE roles
      SET permissions=permissions || ARRAY['clients.company.manage','clients.company.review','payments.create','payments.void']
      WHERE tenant_id=$1 AND id=$2`, [first.tenantId,roleId]));
    const kyb = (await query('clients.company.review')).users.find((user: {userId: string}) => user.userId===first.cashierId);
    assert.ok(kyb.conflicts.some((item: {code: string; restriction: string | null}) => item.code==='KYB' && item.restriction));
    const payments = (await query('payments.void')).users.find((user: {userId: string}) => user.userId===first.cashierId);
    assert.ok(payments.conflicts.some((item: {code: string; classification: string; restriction: string | null}) =>
      item.code==='C07E' && item.classification==='POTENTIAL' && item.restriction===null));
    await assert.rejects(query('not.a.permission'), { status: 400 });
    async function exportMatrix(format: 'csv' | 'xlsx', permissions: string[]) {
      const req = { ...request('clients.view'), query: { permission: 'clients.view', format },
        auth: { tenantId: first.tenantId, userId: first.ownerId, membershipId: membership, permissions } } as unknown as Request;
      return withBranch({ ...first, branchContext }, () => new Promise<Buffer>((resolve, reject) => {
        const res = {
          setHeader() {}, type() { return this; }, attachment() { return this; },
          send(value: Buffer) { resolve(value); }
        } as unknown as Response;
        void Promise.resolve(permissionAudit(req, res, reject)).catch(reject);
      }));
    }
    await assert.rejects(exportMatrix('csv', ['roles.view']), { status: 403 });
    const csv = (await exportMatrix('csv', ['reports.export'])).toString('utf8');
    assert.match(csv, /Usuario 1/);
    assert.doesNotMatch(csv, /^(?:"Propietario"|"Cajero");/m);
    assert.match(csv, /Consulta adicional/);
    const excel = await exportMatrix('xlsx', ['*']);
    assert.equal(excel.subarray(0, 4).toString('hex'), '504b0304');
    const logs = await withTenant(first.tenantId, db => db.query(
      "SELECT metadata->>'format' AS format FROM audit_logs WHERE action='PERMISSION_MATRIX_EXPORTED'"));
    assert.deepEqual(new Set(logs.rows.map(item => item.format)), new Set(['csv', 'xlsx']));

  });
