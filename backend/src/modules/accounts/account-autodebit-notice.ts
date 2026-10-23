import type { PoolClient } from 'pg';

/**
 * Aviso de débito automático para la pantalla de cobro (cierre 2H, hallazgo 2H-02).
 *
 * Quien registra un pago manual debe saber que el préstamo tiene un mandato vigente:
 * el worker puede estar cobrando la misma cuota. Solo se informa lo necesario para
 * revisar los pagos recientes —si hay un mandato activo, si queda un cobro programado
 * o en reintento y la fecha del último débito— sin número de cuenta, saldo ni datos
 * de otras personas. El préstamo ya se resolvió con el alcance de quien consulta
 * (empresa por RLS, cartera y sucursal); no bloquea el pago manual.
 */
export interface LoanAutoDebitNotice {
  active: boolean;
  /** Un cobro programado o en reintento con fecha de hoy o anterior: puede ejecutarse en cualquier momento. */
  pendingExecution: boolean;
  /** Fecha operativa del último débito automático cobrado y no revertido. */
  lastChargedOn: string | null;
}

export async function loanAutoDebitNotice(client: PoolClient, tenantId: string, loanId: string,
  operationalDate: string): Promise<LoanAutoDebitNotice> {
  const result = await client.query<{ active: boolean; pending: boolean; last_charged_on: string | null }>(
    `SELECT EXISTS (SELECT 1 FROM customer_account_autodebit_mandates m
                     WHERE m.tenant_id = $1 AND m.loan_id = $2 AND m.status = 'ACTIVE') AS active,
            EXISTS (SELECT 1 FROM customer_account_autodebit_executions e
                     JOIN customer_account_autodebit_mandates m ON m.tenant_id = e.tenant_id AND m.id = e.mandate_id
                    WHERE e.tenant_id = $1 AND e.loan_id = $2 AND m.status = 'ACTIVE'
                      AND e.status IN ('SCHEDULED','RETRY_PENDING') AND e.scheduled_for <= $3::date) AS pending,
            (SELECT max(r.operational_date)::text FROM customer_account_loan_payments r
              WHERE r.tenant_id = $1 AND r.loan_id = $2 AND r.origin = 'AUTO_DEBIT' AND r.status = 'EXECUTED') AS last_charged_on`,
    [tenantId, loanId, operationalDate]);
  const row = result.rows[0]!;
  return { active: row.active, pendingExecution: row.active && row.pending, lastChargedOn: row.last_charged_on };
}
