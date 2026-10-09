import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { purgeTenant } from './helpers/purge-tenant.js';

/*
 * Trazabilidad de cambios de privilegios (auditoría 1.3.16).
 *
 * Un cambio de privilegios tiene que permitir saber quién lo hizo, a quién
 * afectó y qué se concedió o retiró. La evidencia es `audit_logs`, escrita por
 * el mismo servicio y en la misma transacción; un intento rechazado no deja un
 * evento de éxito, y la consulta de auditoría no muestra eventos de otra
 * empresa. Un actor desactivado sigue identificable.
 */

const enabled = process.env.RUN_POSTGRES_TESTS === '1';

test('PostgreSQL: auditoría de cambios de roles y permisos', { skip: !enabled }, async (t) => {
  const { pool, withTenant } = await import('../src/core/database/database.js');
  const roles = await import('../src/modules/roles/roles.service.js');
  const users = await import('../src/modules/users/users.service.js');
  const auditRepository = await import('../src/modules/audit/audit.repository.js');
  const { audit } = await import('../src/shared/utils.js');

  const tenantId = randomUUID();
  const otherTenantId = randomUUID();
  const ownerId = randomUUID();
  const memberUserId = randomUUID();
  const suffix = randomUUID().slice(0, 8);
  let ownerMembershipId = '';
  let memberMembershipId = '';
  let roleX = '';
  let roleY = '';

  const setup = await pool.connect();
  try {
    await setup.query(
      `INSERT INTO users (id, name, username, email, password_hash)
       VALUES ($1,'Propietaria',$2,$3,'integration-test'),($4,'Miembro Auditado',$5,$6,'integration-test')`,
      [ownerId, `owner-${suffix}`, `owner-${suffix}@example.test`,
        memberUserId, `member-${suffix}`, `member-${suffix}@example.test`]
    );
    for (const [tenant, slug] of [[tenantId, 'a'], [otherTenantId, 'b']]) {
      await setup.query(
        `INSERT INTO organizations (id, name, slug, currency, timezone)
         VALUES ($1,'Auditoría privilegios',$2,'DOP','America/Santo_Domingo')`,
        [tenant, `audit-priv-${slug}-${suffix}`]
      );
      await setup.query(`SELECT set_config('app.tenant_id', $1, false)`, [tenant]);
      const ownerRole = randomUUID();
      await setup.query(
        `INSERT INTO roles (id, tenant_id, code, name, permissions, is_system, is_owner)
         VALUES ($1,$2,'OWNER','Propietario',ARRAY['*']::text[],true,true)`,
        [ownerRole, tenant]
      );
      const membership = (await setup.query(
        `INSERT INTO memberships (tenant_id, user_id, role, role_id) VALUES ($1,$2,'OWNER',$3) RETURNING id`,
        [tenant, ownerId, ownerRole]
      )).rows[0].id as string;
      if (tenant === tenantId) ownerMembershipId = membership;
    }
    await setup.query(`SELECT set_config('app.tenant_id', $1, false)`, [tenantId]);
    roleX = (await setup.query(
      `INSERT INTO roles (tenant_id, code, name, permissions, is_system, is_owner)
       VALUES ($1,'ANALISTA','Analista',ARRAY['clients.view','loans.view']::text[],false,false) RETURNING id`,
      [tenantId]
    )).rows[0].id;
    roleY = (await setup.query(
      `INSERT INTO roles (tenant_id, code, name, permissions, is_system, is_owner)
       VALUES ($1,'REPORTES','Reportes',ARRAY['reports.view']::text[],false,false) RETURNING id`,
      [tenantId]
    )).rows[0].id;
    memberMembershipId = (await setup.query(
      `INSERT INTO memberships (tenant_id, user_id, role, role_id) VALUES ($1,$2,'CUSTOM',$3) RETURNING id`,
      [tenantId, memberUserId, roleX]
    )).rows[0].id;
  } finally {
    setup.release();
  }

  t.after(async () => {
    const cleanup = await pool.connect();
    try {
      await purgeTenant(cleanup, tenantId);
      await purgeTenant(cleanup, otherTenantId);
      await cleanup.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [[ownerId, memberUserId]]);
    } finally {
      cleanup.release();
      await pool.end();
    }
  });

  /** Ejecuta un handler real con la identidad autenticada del propietario. */
  async function call(handler: (req: never, res: never, next: never) => unknown, input: {
    params?: Record<string, string>; body?: unknown; permissions?: string[]; role?: string;
  }) {
    let status = 200;
    let body: unknown;
    let failure: unknown;
    const req = {
      auth: {
        tenantId, userId: ownerId, membershipId: ownerMembershipId,
        role: input.role ?? 'OWNER', roleCode: input.role ?? 'OWNER', permissions: input.permissions ?? ['*']
      },
      params: input.params ?? {}, body: input.body ?? {}, query: {}, headers: {}, get: () => undefined
    };
    const res = {
      status(code: number) { status = code; return res; },
      json(value: unknown) { body = value; return res; },
      send(value: unknown) { body = value; return res; },
      end() { return res; }
    };
    await handler(req as never, res as never, ((error: unknown) => { failure = error; }) as never);
    if (failure) throw failure;
    return { status, body };
  }
  const audits = async (action: string, entityId: string) => withTenant(tenantId, async (client) => (await client.query(
    `SELECT user_id AS "userId", metadata FROM audit_logs
      WHERE tenant_id=$1 AND action=$2 AND entity_id=$3 ORDER BY created_at, id`,
    [tenantId, action, entityId]
  )).rows as Array<{ userId: string; metadata: Record<string, any> }>);

  await t.test('ROLE_UPDATED: permisos anteriores, nuevos, concedidos y retirados', async () => {
    const result = await call(roles.patchRolesByRoleId as never, {
      params: { roleId: roleX },
      body: { name: 'Analista senior', description: '', permissions: ['clients.view', 'reports.view'] }
    });
    assert.equal(result.status, 200);
    const [event] = await audits('ROLE_UPDATED', roleX);
    assert.equal(event!.userId, ownerId, 'actor del contexto autenticado');
    assert.deepEqual(event!.metadata.permissions, ['clients.view', 'reports.view']);
    assert.deepEqual(event!.metadata.previousPermissions, ['clients.view', 'loans.view']);
    assert.deepEqual(event!.metadata.granted, ['reports.view']);
    assert.deepEqual(event!.metadata.revoked, ['loans.view']);
    assert.equal(event!.metadata.previousName, 'Analista');
    assert.equal(event!.metadata.name, 'Analista senior');
  });

  await t.test('intento rechazado: sin evento de éxito', async () => {
    const before = (await audits('ROLE_UPDATED', roleY)).length;
    const result = await call(roles.patchRolesByRoleId as never, {
      params: { roleId: roleY },
      body: { name: 'Reportes', description: '', permissions: ['reports.view', 'audit.view'] },
      permissions: ['roles.manage', 'reports.view'], role: 'CUSTOM'
    });
    assert.equal(result.status, 403);
    assert.equal((await audits('ROLE_UPDATED', roleY)).length, before);
  });

  await t.test('MEMBER_UPDATED: roles adicionales concedidos y retirados', async () => {
    await call(users.patchTeamByMembershipId as never, {
      params: { membershipId: memberMembershipId }, body: { additionalRoleIds: [roleY] }
    });
    await call(users.patchTeamByMembershipId as never, {
      params: { membershipId: memberMembershipId }, body: { additionalRoleIds: [] }
    });
    const events = await audits('MEMBER_UPDATED', memberMembershipId);
    assert.equal(events.length, 2);
    assert.deepEqual(events[0]!.metadata.previous.additionalRoleIds, []);
    assert.deepEqual(events[0]!.metadata.next.additionalRoleIds, [roleY]);
    assert.deepEqual(events[1]!.metadata.previous.additionalRoleIds, [roleY]);
    assert.deepEqual(events[1]!.metadata.next.additionalRoleIds, []);
    for (const event of events) {
      assert.doesNotMatch(JSON.stringify(event.metadata), /password|hash|token/i);
    }
  });

  await t.test('ROLE_DELETED: los permisos que tenía el rol eliminado', async () => {
    const result = await call(roles.deleteRolesByRoleId as never, { params: { roleId: roleY } });
    assert.ok(result.status < 300, JSON.stringify(result.body));
    const [event] = await audits('ROLE_DELETED', roleY);
    assert.equal(event!.metadata.name, 'Reportes');
    assert.deepEqual(event!.metadata.permissions, ['reports.view']);
  });

  await t.test('actor desactivado sigue identificable y otra empresa no ve los eventos', async () => {
    await withTenant(tenantId, (client) => audit(client, tenantId, memberUserId, 'PROFILE_UPDATED',
      'user', memberUserId, { fields: ['name'] }));
    await call(users.patchTeamByMembershipId as never, {
      params: { membershipId: memberMembershipId }, body: { isActive: false }
    });
    const filters = {
      page: 1, limit: 50, action: '', entityType: '', result: '' as const, actorId: memberUserId,
      search: '', from: '', to: '', group: '' as const, section: '' as never, branchId: ''
    };
    const own = await withTenant(tenantId, (client) => auditRepository.findAuditLogs(
      client, tenantId, filters, '', '', ['INTERNAL', 'ADMIN', 'SECURITY', 'SYSTEM']));
    const row = own.items.find((item: { action: string }) => item.action === 'PROFILE_UPDATED');
    assert.equal(row?.actorName, 'Miembro Auditado');
    const other = await withTenant(otherTenantId, (client) => auditRepository.findAuditLogs(
      client, otherTenantId, { ...filters, actorId: '' }, '', '', ['INTERNAL', 'ADMIN', 'SECURITY', 'SYSTEM']));
    assert.equal(other.items.some((item: { entityId: string }) =>
      [roleX, roleY, memberMembershipId, memberUserId].includes(item.entityId)), false);
  });
});
