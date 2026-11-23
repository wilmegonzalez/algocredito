/**
 * Excepciones de conciliación para el E2E (solo con RECONCILIATION_UI_E2E=1).
 *
 * Un préstamo sintético desembolsado por el servicio real, dos cobros iguales
 * registrados por el handler real de pagos (un posible duplicado) y una
 * excepción ligada al primero. El recorrido de la interfaz hace el resto.
 */
import { randomUUID } from 'node:crypto';
import type { Request, Response } from 'express';
import { withTenant } from '../../src/core/database/database.js';
import { runWithBranchContext } from '../../src/core/database/branch-request-context.js';
import { seedAccountsUiLoan } from './accounts-e2e-seed.js';

export async function seedReconciliationUi(tenantId: string, ownerId: string) {
  const { postPayments } = await import('../../src/modules/payments/payment-registration.service.js');
  const clientId = randomUUID();
  const main = await withTenant(tenantId, async (sql) => {
    const branch = (await sql.query<{ id: string; code: string; name: string }>(
      'SELECT id, code, name FROM branches WHERE tenant_id=$1 AND is_main', [tenantId])).rows[0]!;
    // Plan sintético LOCAL_LEGACY con conciliación (la prueba no la incluye).
    // Sin proveedor, vínculo ni cobros.
    await sql.query(`UPDATE subscriptions SET plan_id=(SELECT id FROM plans WHERE code='ADVANCED'),
      status='ACTIVE', trial_ends_at=NULL, current_period_ends_at=now()+interval '1 month'
      WHERE tenant_id=$1`, [tenantId]);
    // Política sintética del harness, como en el seed de Cuentas.
    const policyId = randomUUID();
    await sql.query(`INSERT INTO tenant_policy_versions(id,tenant_id,version,config,config_hash,change_reason)
      SELECT $1,$2,coalesce(max(version),0)+1,'{}'::jsonb,$3,'Política sintética del harness' FROM tenant_policy_versions WHERE tenant_id=$2`,
    [policyId, tenantId, '0'.repeat(64)]);
    await sql.query('UPDATE organizations SET current_policy_version_id=coalesce(current_policy_version_id,$2) WHERE id=$1', [tenantId, policyId]);
    await sql.query(
      `INSERT INTO clients (id, tenant_id, first_name, last_name, phone, created_by, reviewed_by, reviewed_at,
         approval_status, status, policy_version_id, policy_snapshot, origin_branch_id, servicing_branch_id)
       SELECT $1, $2, 'Conciliación', 'Sintética', '8095550100', $3, $3, now(), 'APPROVED', 'ACTIVE',
              current_policy_version_id, '{}', $4, $4 FROM organizations WHERE id = $2`,
      [clientId, tenantId, ownerId, branch.id]);
    return branch;
  });
  const loan = await seedAccountsUiLoan(tenantId, ownerId, clientId);
  const payments: string[] = [];
  for (let index = 0; index < 2; index += 1) {
    const key = randomUUID();
    const request = {
      auth: { tenantId, userId: ownerId, role: 'OWNER', roleCode: 'OWNER', permissions: ['*'] },
      body: {
        loanId: loan.loanId, amount: 100, paymentDate: new Date().toISOString(), method: 'TRANSFER',
        paymentType: 'INSTALLMENT', collectorIsRecorder: true, reference: 'TRX-E2E-DUP', idempotencyKey: key
      },
      params: {}, query: {}, headers: {},
      branchContext: { mode: 'BRANCH', branchId: main.id, canViewAll: true, allowedBranchIds: [main.id],
        branches: [{ id: main.id, code: main.code, name: main.name, isMain: true, isPrimary: true }] },
      get: (name: string) => name.toLowerCase() === 'idempotency-key' ? key : undefined
    } as unknown as Request;
    let failure: unknown; let status = 200; let body: any;
    const response = {
      status(value: number) { status = value; return this; },
      json(value: unknown) { body = value; return this; }
    } as unknown as Response;
    await runWithBranchContext({ mode: 'BRANCH', branchId: main.id, canViewAll: true, allowedBranchIds: [main.id],
      branches: [{ id: main.id, code: main.code, name: main.name, isMain: true, isPrimary: true }] },
    () => postPayments(request, response, (error) => { failure = error; }));
    if (failure || status >= 300) throw new Error(`Cobro del harness rechazado (${status}): ${String(failure)}`);
    payments.push(body.id ?? body.payment?.id);
  }
  const findingId = await withTenant(tenantId, async (sql) => (await sql.query<{ id: string }>(
    `INSERT INTO financial_reconciliation_findings (tenant_id, branch_id, client_id, loan_id, payment_id, finding_type,
       severity, expected_amount, found_amount, difference_amount, detail, operational_date, fingerprint)
     VALUES ($1,$2,$3,$4,$5,'ALLOCATION_SUM_MISMATCH','CRITICAL',100,90,-10,'{}'::jsonb,CURRENT_DATE,$6) RETURNING id`,
    [tenantId, main.id, clientId, loan.loanId, payments[0], `e2e-${randomUUID()}`])).rows[0]!.id);
  return { loanId: loan.loanId, loanNumber: loan.loanNumber, findingId, paymentIds: payments };
}
