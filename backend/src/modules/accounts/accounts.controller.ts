import type { NextFunction, Request, RequestHandler, Response } from 'express';
import * as service from './accounts.service.js';
import * as compliance from '../customers/client-compliance.service.js';
import * as ledger from './account-ledger.service.js';
import * as deposits from './account-deposit.service.js';
import * as operations from './account-operation.service.js';
import * as withdrawals from './account-withdrawal.service.js';
import * as statements from './account-statement.service.js';

type Result = unknown | { status: number; body: unknown };
function isStatusResult(value: unknown): value is { status: number; body: unknown } {
  return typeof value === 'object' && value !== null && 'status' in value && 'body' in value
    && typeof (value as { status: unknown }).status === 'number' && Object.keys(value).length === 2;
}
/** Una base sin la migración 160 responde 503 explícito, no un 500. */
const handle = (action: (req: Request) => Promise<Result>): RequestHandler => async (req, res, next) => {
  try {
    const result = await action(req);
    if (isStatusResult(result)) res.status(result.status).json(result.body);
    else res.json(result);
  } catch (error) {
    upgradeAware(error, next);
  }
};
/** Documentos binarios (PDF): el servicio escribe la respuesta. */
const file = (action: (req: Request, res: Response) => Promise<void>): RequestHandler => async (req, res, next) => {
  try {
    await action(req, res);
  } catch (error) {
    upgradeAware(error, next);
  }
};
function upgradeAware(error: unknown, next: NextFunction) {
  const e = error as { code?: string; message?: string };
  if (['42P01', '42883'].includes(e.code ?? '')
      && /customer_account|account_product|account_regulatory|tenant_terminology|client_compliance|party_affiliation|account_class_authorized|account_movement|customer_account_hold|customer_account_deposit|customer_account_voucher|customer_account_withdrawal|customer_account_operation|customer_account_statement|_162|_163|_164|_165|_168/.test(e.message ?? '')) {
    next(Object.assign(new Error('Cuentas de Clientes requiere actualizar la base de datos. Solicita al administrador aplicar los upgrades pendientes.'),
      { status: 503, code: 'ACCOUNTS_UPGRADE_REQUIRED' }));
  } else next(error);
}

export const availability = handle(service.availability);
export const terminology = handle(service.terminology);
export const updateTerminology = handle(service.updateTerminology);
export const listProducts = handle(service.listProducts);
export const productDetail = handle(service.productDetail);
export const createProduct = handle(async req => ({ status: 201, body: await service.createProduct(req) }));
export const publishProductVersion = handle(async req => ({ status: 201, body: await service.publishProductVersion(req) }));
export const changeProductStatus = handle(service.changeProductStatus);
export const listAccounts = handle(service.listAccounts);
export const accountDetail = handle(service.accountDetail);
export const myAccounts = handle(service.myAccounts);
export const requestAccount = handle(service.requestAccount);
export const approveAccount = handle(service.approveAccount);
export const rejectAccount = handle(service.rejectAccount);
export const suspendAccount = handle(service.suspendAccount);
export const reactivateAccount = handle(service.reactivateAccount);
export const restrictAccount = handle(service.restrictAccount);
export const closeAccount = handle(service.closeAccount);
export const clientAccounts = handle(service.clientAccounts);
export const clientAffiliations = handle(service.clientAffiliations);
export const createAffiliation = handle(async req => ({ status: 201, body: await service.createAffiliation(req) }));
export const endAffiliation = handle(service.endAffiliation);
export const complianceProfile = handle(compliance.complianceProfile);
export const prepareComplianceProfile = handle(async req => ({ status: 201, body: await compliance.prepareComplianceProfile(req) }));
export const reviewComplianceProfile = handle(compliance.reviewComplianceProfile);
export const accountBalance = handle(ledger.accountBalance);
export const accountMovements = handle(ledger.accountMovements);
export const accountMovement = handle(ledger.accountMovement);
export const accountHolds = handle(ledger.accountHolds);
export const placeHold = handle(async req => ({ status: 201, body: await ledger.placeHold(req) }));
export const releaseHold = handle(ledger.releaseHold);
export const ledgerReconciliation = handle(ledger.ledgerReconciliation);
export const myAccountBalance = handle(ledger.myAccountBalance);
export const myAccountMovements = handle(ledger.myAccountMovements);
export const createDeposit = handle(async req => {
  const result = await deposits.createDeposit(req);
  return { status: result.replayed ? 200 : 201, body: result };
});
export const accountDeposits = handle(deposits.accountDeposits);
export const depositContext = handle(deposits.depositContext);
export const depositDetail = handle(deposits.depositDetail);
export const depositVoucher = handle(deposits.depositVoucher);
export const createWithdrawal = handle(async req => {
  const result = await withdrawals.createWithdrawal(req);
  return { status: result.replayed ? 200 : 201, body: result };
});
export const executeWithdrawal = handle(withdrawals.executeWithdrawal);
export const approveWithdrawal = handle(withdrawals.approveWithdrawal);
export const rejectWithdrawal = handle(withdrawals.rejectWithdrawal);
export const cancelWithdrawal = handle(withdrawals.cancelWithdrawal);
export const accountWithdrawals = handle(withdrawals.accountWithdrawals);
export const pendingWithdrawals = handle(withdrawals.pendingWithdrawals);
export const withdrawalContext = handle(withdrawals.withdrawalContext);
export const withdrawalDetail = handle(withdrawals.withdrawalDetail);
export const withdrawalVoucher = handle(withdrawals.withdrawalVoucher);

export const requestOperation = handle(operations.requestOperation);
export const listOperations = handle(operations.listOperations);
export const operationDetail = handle(operations.operationDetail);
export const approveOperation = handle(req => operations.decideOperation(req,'approve'));
export const rejectOperation = handle(req => operations.decideOperation(req,'reject'));
export const cancelOperation = handle(req => operations.decideOperation(req,'cancel'));
export const executeOperation = handle(operations.executeOperation);

// 168: estados de cuenta (consulta del subledger, emisión numerada, reimpresión íntegra).
export const accountStatement = handle(statements.accountStatement);
export const accountStatements = handle(statements.accountStatements);
export const issueStatement = handle(statements.issueStatement);
export const statementDetail = handle(statements.statementDetail);
export const statementPdf = file(statements.statementPdf);
export const myAccountStatement = handle(statements.myAccountStatement);
export const myAccountStatements = handle(statements.myAccountStatements);
export const issueMyStatement = handle(statements.issueMyStatement);
export const myStatementPdf = file(statements.myStatementPdf);
