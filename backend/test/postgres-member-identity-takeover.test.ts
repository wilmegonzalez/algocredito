import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { purgeTenant } from './helpers/purge-tenant.js';

/*
 * Auditoría de seguridad 2026-10-31: la identidad de acceso es global. El
 * administrador de una empresa no cambia el correo, el usuario ni la contraseña
 * de una persona que pertenece (aunque esté desactivada) a otra empresa: lo que
 * controle el nuevo correo controlaría también esa otra cuenta. Un cambio de
 * correo legítimo invalida los enlaces de recuperación vivos y queda señalado
 * (MEMBER_LOGIN_IDENTITY_CHANGED) para el enfriamiento de la plataforma.
 */
const enabled = process.env.RUN_POSTGRES_TESTS === '1';

test('PostgreSQL: cambio de identidad de acceso sin toma de cuentas entre empresas', { skip: !enabled }, async (t) => {
  const { pool, withTenant } = await import('../src/core/database/database.js');
  const users = await import('../src/modules/users/users.service.js');
  const recovery = await import('../src/modules/auth/password-recovery.service.js');

  const tenantA = randomUUID(); const tenantB = randomUUID();
  const ownerA = randomUUID(); const shared = randomUUID(); const single = randomUUID();
  const suffix = randomUUID().slice(0, 8);
  let ownerMembership = ''; let sharedMembership = ''; let singleMembership = '';

  const setup = await pool.connect();
  try {
    await setup.query(`INSERT INTO users (id, name, username, email, password_hash) VALUES
      ($1,'Propietaria A',$2,$3,'integration-test'),($4,'Persona compartida',$5,$6,'integration-test'),($7,'Persona única',$8,$9,'integration-test')`,
    [ownerA, `owner-${suffix}`, `owner-${suffix}@example.test`, shared, `shared-${suffix}`, `shared-${suffix}@example.test`,
      single, `single-${suffix}`, `single-${suffix}@example.test`]);
    for (const [tenant, slug] of [[tenantA, 'a'], [tenantB, 'b']] as const) {
      await setup.query(`INSERT INTO organizations (id, name, slug, currency, timezone) VALUES ($1,'Identidad',$2,'DOP','America/Santo_Domingo')`,
        [tenant, `identity-${slug}-${suffix}`]);
      await setup.query(`SELECT set_config('app.tenant_id', $1, false)`, [tenant]);
      const ownerRole = randomUUID();
      await setup.query(`INSERT INTO roles (id, tenant_id, code, name, permissions, is_system, is_owner)
        VALUES ($1,$2,'OWNER','Propietario',ARRAY['*']::text[],true,true)`, [ownerRole, tenant]);
      const viewer = (await setup.query(`INSERT INTO roles (tenant_id, code, name, permissions, is_system, is_owner)
        VALUES ($1,'CONSULTA','Consulta',ARRAY['clients.view']::text[],false,false) RETURNING id`, [tenant])).rows[0].id;
      if (tenant === tenantA) {
        ownerMembership = (await setup.query(`INSERT INTO memberships (tenant_id,user_id,role,role_id) VALUES ($1,$2,'OWNER',$3) RETURNING id`,
          [tenant, ownerA, ownerRole])).rows[0].id;
        sharedMembership = (await setup.query(`INSERT INTO memberships (tenant_id,user_id,role,role_id) VALUES ($1,$2,'CUSTOM',$3) RETURNING id`,
          [tenant, shared, viewer])).rows[0].id;
        singleMembership = (await setup.query(`INSERT INTO memberships (tenant_id,user_id,role,role_id) VALUES ($1,$2,'CUSTOM',$3) RETURNING id`,
          [tenant, single, viewer])).rows[0].id;
      } else {
        // La membresía de la otra empresa está desactivada: puede reactivarse después.
        await setup.query(`INSERT INTO memberships (tenant_id,user_id,role,role_id,is_active) VALUES ($1,$2,'CUSTOM',$3,false)`,
          [tenant, shared, viewer]);
      }
    }
  } finally { setup.release(); }

  t.after(async () => {
    const cleanup = await pool.connect();
    try {
      for (const tenant of [tenantA, tenantB]) await purgeTenant(cleanup, tenant);
      await cleanup.query('DELETE FROM password_recovery_tokens WHERE user_id = ANY($1::uuid[])', [[ownerA, shared, single]]).catch(() => undefined);
      await cleanup.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [[ownerA, shared, single]]).catch(() => undefined);
    } finally { cleanup.release(); await pool.end(); }
  });

  async function call(handler: (req: never, res: never, next: never) => unknown, params: Record<string, string>, body: unknown) {
    let status = 200; let response: unknown; let failure: unknown;
    const req = { auth: { tenantId: tenantA, userId: ownerA, membershipId: ownerMembership, role: 'OWNER', roleCode: 'OWNER', permissions: ['*'] },
      params, body, query: {}, headers: {}, get: () => undefined };
    const res = { status(code: number) { status = code; return res; }, json(value: unknown) { response = value; return res; },
      send(value: unknown) { response = value; return res; }, end() { return res; } };
    await handler(req as never, res as never, ((error: unknown) => { failure = error; }) as never);
    if (failure) throw failure;
    return { status, body: response };
  }
  const userRow = (id: string) => pool.query('SELECT email, username, password_hash FROM users WHERE id=$1', [id]).then((r) => r.rows[0]);
  const liveToken = async (userId: string) => {
    const client = await pool.connect();
    try { await client.query('BEGIN'); const issued = await recovery.issueRecoveryToken(client as never, { userId, initiatedBy: 'SELF' }); await client.query('COMMIT'); return issued.tokenId; }
    finally { client.release(); }
  };
  const identityAudits = (membershipId: string) => withTenant(tenantA, async (client) => (await client.query(
    `SELECT metadata FROM audit_logs WHERE tenant_id=$1 AND action='MEMBER_LOGIN_IDENTITY_CHANGED' AND entity_id=$2`, [tenantA, membershipId])).rows);

  await t.test('una membresía desactivada en otra empresa impide cambiar correo, usuario o contraseña', async () => {
    const before = await userRow(shared);
    for (const body of [{ email: `atacante-${suffix}@example.test` }, { username: `atacante-${suffix}` }]) {
      const result = await call(users.patchTeamByMembershipId as never, { membershipId: sharedMembership }, body);
      assert.equal(result.status, 409, JSON.stringify(result.body));
    }
    const reset = await call(users.postTeamByMembershipIdResetPassword as never, { membershipId: sharedMembership },
      { temporaryPassword: 'Temporal-Segura-2026!xY', requirePasswordChange: true });
    assert.equal(reset.status, 409, JSON.stringify(reset.body));
    assert.deepEqual(await userRow(shared), before, 'la identidad global queda intacta');
    assert.equal((await identityAudits(sharedMembership)).length, 0);
  });

  await t.test('un cambio legítimo de correo invalida enlaces vivos y deja la marca de enfriamiento', async () => {
    const tokenId = await liveToken(single);
    const changed = await call(users.patchTeamByMembershipId as never, { membershipId: singleMembership }, { email: `nuevo-${suffix}@example.test` });
    assert.equal(changed.status, 200, JSON.stringify(changed.body));
    const token = (await pool.query('SELECT invalidated_reason FROM password_recovery_tokens WHERE id=$1', [tokenId])).rows[0];
    assert.equal(token.invalidated_reason, 'LOGIN_IDENTITY_CHANGED');
    const [event, ...rest] = await identityAudits(singleMembership);
    assert.equal(rest.length, 0);
    assert.deepEqual(event!.metadata, { emailChanged: true, usernameChanged: false });
    assert.doesNotMatch(JSON.stringify(event!.metadata), /@/, 'la marca no repite correos');
  });

  await t.test('un cambio que no toca la identidad no invalida enlaces ni marca enfriamiento', async () => {
    const tokenId = await liveToken(single);
    const changed = await call(users.patchTeamByMembershipId as never, { membershipId: singleMembership }, { firstName: 'Persona', lastName: 'Renombrada' });
    assert.equal(changed.status, 200, JSON.stringify(changed.body));
    assert.equal((await pool.query('SELECT invalidated_at FROM password_recovery_tokens WHERE id=$1', [tokenId])).rows[0].invalidated_at, null);
    assert.equal((await identityAudits(singleMembership)).length, 1);
  });
});
