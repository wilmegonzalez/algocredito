import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { Request } from 'express';
import { fakeRequest, seedCashTenant, withBranch } from './helpers/cash-fixture.js';

test('R2.4-D conserva la evidencia sin asientos y serializa reintentos, duplicados y períodos', {
  skip: process.env.RUN_POSTGRES_TESTS !== '1' || process.env.BANK_STATEMENT_221_TEST !== '1'
}, async t => {
  assert.equal(process.env.APP_TEST_DISPOSABLE_DATABASE, '1');
  const { pool, withTenant } = await import('../src/core/database/database.js');
  const { importIntegralStatement, listIntegralStatements } = await import('../src/modules/accounting/integral-bank-statement.service.js');
  t.after(() => pool.end());
  const conn = await pool.connect();
  let sameTenant: Awaited<ReturnType<typeof seedCashTenant>>, otherTenant: typeof sameTenant;
  try {
    sameTenant = await seedCashTenant(conn, { label: 'Banco 221' });
    otherTenant = await seedCashTenant(conn, { label: 'Aislamiento 221' });
  } finally { conn.release(); }
  const tenant = sameTenant.tenantId;
  const inTenant = <T>(task: Parameters<typeof withTenant<T>>[1]) =>
    withBranch(sameTenant, () => withTenant(tenant, task));
  const bankId = await inTenant(async c => {
    const { rows } = await c.query(`
      INSERT INTO accounting_bank_accounts(tenant_id,branch_id,name,currency,gl_account_id,created_by)
      SELECT $1,$2,'Banco sintético 221','DOP',id,$3
      FROM accounting_chart_of_accounts WHERE tenant_id=$1 AND account_type='ASSET'
        AND allows_posting AND is_active ORDER BY code LIMIT 1 RETURNING id`,
    [tenant, sameTenant.branchId, sameTenant.ownerId]);
    assert.ok(rows[0]);
    return rows[0].id as string;
  });
  const request = (body: unknown) => fakeRequest(sameTenant, sameTenant.ownerId, {
    role: 'OWNER', permissions: ['*'], body
  }) as Request;
  const counts = () => inTenant(c => c.query(`SELECT
    (SELECT count(*) FROM accounting_journal_entries WHERE tenant_id=$1) AS entries,
    (SELECT count(*) FROM cash_movements WHERE tenant_id=$1) AS cash,
    (SELECT count(*) FROM customer_account_bank_deposits WHERE tenant_id=$1) AS deposits`, [tenant]));
  const original = (await counts()).rows[0];
  const input = {
    bankAccountId: bankId, from: '2024-11-01', to: '2024-11-30', opening: '10.00', closing: '15.00',
    delimiter: ';', columns: { transactionId: 'i', date: 'd', currency: 'c', reference: 'r', debit: 'out', credit: 'in' },
    csv: 'i;d;c;r;out;in\nTRF1;2024-11-01;DOP;REF1;;6.00\nFEE2;2024-11-02;DOP;REF2;1.00;'
  };
  const submit = (body: unknown) => withBranch(sameTenant, () => importIntegralStatement(request(body)));
  const results = await Promise.all([submit(input), submit(input)]);
  assert.equal(results[0].id, results[1].id);
  assert.deepEqual(results.map(r => r.replayed).sort(), [false, true]);
  await assert.rejects(submit({ ...input, csv: input.csv.replace('REF1', 'CAMBIO') }), { code: 'STATEMENT_TRANSACTION_EXISTS' });
  await assert.rejects(submit({ ...input, csv: input.csv.replace('TRF1', 'TRF3').replace('FEE2', 'FEE4') }), { code: 'STATEMENT_PERIOD_OVERLAP' });
  await assert.rejects(submit({
    ...input, from: '2024-12-01', to: '2024-12-31', opening: '14.00', closing: '15.00',
    csv: 'i;d;c;r;out;in\nX3;2024-12-01;DOP;REF3;;1.00'
  }), { code: 'STATEMENT_PERIOD_BALANCE' });
  assert.deepEqual((await counts()).rows[0], original);
  const { rows: [audit] } = await inTenant(c => c.query(`
    SELECT count(*)::int AS entries FROM audit_logs WHERE tenant_id=$1 AND action='BANK_STATEMENT_IMPORTED'`, [tenant]));
  assert.equal(audit.entries, 1);
  const seen = await withBranch(sameTenant, () => listIntegralStatements({ ...request({}), query: { bankAccountId: bankId } } as Request));
  assert.equal(seen.statements[0]?.id, results[0].id);
  await assert.rejects(withBranch(otherTenant, () => importIntegralStatement(fakeRequest(otherTenant,
    otherTenant.ownerId, { role: 'OWNER', permissions: ['*'], body: input }))), { status: 404 });
  const crossTenant = await withBranch(otherTenant, () => withTenant(otherTenant.tenantId,
    c => c.query('SELECT import_id FROM bank_statement_details_221 WHERE import_id=$1', [results[0].id])));
  assert.equal(crossTenant.rowCount, 0);
  await assert.rejects(inTenant(c => c.query('DELETE FROM bank_statement_details_221 WHERE tenant_id=$1', [tenant])),
    /permission denied|STATEMENT_EVIDENCE_IMMUTABLE/);
  const { createExpense, createBankReconciliation, matchBankMovement } =
    await import('../src/modules/accounting/operational-accounting.service.js');
  const { getIntegralStatementMatches, proposeIntegralStatementMatch, decideIntegralStatementMatch } =
    await import('../src/modules/accounting/integral-bank-matches.service.js');
  const { rows: [seed] } = await inTenant(c => c.query(`
    SELECT (CURRENT_TIMESTAMP AT TIME ZONE o.timezone)::date::text AS date, a.id AS expense_id, b.gl_account_id
    FROM organizations o JOIN accounting_chart_of_accounts a ON a.tenant_id=o.id AND a.code='5300'
    JOIN accounting_bank_accounts b ON b.tenant_id=o.id AND b.id=$2 WHERE o.id=$1`, [tenant, bankId]));
  const day = seed.date as string;
  for (const amount of ['1.00', '3.00', '7.00', '10.00']) {
    await withBranch(sameTenant, () => createExpense(request({
      branchId: sameTenant.branchId, businessDate: day, currency: 'DOP',
      description: 'Gasto sintético para cruce bancario', expenseAccountId: seed.expense_id,
      paidFromBankAccountId: bankId, baseAmount: amount, idempotencyKey: randomUUID()
    })));
  }
  const { rows } = await inTenant(c => c.query(`
    SELECT l.id,e.entry_number::text AS reference,l.credit::text AS credit
    FROM accounting_journal_lines l JOIN accounting_journal_entries e
      ON e.tenant_id=l.tenant_id AND e.id=l.entry_id
    WHERE l.tenant_id=$1 AND l.account_id=$2 AND e.operational_date=$3 ORDER BY l.credit`,
  [tenant, seed.gl_account_id, day]));
  assert.equal(rows.length, 4);
  const [one, three, seven, ten] = rows;
  const statement = await submit({
    ...input, from: day, to: day, opening: '0.00', closing: '-21.00',
    csv: ['i;d;c;r;out;in', `AUTO1;${day};DOP;${one.reference};1.00;`,
      `M10;${day};DOP;GRUPO MAYOR;10.00;`,
      `M4;${day};DOP;GRUPO BANCO;4.00;`, `M6;${day};DOP;GRUPO BANCO;6.00;`].join('\n')
  });
  const call = <T>(body: unknown, fn: (req: Request) => Promise<T>, actor = sameTenant.ownerId) =>
    withBranch(sameTenant, () => fn(fakeRequest(sameTenant, actor, {
      role: 'OWNER', permissions: ['*'], params: { statementId: statement.id }, body
    })));
  const workBefore = (await counts()).rows[0];
  assert.deepEqual((await call({},getIntegralStatementMatches)).suggestions,
    [{ transactionId: 'AUTO1', ledgerId: one.id }]);
  const proposals = [
    { id: randomUUID(), action: 'AUTO', bankIds: ['AUTO1'], ledgerIds: [one.id], reason: 'Cruce unívoco' },
    { id: randomUUID(), action: 'MANUAL', bankIds: ['M10'], ledgerIds: [three.id,seven.id], reason: 'Uno a muchos' },
    { id: randomUUID(), action: 'MANUAL', bankIds: ['M4','M6'], ledgerIds: [ten.id], reason: 'Muchos a uno' }
  ];
  await assert.rejects(call({ ...proposals[0], action: 'MANUAL', ledgerIds: [three.id] },proposeIntegralStatementMatch),
    /STATEMENT_MATCH_AMOUNT/);
  const both = await Promise.all([
    call(proposals[0],proposeIntegralStatementMatch),call(proposals[0],proposeIntegralStatementMatch)
  ]);
  assert.deepEqual(both.map(result => result.replayed).sort(), [false,true]);
  await assert.rejects(call({ ...proposals[0], id: randomUUID() },proposeIntegralStatementMatch),
    /STATEMENT_MATCH_RESERVED/);
  await Promise.all(proposals.slice(1).map(item => call(item,proposeIntegralStatementMatch)));
  const review = (proposalId: string, action: 'APPROVE' | 'REVERSE') => ({
    id: randomUUID(), proposalId, action, reason: 'Revisión independiente de evidencia'
  });
  await assert.rejects(call(review(proposals[0]!.id,'APPROVE'),decideIntegralStatementMatch), /STATEMENT_MATCH_INDEPENDENT/);
  const checker = sameTenant.officerId;
  await assert.rejects(call(review(proposals[0]!.id,'REVERSE'),decideIntegralStatementMatch,checker),
    /STATEMENT_MATCH_INVALID/);
  const approval = review(proposals[0]!.id,'APPROVE');
  const approvals = await Promise.allSettled([approval, { ...approval, id: randomUUID() }]
    .map(item => call(item,decideIntegralStatementMatch,checker)));
  assert.equal(approvals.filter(result => result.status === 'fulfilled').length, 1);
  const lost = approvals.find(result => result.status === 'rejected');
  assert.equal(lost?.reason.code, 'STATEMENT_MATCH_STATE');
  const winner = approvals.find(result => result.status === 'fulfilled');
  assert.ok(winner);
  assert.equal((await call({ ...approval, id: winner.value.id },decideIntegralStatementMatch,checker)).replayed, true);
  await Promise.all(proposals.slice(1).map(item => call(review(item.id,'APPROVE'),decideIntegralStatementMatch,checker)));
  // El camino 141 tampoco puede consumir una línea reservada por el 221.
  const cut = await withBranch(sameTenant, () => createBankReconciliation(request({
    bankAccountId: bankId, statementDate: day, statementBalance: '-21.00'
  })));
  await assert.rejects(withBranch(sameTenant, () => matchBankMovement({
    ...request({ journalLineId: one.id, bankDate: day, bankReference: 'Duplicada' }),
    params: { reconciliationId: cut.id }
  } as Request)), /STATEMENT_MATCH_RESERVED/);
  const { readBankReconciliationReport } = await import('../src/modules/reports/report-bank-source.js');
  const { detailedReportQuerySchema } = await import('../src/modules/reports/reports.schemas.js');
  const report = () => inTenant(c => readBankReconciliationReport(c, tenant, {
    ...detailedReportQuerySchema.parse({ from: day, to: day }),
    currentUserId: checker, operationalDate: day, assignedOnly: false
  },1,100));
  const approved = (await report()).rows.filter(row => row.source === 'Movimiento de extracto');
  assert.equal(approved.length, 4);
  assert.ok(approved.every(row => row.status === 'Conciliada' && row.matchId));
  await assert.rejects(withBranch(otherTenant, () => getIntegralStatementMatches(fakeRequest(otherTenant,
    otherTenant.ownerId, { role: 'OWNER', permissions: ['*'], params: { statementId: statement.id } }))), { status: 404 });
  const reversal = review(proposals[0]!.id,'REVERSE');
  assert.equal((await call(reversal,decideIntegralStatementMatch,checker)).replayed, false);
  assert.equal((await call(reversal,decideIntegralStatementMatch,checker)).replayed, true);
  const afterReversal = (await report()).rows;
  const reopened = afterReversal.find(row => row.transactionId === 'AUTO1');
  const timeline = afterReversal.filter(row => row.source === 'Historial de conciliación');
  assert.equal(timeline.length, 7);
  assert.ok(timeline.some(row => row.status === 'Revertida' && row.matchId === proposals[0]!.id));
  assert.ok(timeline.every(row => row.amount === null));
  assert.equal(reopened?.status, 'Sin vínculo en extracto');
  assert.equal(reopened?.daysSinceMovement, 0);
  const history = (await call({},getIntegralStatementMatches)).history;
  assert.equal(history.length, 7);
  assert.deepEqual((await counts()).rows[0], workBefore);

});
