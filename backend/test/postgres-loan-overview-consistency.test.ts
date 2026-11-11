import assert from 'node:assert/strict';
import test from 'node:test';
import pg from 'pg';
import { randomUUID } from 'node:crypto';
import type { Request, Response, RequestHandler } from 'express';
import type { SessionUser } from '../src/shared/types.js';
import { pool, withTenant } from '../src/core/database/database.js';
import { seedCashTenant, fakeRequest, withBranch, type CashFixture } from './helpers/cash-fixture.js';
import { currentTenantPolicy } from '../src/core/policies/tenant-policy.service.js';
import { getLoansById, postLoanDisbursement } from '../src/modules/loans/loans.service.js';
import { generateSchedule } from '../src/modules/loans/amortization.service.js';
import { postPayments } from '../src/modules/payments/payment-registration.service.js';
import { postPaymentVoid } from '../src/modules/payments/payment-void.service.js';
import { moneyToMinor, minorToMoneyText } from '../src/shared/money.js';

/**
 * La ficha del préstamo enseña dos cifras de saldo de fuentes distintas: `balance` (total pagadero menos lo pagado
 * al calendario, en el servidor) y la suma de lo pendiente de cada cuota, que la franja de resumen agrega en el
 * navegador (cuotas no pagadas, `remainingAmount`). Esta prueba no cambia ninguna fórmula: comprueba, con cobros
 * reales, que ambas coinciden tras cada operación que mueve el calendario. Si no coinciden, la pantalla se
 * contradice y hay que saber por qué antes de presentar las dos.
 */
type TestRequest = Request & { auth: Pick<SessionUser, 'tenantId' | 'userId' | 'role' | 'permissions'> };
interface Detail { balance: number; amountPaid: number; installments: Array<{ status: string; remainingAmount: number }> }

test('PostgreSQL: el saldo del préstamo y la suma de sus cuotas pendientes coinciden tras cada cobro', {
  skip: process.env.RUN_POSTGRES_TESTS !== '1'
}, async (t) => {
  const admin = process.env.SECURITY_SWEEP_ADMIN_URL ?? process.env.DASHBOARD_TEST_ADMIN_URL;
  const adminPool = admin ? new pg.Pool({ connectionString: admin }) : pool;
  t.after(async () => { await pool.end(); if (adminPool !== pool) await adminPool.end(); });
  const c = await adminPool.connect();
  let f: CashFixture;
  try {
    f = await seedCashTenant(c, { label: 'OverviewConsistency' });
    await currentTenantPolicy(c, f.tenantId);
    await c.query(`INSERT INTO subscriptions(tenant_id,plan_id,status,trial_ends_at)
      SELECT $1,id,'TRIALING',now()+interval '14 days' FROM plans WHERE code='ESSENTIAL'`, [f.tenantId]);
    await c.query(`UPDATE organizations SET require_identity_document_for_disbursement=false,
      require_signed_contract_for_disbursement=false,require_signed_contract_copy_for_disbursement=false WHERE id=$1`, [f.tenantId]);
  } finally { c.release(); }

  const q = (sql: string, values: unknown[] = []) => withBranch(f, () => withTenant(f.tenantId, (k) => k.query(sql, values)));
  const req = (body: unknown = {}, params: Record<string, string> = {}, key?: string) => {
    const r = fakeRequest(f, f.ownerId, { role: 'OWNER', permissions: ['*'], body, params }) as TestRequest;
    r.query = {}; r.headers = {};
    r.get = ((name: string) => name.toLowerCase() === 'idempotency-key' ? key : undefined) as Request['get'];
    return r;
  };
  async function invoke<T>(handler: RequestHandler, r: Request): Promise<T> {
    let body: T | undefined; let error: unknown; let status = 200;
    await withBranch(f, async () => {
      await handler(r, { status(value: number) { status = value; return this; }, json(value: T) { body = value; return this; } } as Response, (e) => { error = e; });
    });
    if (error) throw error;
    assert.ok(body); assert.ok(status < 300, JSON.stringify(body)); return body;
  }
  const today = (await q(`SELECT (now() AT TIME ZONE timezone)::date::text AS day FROM organizations WHERE id=$1`, [f.tenantId])).rows[0].day as string;
  const firstDate = (await q(`SELECT ($1::date+35)::text AS day`, [today])).rows[0].day as string;

  async function loan(principal = 100000, rate = 12) {
    const customer = randomUUID(); const id = randomUUID();
    await q(`INSERT INTO clients(id,tenant_id,first_name,last_name,phone,created_by,reviewed_by,reviewed_at,
      approval_status,status,policy_version_id,policy_snapshot,origin_branch_id,servicing_branch_id)
      VALUES($1,$2,'Synthetic','Overview','8095550100',$3,$3,now(),'APPROVED','ACTIVE',$4,'{}',$5,$5)`,
    [customer, f.tenantId, f.ownerId, f.policyVersionId, f.branchId]);
    const schedule = generateSchedule({ principal, annualRate: rate, installments: 4, frequency: 'MONTHLY', firstPaymentDate: firstDate });
    const total = schedule.reduce((v, i) => v + moneyToMinor(i.totalAmount), 0n);
    const interest = schedule.reduce((v, i) => v + moneyToMinor(i.interestAmount), 0n);
    await q(`INSERT INTO loans(id,tenant_id,client_id,loan_number,principal,currency,annual_interest_rate,
      installment_count,frequency,planned_first_payment_date,total_interest,total_payable,status,created_by,
      approved_by,approved_at,policy_version_id,policy_snapshot,origin_branch_id,servicing_branch_id)
      VALUES($1,$2,$3,$4,$5,'DOP',$6,4,'MONTHLY',$7,$8,$9,'READY_FOR_DISBURSEMENT',$10,$10,now(),$11,'{}',$12,$12)`,
    [id, f.tenantId, customer, `OV-${id.slice(0, 20)}`, principal, rate, firstDate, minorToMoneyText(interest),
      minorToMoneyText(total), f.ownerId, f.policyVersionId, f.branchId]);
    await invoke(postLoanDisbursement, req({ expectedLoanId: id, method: 'TRANSFER', reason: 'Overview consistency' }, { id }, randomUUID()));
    return id;
  }
  const pay = (id: string, amount: number, extra: Record<string, unknown> = {}) => invoke<{ id: string }>(postPayments, req({
    loanId: id, amount, method: 'TRANSFER', reference: 'OV-BANK', paymentType: 'INSTALLMENT', collectorIsRecorder: true,
    idempotencyKey: randomUUID(), ...extra
  }));
  /** Lo que enseñan las dos cifras de la ficha, en centavos. */
  async function screen(id: string) {
    const detail = await invoke<Detail>(getLoansById, req({}, { id }));
    const outstanding = detail.installments.filter((i) => i.status !== 'PAID')
      .reduce((sum, i) => sum + moneyToMinor(String(i.remainingAmount)), 0n);
    return { balance: moneyToMinor(String(detail.balance)), outstanding };
  }
  const same = async (label: string, id: string) => {
    const s = await screen(id);
    assert.equal(s.outstanding, s.balance, `${label}: Σ cuotas pendientes ${s.outstanding} ≠ saldo ${s.balance}`);
    return s;
  };

  await t.test('recién desembolsado', async () => { await same('desembolsado', await loan()); });
  await t.test('cuota completa, cobro parcial y su anulación', async () => {
    const id = await loan();
    const first = (await q('SELECT total_amount::float AS n FROM installments WHERE loan_id=$1 AND is_active ORDER BY installment_number LIMIT 1', [id])).rows[0].n as number;
    await pay(id, first); await same('cuota completa', id);
    const partial = await pay(id, 1234.56); await same('parcial', id);
    await invoke(postPaymentVoid, req({ reason: 'Overview consistency void' }, { id: partial.id })); await same('anulación', id);
  });
  for (const principalStrategy of ['REDUCE_TERM', 'REDUCE_PAYMENT']) {
    await t.test(`abono a capital ${principalStrategy}`, async () => {
      const id = await loan(); await pay(id, 25000, { paymentType: 'PRINCIPAL', principalStrategy });
      await same(principalStrategy, id);
    });
  }
  await t.test('liquidado por completo', async () => {
    const id = await loan(100000, 0); await pay(id, 100000);
    const s = await same('liquidado', id);
    assert.equal(s.balance, 0n);
  });
});
