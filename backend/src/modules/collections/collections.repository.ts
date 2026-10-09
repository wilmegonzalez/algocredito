import { repository } from '../../core/database/repository.js';

export const collectionsRepository = repository;

/** Predicado de lectura de la cartera vencida: cuotas activas con saldo vencido.
 * No calcula deuda ni mora; consume los importes persistidos por el core.
 * Alias/expresión son constantes del servidor, nunca texto de la petición.
 */
export function overdueInstallmentExistsSql(loanAlias: string, operationalDateSql: string): string {
  return `EXISTS (
    SELECT 1 FROM installments installment
    WHERE installment.tenant_id = ${loanAlias}.tenant_id
      AND installment.loan_id = ${loanAlias}.id
      AND installment.is_active = true
      AND installment.status <> 'PAID'
      AND installment.total_amount > installment.paid_amount
      AND installment.due_date < ${operationalDateSql}
  )`;
}
