import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import type { Request, Response } from 'express';
import type { PoolClient } from 'pg';
import { repository } from '../src/core/database/repository.js';
import { externalInterestPreparation } from '../src/modules/accounts/external-interest-preparation.js';
import { seedCashTenant } from './helpers/cash-fixture.js';

function call(config: { mode: 'ALL' | 'BRANCH'; operation: 'list' | 'propose'; body?: object }) {
  const req = {
    auth: { tenantId: randomUUID(), userId: randomUUID() },
    branchContext: { mode: config.mode, canViewAll: config.mode === 'ALL' },
    params: {}, body: config.body
  } as unknown as Request;
  return new Promise((resolve, reject) => {
    const res = { setHeader() {}, json: resolve } as unknown as Response;
    void externalInterestPreparation('POLICY', config.operation)(req, res, reject);
  });
}

test('224 is fail closed before installation and institutional configuration requires full scope', async t => {
  const query = t.mock.fn(async () => ({ rows: [{ installed: false }] }));
  t.mock.method(repository, 'withTenant', async (_tenant: string, work: (db: PoolClient) => Promise<unknown>) =>
    work({ query } as unknown as PoolClient));
  assert.deepEqual(await call({ mode: 'ALL', operation: 'list' }), { available: false, selected: null, rows: [] });
  await assert.rejects(call({ mode: 'ALL', operation: 'propose' }), { status: 409 });
  await assert.rejects(call({ mode: 'BRANCH', operation: 'list' }), { status: 403 });
  assert.equal(query.mock.callCount(), 2);
});

test('PostgreSQL 224 enforces independent approval, tenant isolation and immutable proposals', {
  skip: process.env.EXTERNAL_INTEREST_224_TEST !== '1'
}, async () => {
  assert.equal(process.env.APP_TEST_DISPOSABLE_DATABASE, '1');
  const { Pool } = await import('pg');
  assert.ok(process.env.APP_TEST_DATABASE_URL);
  const pool = new Pool({ connectionString: process.env.APP_TEST_DATABASE_URL });
  const db = await pool.connect();
  try {
    const f = await seedCashTenant(db,{label:'External224'});
    const second = await seedCashTenant(db,{label:'Isolation224'});
    await db.query("SELECT set_config('app.tenant_id',$1,false),set_config('app.external_interest_actor',$2,false)",
      [f.tenantId,f.ownerId]);
    await db.query(`UPDATE roles SET permissions=ARRAY['accounts.view','accounts.interest.approve','branches.view-all']
      WHERE tenant_id=$1 AND id=(SELECT role_id FROM memberships WHERE tenant_id=$1 AND user_id=$2)`,
    [f.tenantId,f.officerId]);
    const id = randomUUID();
    await db.query(`INSERT INTO external_interest_preparations_224 (tenant_id,id,kind,enabled,reason,prepared_by)
      VALUES ($1,$2,'POLICY',true,'Política sintética',$3)`, [f.tenantId,id,f.ownerId]);
    const decide = (actor: string) => db.query(`UPDATE external_interest_preparations_224
      SET status='APPROVED',decided_by=$3,decision_reason='Decisión sintética' WHERE tenant_id=$1 AND id=$2`, [f.tenantId,id,actor]);
    await assert.rejects(decide(f.ownerId), { code: '23514' });
    await db.query("SELECT set_config('app.external_interest_actor',$1,false)", [f.cashierId]);
    await assert.rejects(decide(f.cashierId), /INTEREST_PREPARATION_FORBIDDEN/);
    await db.query("SELECT set_config('app.external_interest_actor',$1,false)", [f.officerId]);
    assert.equal((await decide(f.officerId)).rowCount,1);
    await assert.rejects(db.query('UPDATE external_interest_preparations_224 SET enabled=false WHERE id=$1', [id]),
      /INTEREST_PREPARATION_INVALID/);
    await db.query("SELECT set_config('app.tenant_id',$1,false)", [second.tenantId]);
    assert.equal((await db.query('SELECT id FROM external_interest_preparations_224 WHERE id=$1', [id])).rowCount,0);
  } finally {
    db.release();
    await pool.end();
  }
});
