import assert from 'node:assert/strict';

/** Real expired subscription, only in disposable fixtures; preserves financial assertions. */
export async function expiredAccountSubscription(query: (sql: string, values: unknown[]) => Promise<{rows: any[]}>, tenantId: string) {
  assert.equal(process.env.APP_TEST_DISPOSABLE_DATABASE, '1');
  const originals=(await query('SELECT id,status,trial_ends_at FROM subscriptions WHERE tenant_id=$1',[tenantId])).rows;
  assert.ok(originals.length>0);
  await query("UPDATE subscriptions SET status='EXPIRED',trial_ends_at=now()-interval '1 day' WHERE tenant_id=$1",[tenantId]);
  return async () => {
    for(const row of originals) await query('UPDATE subscriptions SET status=$3,trial_ends_at=$4 WHERE tenant_id=$1 AND id=$2',
      [tenantId,row.id,row.status,row.trial_ends_at]);
  };
}
