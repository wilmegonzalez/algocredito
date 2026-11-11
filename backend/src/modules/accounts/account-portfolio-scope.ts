import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { repository } from '../../core/database/repository.js';
import { assignedPortfolioOnly, authOf } from '../../shared/http/request-helpers.js';
import { CLIENT_IN_PORTFOLIO_SQL } from '../customers/client-scope.js';

/**
 * Cartera asignada en Cuentas.
 *
 * Una cuenta es de la cartera si lo es alguno de sus titulares vigentes. Se decide
 * en la ruta, antes del servicio, para no tocar los servicios que mueven dinero: quien
 * no está limitado a su cartera no ejecuta ninguna consulta adicional. Fuera de alcance
 * responde 404, igual que una cuenta inexistente.
 *
 * Leer y escribir no piden lo mismo. Para ver una transferencia basta una de sus dos
 * cuentas; para decidir sobre ella manda la cuenta de la que sale el dinero: el origen
 * en la transferencia y el destino en su reverso.
 */
export const ACCOUNT_IN_PORTFOLIO_SQL = (account: string, user: string) => `EXISTS (
  SELECT 1 FROM customer_account_parties scope_party
    JOIN clients scope_client ON scope_client.tenant_id = scope_party.tenant_id AND scope_client.id = scope_party.client_id
   WHERE scope_party.tenant_id = ${account}.tenant_id AND scope_party.account_id = ${account}.id
     AND scope_party.valid_until IS NULL AND ${CLIENT_IN_PORTFOLIO_SQL('scope_client', user)})`;

const ACCOUNT = 'SELECT id FROM customer_accounts WHERE tenant_id = $1 AND id = $2';
const WITHDRAWAL = 'SELECT account_id AS id FROM customer_account_withdrawals WHERE tenant_id = $1 AND id = $2';
const LOAN_PAYMENT = 'SELECT account_id AS id FROM customer_account_loan_payments WHERE tenant_id = $1 AND id = $2';
const OPERATION = 'SELECT account_id AS id FROM customer_account_operations WHERE tenant_id = $1 AND id = $2';
const POSTING = 'SELECT account_id AS id FROM customer_account_interest_postings WHERE tenant_id = $1 AND id = $2';
const CLOSING = 'SELECT account_id AS id FROM customer_account_closings WHERE tenant_id = $1 AND id = $2';
const FEE_CHARGE = 'SELECT account_id AS id FROM customer_account_fee_charges WHERE tenant_id = $1 AND id = $2';
const FEE_REFUND = 'SELECT account_id AS id FROM customer_account_fee_refunds WHERE tenant_id = $1 AND id = $2';
const BANK_DEPOSIT = 'SELECT account_id AS id FROM customer_account_bank_deposits WHERE tenant_id = $1 AND id = $2';
const BANK_REVERSAL = 'SELECT account_id AS id FROM customer_account_bank_deposit_reversals WHERE tenant_id = $1 AND id = $2';

/** Cuentas a las que pertenece cada recurso al leerlo. Una transferencia es de sus dos cuentas. */
const READ_OWNERS = {
  accountId: ACCOUNT,
  depositId: 'SELECT account_id AS id FROM customer_account_deposits WHERE tenant_id = $1 AND id = $2',
  withdrawalId: WITHDRAWAL,
  transferId: `SELECT origin_account_id AS id FROM customer_account_transfers WHERE tenant_id = $1 AND id = $2
    UNION SELECT destination_account_id FROM customer_account_transfers WHERE tenant_id = $1 AND id = $2`,
  reversalId: `SELECT origin_account_id AS id FROM customer_account_transfer_reversals WHERE tenant_id = $1 AND id = $2
    UNION SELECT destination_account_id FROM customer_account_transfer_reversals WHERE tenant_id = $1 AND id = $2`,
  loanPaymentId: LOAN_PAYMENT,
  statementId: 'SELECT account_id AS id FROM customer_account_statements WHERE tenant_id = $1 AND id = $2',
  operationId: OPERATION,
  postingId: POSTING,
  closingId: CLOSING,
  chargeId: FEE_CHARGE,
  bankDepositId: BANK_DEPOSIT
} as const;

/** Cuenta de la que sale el dinero en cada escritura, con el parámetro de ruta que la identifica. */
const WRITE_OWNERS = {
  account: { param: 'accountId', sql: ACCOUNT },
  withdrawal: { param: 'withdrawalId', sql: WITHDRAWAL },
  transfer: { param: 'transferId', sql: 'SELECT origin_account_id AS id FROM customer_account_transfers WHERE tenant_id = $1 AND id = $2' },
  transferForReversal: { param: 'transferId', sql: 'SELECT destination_account_id AS id FROM customer_account_transfers WHERE tenant_id = $1 AND id = $2' },
  transferReversal: { param: 'reversalId', sql: 'SELECT destination_account_id AS id FROM customer_account_transfer_reversals WHERE tenant_id = $1 AND id = $2' },
  loanPayment: { param: 'loanPaymentId', sql: LOAN_PAYMENT },
  operation: { param: 'operationId', sql: OPERATION },
  posting: { param: 'postingId', sql: POSTING },
  interestReversal: { param: 'reversalId', sql: 'SELECT account_id AS id FROM customer_account_interest_reversals WHERE tenant_id = $1 AND id = $2' },
  closing: { param: 'closingId', sql: CLOSING },
  feeCharge: { param: 'chargeId', sql: FEE_CHARGE },
  feeRefund: { param: 'refundId', sql: FEE_REFUND },
  bankDeposit: { param: 'bankDepositId', sql: BANK_DEPOSIT },
  bankReversal: { param: 'bankReversalId', sql: BANK_REVERSAL }
} as const;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function portfolioGuard(param: string, owners: string): RequestHandler {
  // El nombre lo comprueban las pruebas que recorren las rutas del router.
  return async function inAccountScope(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const id = String(req.params[param]);
      // Un identificador mal formado sigue su camino: lo rechaza la validación de siempre.
      if (!assignedPortfolioOnly(req) || !UUID.test(id)) {
        next();
        return;
      }
      const auth = authOf(req);
      const visible = await repository.withTenant(auth.tenantId, (client) => client.query(
        `SELECT 1 FROM (${owners}) owner
           JOIN customer_accounts scoped ON scoped.tenant_id = $1 AND scoped.id = owner.id
          WHERE ${ACCOUNT_IN_PORTFOLIO_SQL('scoped', '$3')} LIMIT 1`,
        [auth.tenantId, id, auth.userId]
      ));
      if (!visible.rowCount) {
        res.status(404).json({ code: 'ACCOUNT_NOT_FOUND', message: 'Cuenta no encontrada.' });
        return;
      }
      next();
    } catch (error) {
      next(error);
    }
  };
}

export const accountReadScope = (param: keyof typeof READ_OWNERS): RequestHandler =>
  portfolioGuard(param, READ_OWNERS[param]);

export const accountWriteScope = (resource: keyof typeof WRITE_OWNERS): RequestHandler =>
  portfolioGuard(WRITE_OWNERS[resource].param, WRITE_OWNERS[resource].sql);
