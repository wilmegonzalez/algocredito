import assert from 'node:assert/strict';
import test from 'node:test';
import type {Request} from 'express';

// Administrative read model only. No declarations, accounts or monetary operations.
test('configuración: diagnóstico fiscal por campo y recuperación de identidad guardada', {skip: process.env.RUN_POSTGRES_TESTS !== '1'}, async () => {
  assert.equal(process.env.APP_TEST_DISPOSABLE_DATABASE, '1');
  const ownerUrl = process.env.APP_TEST_DATABASE_URL ?? process.env.DATABASE_URL;
  assert.ok(process.env.ACCOUNTS_RUNTIME_DATABASE_URL, 'Requiere runtime separado');
  process.env.DATABASE_URL = process.env.ACCOUNTS_RUNTIME_DATABASE_URL;
  const {default: pg} = await import('pg');
  const admin = new pg.Client({connectionString: ownerUrl}); await admin.connect();
  const {seedCashTenant, fakeRequest, withBranch} = await import('./helpers/cash-fixture.js');
  const {purgeTenant} = await import('./helpers/purge-tenant.js');
  const {pool} = await import('../src/core/database/database.js');
  const {enablementOverview} = await import('../src/modules/accounts/account-enablement.service.js');
  const f = await seedCashTenant(admin, {label: 'Administrative presentation'});
  try {
    const read = () => withBranch(f, () => enablementOverview(fakeRequest(f, f.ownerId, {role: 'OWNER', permissions: ['*']}) as unknown as Request));
    const before = await read();
    assert.ok(before.institution.identityIssues.some((message: string) => message.includes('razón social')));
    assert.ok(before.institution.identityIssues.some((message: string) => message.includes('RNC')));
    assert.equal(before.canManage, true);
    assert.notEqual(before.institution.identityStatus, 'VALID');
    // Existing identity constraints remain authoritative; this is a valid synthetic institution.
    await admin.query(`UPDATE organizations SET legal_name='Institución sintética',entity_type='COMPANY',tax_id_type='RNC',tax_id='130862346' WHERE id=$1`, [f.tenantId]);
    const updated = await read();
    assert.deepEqual(updated.institution.identityIssues, []);
    assert.equal(updated.institution.identityStatus, 'VALID');
    assert.equal(updated.institution.legalName, 'Institución sintética');
    assert.notEqual(updated.identityFingerprint, before.identityFingerprint);
    // Empresa válida con identidad vinculada a la facturación: sigue siendo válida y consta como bloqueada.
    await admin.query(`UPDATE organizations SET identity_declared_at=coalesce(identity_declared_at,now()) WHERE id=$1`, [f.tenantId]);
    await admin.query(`INSERT INTO subscriptions (tenant_id,plan_id,status,trial_ends_at) SELECT $1,id,'ACTIVE',now()+interval '14 days' FROM plans WHERE code='ESSENTIAL'`, [f.tenantId]);
    const locked = await read();
    assert.equal(locked.institution.identityLocked, true);
    assert.equal(locked.institution.identityStatus, 'VALID');
    // Suscriptor persona física con identidad vinculada: nunca se propone cambiar su tipo ni un RNC.
    await admin.query(`UPDATE organizations SET legal_name='Persona titular',entity_type='PERSON',tax_id_type='CEDULA',tax_id='00113918205' WHERE id=$1`, [f.tenantId]);
    const person = await read();
    assert.equal(person.institution.identityStatus, 'SUBSCRIBER_IS_PERSON');
    assert.deepEqual(person.institution.identityProblems.map((p: {editable: boolean}) => p.editable), [false]);
    assert.equal((await admin.query('SELECT count(*) FROM account_type_declarations WHERE tenant_id=$1', [f.tenantId])).rows[0].count, '0');
  } finally {
    await purgeTenant(admin, f.tenantId);
    await admin.query('DELETE FROM users WHERE id=ANY($1::uuid[])', [[f.ownerId, f.officerId, f.cashierId]]);
    await pool.end(); await admin.end();
  }
});
