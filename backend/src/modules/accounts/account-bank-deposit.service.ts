import {lockStatementCredit,statementAuthority} from './bank-statement.service.js';
import { randomUUID } from 'node:crypto';
import type { Request } from 'express';
import type { PoolClient } from 'pg';
import { accountsRepository as repository } from './accounts.repository.js';
import { config } from '../../core/config/environment.js';
import { hasPermission } from '../../core/security/auth.middleware.js';
import { assignedPortfolioOnly, authOf } from '../../shared/http/request-helpers.js';
import { audit } from '../../shared/utils.js';
import { allocateCommercialNumber } from '../numbering/numbering.engine.js';
import * as accountingRepository from '../accounting/accounting.repository.js';
import { recordExplicitAccountingEvent, reverseAccountingEvent } from '../accounting/accounting-ledger.service.js';
import { assertCommercialAccess, fail } from './account-gates.js';
import { assertDecisionAllowed } from './accounts.service.js';
import { assertDepositable, readDepositAccount } from './account-deposit.service.js';
import { balanceSnapshot, postMovement, releaseReserve, reserveFunds } from './account-ledger.service.js';
import { localToday } from './account-interest.service.js';
import { derivedKey } from './account-closing.rules.js';
import { cents } from './account-fee.rules.js';
import { ACCOUNT_IN_PORTFOLIO_SQL } from './account-portfolio-scope.js';
import {
  BANK_DEPOSIT_REVERSAL_DAYS, bankDepositCloseSchema, bankDepositConfirmSchema, bankDepositFingerprint, bankDepositListSchema,
  bankDepositRegisterSchema, bankDepositReversalDecisionSchema, bankDepositReversalRequestSchema, maskTail, normalizeBankRef
} from './account-bank-deposit.rules.js';
import { clientDisplayName } from '../../shared/client-display-name.js';

/**
 * Depósitos por transferencia bancaria y por cheque (189).
 *
 * Tres hechos separados: la instrucción recibida (registro, sin dinero), la confirmación bancaria (otra persona
 * verifica el dinero en el banco) y la acreditación (asiento banco → pasivo de depósitos, crédito BANK_TRANSFER_IN o
 * CHECK_DEPOSIT y comprobante MOV, en la transacción de la confirmación). Sin Caja. La base exige al COMMIT que
 * ninguna pieza quede sola y que quien registra no confirme, sin excepción OWNER.
 *
 * Orden de bloqueos: reserva MOV → cuenta → depósito (el de intereses, comisiones y retiros).
 */

const MOVEMENT_TYPE = { TRANSFER: 'BANK_TRANSFER_IN', CHECK: 'CHECK_DEPOSIT' } as const;
const CHANNEL_LABEL = { TRANSFER: 'Transferencia bancaria', CHECK: 'Cheque' } as const;

interface DepositRow {
  id: string; account_id: string; client_id: string; branch_id: string; currency: string; channel: 'TRANSFER' | 'CHECK';
  bank_account_id: string; amount: string; bank_reference: string | null; value_date: string; payer_name: string;
  payer_document: string | null; payer_bank: string | null; check_account: string | null; check_number: string | null;
  status: string; version: number; registered_by: string; confirmed_by: string | null; expired: boolean;
  movement_id: string | null; voucher_number: string | null; represented_of: string | null;
}

async function lockedDeposit(client: PoolClient, tenantId: string, id: string) {
  const row = (await client.query<DepositRow>(`SELECT id, account_id, client_id, branch_id, currency, channel, bank_account_id,
      amount::text, bank_reference, value_date::text, payer_name, payer_document, payer_bank, check_account, check_number, status,
      version, registered_by, confirmed_by, expires_at <= CURRENT_TIMESTAMP AS expired, movement_id, voucher_number, represented_of
    FROM customer_account_bank_deposits WHERE tenant_id=$1 AND id=$2 FOR UPDATE`, [tenantId, id])).rows[0];
  if (!row) fail(404, 'ACCOUNT_BANK_DEPOSIT_NOT_FOUND', 'Depósito bancario no encontrado.');
  return row;
}

async function peek(req: Request, table: 'customer_account_bank_deposits' | 'customer_account_bank_deposit_reversals', id: string) {
  const auth = authOf(req);
  const column = table === 'customer_account_bank_deposits' ? 'registered_by' : 'requested_by';
  const row = (await repository.withTenant(auth.tenantId, client => client.query<{ account_id: string; actor: string; status: string }>(
    `SELECT account_id, ${column} AS actor, status FROM ${table} WHERE tenant_id=$1 AND id=$2`, [auth.tenantId, id]))).rows[0];
  if (!row) {
    fail(404, table === 'customer_account_bank_deposits' ? 'ACCOUNT_BANK_DEPOSIT_NOT_FOUND' : 'ACCOUNT_BANK_DEPOSIT_REVERSAL_NOT_FOUND',
      table === 'customer_account_bank_deposits' ? 'Depósito bancario no encontrado.' : 'Reverso no encontrado.');
  }
  return row;
}

async function openPeriod(client: PoolClient, tenantId: string, date: string) {
  const period = await accountingRepository.periodForDate(client, tenantId, date);
  if (!period || !['OPEN', 'REOPENED'].includes(period.status)) {
    fail(409, 'ACCOUNTING_PERIOD_CLOSED', 'El período contable de hoy no admite operaciones.');
  }
}

async function bankAccount(client: PoolClient, tenantId: string, id: string) {
  return (await client.query<{ id: string; name: string; branch_id: string; currency: string; gl_account_id: string; is_active: boolean;
    gl_code: string }>(`SELECT b.id, b.name, b.branch_id, b.currency, b.gl_account_id, b.is_active, a.code AS gl_code
      FROM accounting_bank_accounts b JOIN accounting_chart_of_accounts a ON a.tenant_id=b.tenant_id AND a.id=b.gl_account_id
     WHERE b.tenant_id=$1 AND b.id=$2`, [tenantId, id])).rows[0];
}

async function liabilityAccount(client: PoolClient, tenantId: string, branchId: string, currency: string) {
  const resolved = await accountingRepository.resolveRole(client, { tenantId, branchId, role: 'CUSTOMER_DEPOSITS_LIABILITY', currency });
  if (!resolved) {
    fail(409, 'ACCOUNT_DEPOSIT_ACCOUNTING_NOT_CONFIGURED',
      'Contabilidad no tiene configurada la cuenta de pasivo de depósitos de clientes para esta sucursal y moneda.');
  }
  return resolved.accountId;
}

const DETAIL_COLUMNS = `d.id, d.account_id AS "accountId", a.account_number AS "accountNumber", d.channel, d.status,
  d.bank_account_id AS "bankAccountId", b.name AS "bankName", d.amount::text AS amount, d.currency,
  d.bank_reference AS "bankReference", d.value_date::text AS "valueDate", d.payer_name AS "payerName",
  d.payer_document AS "payerDocument", d.payer_bank AS "payerBank", d.check_account AS "checkAccount",
  d.check_number AS "checkNumber", d.registration_note AS note, d.represented_of AS "representedOf",
  d.expires_at AS "expiresAt", d.registered_at AS "registeredAt", ru.name AS "registeredByName", d.registered_by AS "registeredBy",
  d.confirmed_at AS "confirmedAt", cu.name AS "confirmedByName", d.bank_confirmation AS "bankConfirmation",
  d.closed_at AS "closedAt", xu.name AS "closedByName", d.close_reason AS "closeReason",
  d.operational_date::text AS "operationalDate", d.voucher_number AS "voucherNumber", d.version,
  c.first_name AS "holderFirstName", c.last_name AS "holderLastName",
  r.id AS "reversalId", r.status AS "reversalStatus", r.version AS "reversalVersion", r.requested_by AS "reversalRequestedBy",
  r.review_reason AS "reversalReviewReason", r.voucher_number AS "reversalVoucherNumber"`;
const DETAIL_FROM = `customer_account_bank_deposits d
  JOIN customer_accounts a ON a.tenant_id=d.tenant_id AND a.id=d.account_id
  JOIN accounting_bank_accounts b ON b.tenant_id=d.tenant_id AND b.id=d.bank_account_id
  JOIN clients c ON c.tenant_id=d.tenant_id AND c.id=d.client_id
  LEFT JOIN users ru ON ru.id=d.registered_by LEFT JOIN users cu ON cu.id=d.confirmed_by LEFT JOIN users xu ON xu.id=d.closed_by
  LEFT JOIN LATERAL (SELECT x.* FROM customer_account_bank_deposit_reversals x WHERE x.tenant_id=d.tenant_id AND x.deposit_id=d.id
    ORDER BY x.requested_at DESC LIMIT 1) r ON true`;
type DetailRow = Record<string, unknown> & { registeredBy: string; status: string; channel: string; expiresAt: string;
  reversalStatus: string | null; reversalRequestedBy: string | null; payerDocument: string | null; checkAccount: string | null;
  holderFirstName: string | null; holderLastName: string | null };

/** Vista de un depósito para quien consulta: datos de terceros enmascarados sin `clients.view`; acciones que le tocan. */
function present(row: DetailRow, req: Request) {
  const auth = authOf(req), full = hasPermission(auth, 'clients.view');
  const { registeredBy, reversalRequestedBy, holderFirstName, holderLastName, ...rest } = row;
  const pending = row.status === 'RECEIVED' && new Date(row.expiresAt).getTime() > Date.now();
  const canApprove = hasPermission(auth, 'accounts.deposits.approve');
  return {
    ...rest,
    holderName: full ? clientDisplayName({ firstName: holderFirstName, lastName: holderLastName }) || null : null,
    payerDocument: full ? row.payerDocument : maskTail(row.payerDocument),
    checkAccount: full ? row.checkAccount : maskTail(row.checkAccount),
    capabilities: {
      canConfirm: pending && registeredBy !== auth.userId && canApprove,
      selfConfirmationBlocked: pending && registeredBy === auth.userId,
      canReject: pending && (canApprove || (registeredBy === auth.userId && hasPermission(auth, 'accounts.deposits.create'))),
      canReturn: pending && row.channel === 'CHECK' && canApprove,
      canRequestReversal: row.status === 'CREDITED' && !['PENDING', 'REVIEW_REQUIRED'].includes(row.reversalStatus ?? '')
        && hasPermission(auth, 'accounts.reversals.request'),
      canDecideReversal: row.reversalStatus === 'PENDING' && reversalRequestedBy !== auth.userId
        && hasPermission(auth, 'accounts.reversals.approve'),
      canCancelReversal: (row.reversalStatus === 'PENDING' && reversalRequestedBy === auth.userId)
        || (row.reversalStatus === 'REVIEW_REQUIRED' && hasPermission(auth, 'accounts.reversals.request')),
      selfReversalDecisionBlocked: row.reversalStatus === 'PENDING' && reversalRequestedBy === auth.userId
    }
  };
}

async function detailOf(client: PoolClient, req: Request, id: string) {
  const auth = authOf(req);
  const row = (await client.query<DetailRow>(`SELECT ${DETAIL_COLUMNS} FROM ${DETAIL_FROM} WHERE d.tenant_id=$1 AND d.id=$2`,
    [auth.tenantId, id])).rows[0];
  if (!row) fail(404, 'ACCOUNT_BANK_DEPOSIT_NOT_FOUND', 'Depósito bancario no encontrado.');
  return present(row, req);
}

// ------------------------------------------------------------------ registro

export async function bankDepositContext(req: Request) {
  const auth = authOf(req), accountId = String(req.params.accountId);
  return repository.withTenant(auth.tenantId, async client => {
    const account = await readDepositAccount(client, auth.tenantId, accountId);
    const banks = (await client.query(`SELECT b.id, b.name, a.code AS "glAccountCode" FROM accounting_bank_accounts b
        JOIN accounting_chart_of_accounts a ON a.tenant_id=b.tenant_id AND a.id=b.gl_account_id
       WHERE b.tenant_id=$1 AND b.branch_id=$2 AND b.currency=$3 AND b.is_active ORDER BY b.name`,
    [auth.tenantId, account.branch_id, account.currency])).rows;
    const returned = (await client.query(`SELECT d.id, d.payer_bank AS "payerBank", d.check_number AS "checkNumber",
        d.amount::text AS amount, d.closed_at AS "returnedAt" FROM customer_account_bank_deposits d
       WHERE d.tenant_id=$1 AND d.account_id=$2 AND d.status='RETURNED'
         AND NOT EXISTS (SELECT 1 FROM customer_account_bank_deposits n WHERE n.tenant_id=d.tenant_id AND n.represented_of=d.id
                          AND n.status IN ('RECEIVED','PROCESSING','CREDITED','REVERSED'))
       ORDER BY d.closed_at DESC LIMIT 20`, [auth.tenantId, accountId])).rows;
    return { accountId, accountNumber: account.account_number, currency: account.currency, branchId: account.branch_id,
      branchName: account.branch_name, holderClientId: account.holder_client_id, pendingDays: config.ACCOUNT_BANK_DEPOSIT_PENDING_DAYS,
      bankAccounts: banks, returnedChecks: returned };
  });
}

export async function registerBankDeposit(req: Request) {
  const auth = authOf(req), accountId = String(req.params.accountId), data = bankDepositRegisterSchema.parse(req.body);
  await assertDecisionAllowed(req, accountId, 'BANK_DEPOSIT_REGISTER');
  const print = bankDepositFingerprint(accountId, auth.userId, data);
  return repository.withTenant(auth.tenantId, async client => {
    await assertCommercialAccess(client, auth.tenantId);
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 189))', [`${auth.tenantId}:bank-deposit:${data.idempotencyKey}`]);
    const existing = (await client.query<{ id: string; request_fingerprint: string }>(
      'SELECT id, request_fingerprint FROM customer_account_bank_deposits WHERE tenant_id=$1 AND idempotency_key=$2',
      [auth.tenantId, data.idempotencyKey])).rows[0];
    if (existing) {
      if (existing.request_fingerprint !== print) fail(409, 'IDEMPOTENCY_CONFLICT', 'Esa clave ya se usó para otro depósito.');
      return { status: 200, body: { replayed: true, ...await detailOf(client, req, existing.id) } };
    }
    const account = await readDepositAccount(client, auth.tenantId, accountId);
    if (!account.holder_client_id) fail(422, 'ACCOUNT_DEPOSIT_DEPOSITOR_NOT_HOLDER', 'La cuenta no tiene un titular vigente.');
    // La aprobación de otra persona es la confirmación bancaria (D2): no aplica el umbral de doble control del efectivo.
    await assertDepositable(client, auth.tenantId, account, account.holder_client_id, data.amount, 'BANK_CONFIRMATION_REQUIRED');
    const bank = await bankAccount(client, auth.tenantId, data.bankAccountId);
    if (!bank || !bank.is_active || bank.branch_id !== account.branch_id || bank.currency !== account.currency) {
      fail(422, 'ACCOUNT_BANK_DEPOSIT_BANK_INVALID', 'El banco receptor debe ser un banco activo de la misma sucursal y moneda que la cuenta.');
    }
    // Registros simultáneos de la misma referencia o cheque se serializan: el segundo ve el primero y es un duplicado.
    const identity = data.channel === 'TRANSFER' ? `ref:${data.bankAccountId}:${normalizeBankRef(data.bankReference)}`
      : `check:${normalizeBankRef(data.payerBank)}:${normalizeBankRef(data.checkAccount)}:${normalizeBankRef(data.checkNumber)}`;
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 189))', [`${auth.tenantId}:bank-identity:${identity}`]);
    const duplicate = data.channel === 'TRANSFER'
      ? (await client.query(`SELECT 1 FROM customer_account_bank_deposits WHERE tenant_id=$1 AND channel='TRANSFER' AND bank_account_id=$2
          AND reference_key=$3 AND status IN ('RECEIVED','PROCESSING','CREDITED','REVERSED')`,
        [auth.tenantId, data.bankAccountId, normalizeBankRef(data.bankReference)])).rowCount
      : (await client.query(`SELECT 1 FROM customer_account_bank_deposits WHERE tenant_id=$1 AND channel='CHECK' AND check_key=$2
          AND status IN ('RECEIVED','PROCESSING','CREDITED','REVERSED')`,
        [auth.tenantId, `${normalizeBankRef(data.payerBank)}:${normalizeBankRef(data.checkAccount)}:${normalizeBankRef(data.checkNumber)}`])).rowCount;
    if (duplicate) {
      fail(409, 'ACCOUNT_BANK_DEPOSIT_DUPLICATE', data.channel === 'TRANSFER'
        ? 'Esa referencia ya está registrada para ese banco.' : 'Ese cheque ya está registrado.');
    }
    const id = randomUUID();
    await client.query(`INSERT INTO customer_account_bank_deposits(id,tenant_id,account_id,client_id,branch_id,currency,channel,
        bank_account_id,amount,bank_reference,value_date,payer_name,payer_document,payer_bank,check_account,check_number,registration_note,
        represented_of,expires_at,registered_by,idempotency_key,request_fingerprint)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9::numeric,$10,$11::date,$12,$13,$14,$15,$16,$17,$18,
        CURRENT_TIMESTAMP + make_interval(days => $19::int),$20,$21,$22)`,
    [id, auth.tenantId, accountId, account.holder_client_id, account.branch_id, account.currency, data.channel, data.bankAccountId,
      data.amount, data.bankReference, data.valueDate, data.payerName, data.payerDocument, data.payerBank, data.checkAccount,
      data.checkNumber, data.note, data.representedOf, config.ACCOUNT_BANK_DEPOSIT_PENDING_DAYS, auth.userId, data.idempotencyKey, print]);
    await audit(client, auth.tenantId, auth.userId, 'ACCOUNT_BANK_DEPOSIT_REGISTERED', 'customer-account', accountId,
      { bankDepositId: id, channel: data.channel, amount: data.amount, currency: account.currency, bankAccountId: data.bankAccountId,
        representedOf: data.representedOf });
    return { status: 201, body: { replayed: false, ...await detailOf(client, req, id) } };
  });
}

// ------------------------------------------------------------------ confirmación y acreditación

export async function confirmBankDeposit(req: Request) {
  const auth = authOf(req), id = String(req.params.bankDepositId), data = bankDepositConfirmSchema.parse(req.body);
  if(data.statementCreditId) statementAuthority(req);
  const head = await peek(req, 'customer_account_bank_deposits', id);
  if (head.actor === auth.userId && head.status === 'RECEIVED') {
    fail(403, 'ACCOUNT_BANK_DEPOSIT_SELF_CONFIRMATION', 'Quien registra el depósito no lo confirma: corresponde a otra persona.');
  }
  await assertDecisionAllowed(req, head.account_id, 'BANK_DEPOSIT_CONFIRM');
  return repository.withTenant(auth.tenantId, async client => {
    await assertCommercialAccess(client, auth.tenantId);
    const today = await localToday(client, auth.tenantId);
    await openPeriod(client, auth.tenantId, today);
    // El MOV se reserva antes de bloquear la cuenta (mismo orden que intereses, comisiones y retiros).
    const voucherNumber = await allocateCommercialNumber(client, auth.tenantId, 'ACCOUNT_VOUCHER', today);
    await client.query('SELECT id FROM customer_accounts WHERE tenant_id=$1 AND id=$2 FOR UPDATE', [auth.tenantId, head.account_id]);
    const row = await lockedDeposit(client, auth.tenantId, id);
    // Un reintento de quien ya confirmó devuelve el mismo resultado (el MOV reservado se revierte con la transacción).
    if (row.status === 'CREDITED' && row.confirmed_by === auth.userId) {
      if (data.statementCreditId && !(await client.query('SELECT 1 FROM bank_statement_deposit_matches WHERE tenant_id=$1 AND credit_id=$2 AND deposit_id=$3',[auth.tenantId,data.statementCreditId,id])).rowCount) fail(409,'STATEMENT_REPLAY_MISMATCH','El reintento no corresponde a la evidencia original.');
      return { status: 200, body: { replayed: true, ...await detailOf(client, req, id) } };
    }
    if (row.status !== 'RECEIVED' || row.version !== data.version) {
      fail(409, 'ACCOUNT_BANK_DEPOSIT_CHANGED', 'El depósito cambió o ya se decidió: vuelve a cargarlo.');
    }
    if (row.expired) fail(409, 'ACCOUNT_BANK_DEPOSIT_EXPIRED', 'El depósito venció sin confirmar: regístralo de nuevo si llegó al banco.');
    const account = await readDepositAccount(client, auth.tenantId, row.account_id);
    await assertDepositable(client, auth.tenantId, account, row.client_id, row.amount, 'BANK_CONFIRMATION');
    const bank = await bankAccount(client, auth.tenantId, row.bank_account_id);
    if (!bank?.is_active) fail(409, 'ACCOUNT_BANK_DEPOSIT_BANK_INVALID', 'El banco receptor ya no está activo.');
    if (data.statementCreditId) await lockStatementCredit(client, req, data.statementCreditId, row);
    const liability = await liabilityAccount(client, auth.tenantId, row.branch_id, row.currency);
    await client.query(`UPDATE customer_account_bank_deposits SET status='PROCESSING', confirmed_by=$3, bank_confirmation=$4,
        version=version+1 WHERE tenant_id=$1 AND id=$2`, [auth.tenantId, id, auth.userId, data.bankConfirmation]);
    const label = CHANNEL_LABEL[row.channel];
    const reference = row.channel === 'TRANSFER' ? row.bank_reference! : `cheque ${row.check_number}`;
    const accounting = await recordExplicitAccountingEvent(client, {
      tenantId: auth.tenantId, operationType: 'CUSTOMER_ACCOUNT_BANK_DEPOSIT', sourceType: 'customer_account_bank_deposit', sourceId: id,
      branchId: row.branch_id, currency: row.currency, amount: row.amount, operationalDate: today,
      description: `${label} a la cuenta ${account.account_number} (${reference}).`, actorId: auth.userId,
      lines: [
        { accountId: bank.gl_account_id, direction: 'DEBIT', amount: row.amount, branchId: row.branch_id,
          description: `${label} recibido en ${bank.name}` },
        { accountId: liability, direction: 'CREDIT', amount: row.amount, branchId: row.branch_id,
          description: `Depósito a la cuenta ${account.account_number}` }
      ]
    });
    if (!accounting.posted || !accounting.eventId || !accounting.entryId) {
      fail(409, 'ACCOUNT_DEPOSIT_ACCOUNTING_NOT_POSTED', 'El depósito no se pudo contabilizar; no se registró.');
    }
    const references = [{ kind: 'ACCOUNT_VOUCHER', reference: voucherNumber },
      row.channel === 'TRANSFER' ? { kind: 'BANK_REFERENCE', reference: row.bank_reference!.slice(0, 80) }
        : { kind: 'CHECK_NUMBER', reference: `${row.payer_bank} ${row.check_number}`.slice(0, 80) }];
    const movement = await postMovement(client, {
      tenantId: auth.tenantId, accountId: row.account_id, movementType: MOVEMENT_TYPE[row.channel], direction: 'CREDIT', amount: row.amount,
      currency: row.currency, operationalDate: today, actorId: auth.userId, sourceModule: 'accounts',
      sourceType: 'customer_account_bank_deposit', sourceId: id, idempotencyKey: derivedKey(`${id}:credit`),
      description: `${label} de ${row.payer_name}`.slice(0, 500), correlationId: id, accountingEventId: accounting.eventId,
      documentReferences: references
    });
    const after = await balanceSnapshot(client, auth.tenantId, row.account_id);
    const context = (await client.query<{ company: string | null; tax_id: string | null; tax_id_type: string | null; operator: string | null;
      entry_number: string }>(`SELECT coalesce(o.legal_name, o.name) AS company, o.tax_id, o.tax_id_type,
        (SELECT name FROM users WHERE id=$2) AS operator,
        (SELECT entry_number::text FROM accounting_journal_entries WHERE tenant_id=$1 AND id=$3) AS entry_number
      FROM financial_organizations_177 o WHERE o.id=$1`, [auth.tenantId, auth.userId, accounting.entryId])).rows[0]!;
    const snapshot = {
      documentType: 'ACCOUNT_BANK_DEPOSIT', voucherNumber, channel: row.channel, amount: row.amount, currency: row.currency,
      company: { name: context.company, taxIdType: context.tax_id_type, taxId: context.tax_id },
      branch: { name: account.branch_name }, operator: { name: context.operator }, journalEntryNumber: context.entry_number,
      account: { accountNumber: account.account_number, productName: account.product_name, ledgerBalanceAfter: after.ledgerBalance,
        availableBalanceAfter: after.availableBalance },
      bank: { name: bank.name }, bankReference: row.bank_reference, valueDate: row.value_date,
      payer: { name: row.payer_name, document: maskTail(row.payer_document), bank: row.payer_bank },
      check: row.channel === 'CHECK' ? { account: maskTail(row.check_account), number: row.check_number } : null,
      bankConfirmation: data.bankConfirmation, operationalDate: today, bankDepositId: id
    };
    await client.query(`INSERT INTO customer_account_bank_deposit_vouchers(tenant_id,deposit_id,reversal_id,document_type,voucher_number,
        snapshot,snapshot_sha256,issued_by) VALUES($1,$2,NULL,'ACCOUNT_BANK_DEPOSIT',$3,$4::jsonb,repeat('0',64),$5)`,
    [auth.tenantId, id, voucherNumber, JSON.stringify(snapshot), auth.userId]);
    await client.query(`UPDATE customer_account_bank_deposits SET status='CREDITED', operational_date=$3::date, movement_id=$4,
        accounting_event_id=$5, journal_entry_id=$6, voucher_number=$7, version=version+1 WHERE tenant_id=$1 AND id=$2`,
    [auth.tenantId, id, today, movement.id, accounting.eventId, accounting.entryId, voucherNumber]);
    if (data.statementCreditId) {
      await client.query('INSERT INTO bank_statement_deposit_matches(tenant_id,credit_id,deposit_id,branch_id,matched_by) VALUES($1,$2,$3,$4,$5)',[auth.tenantId,data.statementCreditId,id,row.branch_id,auth.userId]);
      await audit(client,auth.tenantId,auth.userId,'BANK_STATEMENT_MATCHED','bank-statement-credit',data.statementCreditId,{depositId:id});
    }
    await audit(client, auth.tenantId, auth.userId, 'ACCOUNT_BANK_DEPOSIT_CREDITED', 'customer-account', row.account_id,
      { bankDepositId: id, channel: row.channel, amount: row.amount, currency: row.currency, voucherNumber,
        accountingEventId: accounting.eventId, accountMovementId: movement.id });
    return { status: 200, body: { replayed: false, ...await detailOf(client, req, id) } };
  });
}

/** Rechazo (dato erróneo o dinero que no llegó) o devolución de un cheque: cierran sin efecto financiero. */
export async function closeBankDeposit(req: Request, kind: 'REJECTED' | 'RETURNED') {
  const auth = authOf(req), id = String(req.params.bankDepositId), data = bankDepositCloseSchema.parse(req.body);
  const head = await peek(req, 'customer_account_bank_deposits', id);
  if (kind === 'REJECTED' && !hasPermission(auth, 'accounts.deposits.approve') && head.actor !== auth.userId) {
    fail(403, 'ACCOUNT_BANK_DEPOSIT_CLOSE_FORBIDDEN', 'Solo quien lo registró o quien confirma depósitos puede rechazarlo.');
  }
  return repository.withTenant(auth.tenantId, async client => {
    await assertCommercialAccess(client, auth.tenantId, 'RETURN');
    const row = await lockedDeposit(client, auth.tenantId, id);
    if (row.status !== 'RECEIVED' || row.version !== data.version) {
      fail(409, 'ACCOUNT_BANK_DEPOSIT_CHANGED', 'El depósito cambió o ya se decidió: vuelve a cargarlo.');
    }
    if (kind === 'RETURNED' && row.channel !== 'CHECK') fail(422, 'ACCOUNT_BANK_DEPOSIT_NOT_CHECK', 'Solo un cheque se devuelve.');
    await client.query(`UPDATE customer_account_bank_deposits SET status=$3, closed_by=$4, close_reason=$5, version=version+1
      WHERE tenant_id=$1 AND id=$2`, [auth.tenantId, id, kind, auth.userId, data.reason]);
    await audit(client, auth.tenantId, auth.userId, kind === 'RETURNED' ? 'ACCOUNT_BANK_CHECK_RETURNED' : 'ACCOUNT_BANK_DEPOSIT_REJECTED',
      'customer-account', row.account_id, { bankDepositId: id, channel: row.channel, amount: row.amount, reason: data.reason });
    return detailOf(client, req, id);
  });
}

// ------------------------------------------------------------------ reverso posterior (D8)

export async function requestBankDepositReversal(req: Request) {
  const auth = authOf(req), id = String(req.params.bankDepositId), data = bankDepositReversalRequestSchema.parse(req.body);
  const head = await peek(req, 'customer_account_bank_deposits', id);
  await assertDecisionAllowed(req, head.account_id, 'BANK_DEPOSIT_REVERSAL');
  return repository.withTenant(auth.tenantId, async client => {
    await assertCommercialAccess(client, auth.tenantId, 'REVERSAL');
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 189))', [`${auth.tenantId}:bank-reversal:${data.idempotencyKey}`]);
    const existing = (await client.query<{ id: string; deposit_id: string; status: string }>(
      'SELECT id, deposit_id, status FROM customer_account_bank_deposit_reversals WHERE tenant_id=$1 AND idempotency_key=$2',
      [auth.tenantId, data.idempotencyKey])).rows[0];
    if (existing) {
      if (existing.deposit_id !== id) fail(409, 'IDEMPOTENCY_CONFLICT', 'Esa clave ya se usó para otro reverso.');
      return { status: 200, body: { replayed: true, id: existing.id, status: existing.status } };
    }
    const account = (await client.query<{ status: string; restriction: string }>(
      'SELECT status, restriction FROM customer_accounts WHERE tenant_id=$1 AND id=$2 FOR UPDATE', [auth.tenantId, head.account_id])).rows[0]!;
    const row = await lockedDeposit(client, auth.tenantId, id);
    if (row.status !== 'CREDITED') fail(409, 'ACCOUNT_BANK_DEPOSIT_NOT_REVERSIBLE', 'Solo un depósito acreditado se revierte.');
    const live = await client.query(`SELECT 1 FROM customer_account_bank_deposit_reversals WHERE tenant_id=$1 AND deposit_id=$2
      AND status IN ('PENDING','PROCESSING','EXECUTED','REVIEW_REQUIRED')`, [auth.tenantId, id]);
    if (live.rowCount) fail(409, 'ACCOUNT_BANK_DEPOSIT_REVERSAL_EXISTS', 'Este depósito ya tiene un reverso pedido, en revisión o hecho.');
    const balance = await balanceSnapshot(client, auth.tenantId, row.account_id);
    const debitable = account.status === 'ACTIVE' && !['NO_DEBITS', 'TOTAL'].includes(account.restriction);
    const funded = debitable && cents(balance.availableBalance ?? '0') >= cents(row.amount);
    const reversalId = randomUUID();
    const expiresAt = new Date(Date.now() + BANK_DEPOSIT_REVERSAL_DAYS * 86_400_000).toISOString();
    let holdId: string | null = null;
    if (funded) {
      holdId = (await reserveFunds(client, { tenantId: auth.tenantId, accountId: row.account_id, amount: row.amount, currency: row.currency,
        actorId: auth.userId, reason: `Reserva para el reverso del depósito bancario ${row.voucher_number}`, sourceModule: 'accounts',
        sourceType: 'customer_account_bank_deposit_reversal', sourceId: reversalId, expiresAt,
        idempotencyKey: derivedKey(`${reversalId}:hold`) })).id;
    }
    const reviewReason = funded ? null : !debitable
      ? 'La cuenta no admite débitos en su estado o restricción actual.' : 'La cuenta no tiene disponible suficiente para revertir el depósito.';
    await client.query(`INSERT INTO customer_account_bank_deposit_reversals(id,tenant_id,deposit_id,account_id,branch_id,currency,amount,
        status,reason,evidence,review_reason,hold_id,expires_at,requested_by,idempotency_key)
      VALUES($1,$2,$3,$4,$5,$6,$7::numeric,$8,$9,$10,$11,$12,$13::timestamptz,$14,$15)`,
    [reversalId, auth.tenantId, id, row.account_id, row.branch_id, row.currency, row.amount, funded ? 'PENDING' : 'REVIEW_REQUIRED',
      data.reason, data.evidence, reviewReason, holdId, expiresAt, auth.userId, data.idempotencyKey]);
    await audit(client, auth.tenantId, auth.userId, funded ? 'ACCOUNT_BANK_DEPOSIT_REVERSAL_REQUESTED' : 'ACCOUNT_BANK_DEPOSIT_REVERSAL_REVIEW_REQUIRED',
      'customer-account', row.account_id, { bankDepositId: id, reversalId, amount: row.amount, reason: data.reason, reviewReason });
    return { status: 201, body: { replayed: false, id: reversalId, status: funded ? 'PENDING' : 'REVIEW_REQUIRED', reviewReason } };
  });
}

interface ReversalRow {
  deposit_id: string; account_id: string; status: string; version: number; amount: string; currency: string; reason: string;
  hold_id: string | null; requested_by: string; expired: boolean;
}

async function lockedReversal(client: PoolClient, tenantId: string, id: string) {
  const row = (await client.query<ReversalRow>(`SELECT deposit_id, account_id, status, version, amount::text, currency, reason, hold_id,
      requested_by, expires_at <= CURRENT_TIMESTAMP AS expired FROM customer_account_bank_deposit_reversals
     WHERE tenant_id=$1 AND id=$2 FOR UPDATE`, [tenantId, id])).rows[0];
  if (!row) fail(404, 'ACCOUNT_BANK_DEPOSIT_REVERSAL_NOT_FOUND', 'Reverso no encontrado.');
  return row;
}

export async function decideBankDepositReversal(req: Request, decision: 'APPROVE' | 'REJECT') {
  const auth = authOf(req), id = String(req.params.bankReversalId), data = bankDepositReversalDecisionSchema.parse(req.body);
  if (decision === 'REJECT' && (data.reason ?? '').length < 3) {
    fail(422, 'ACCOUNT_BANK_DEPOSIT_DECISION_REASON_REQUIRED', 'Indica el motivo del rechazo.');
  }
  const head = await peek(req, 'customer_account_bank_deposit_reversals', id);
  if (head.actor === auth.userId) {
    fail(403, 'ACCOUNT_BANK_DEPOSIT_REVERSAL_SELF_DECISION', 'Quien pide el reverso no lo decide: corresponde a otra persona.');
  }
  await assertDecisionAllowed(req, head.account_id, 'BANK_DEPOSIT_REVERSAL');
  return repository.withTenant(auth.tenantId, async client => {
    await assertCommercialAccess(client, auth.tenantId, 'REVERSAL');
    const today = await localToday(client, auth.tenantId);
    if (decision === 'APPROVE') await openPeriod(client, auth.tenantId, today);
    const voucherNumber = decision === 'APPROVE' ? await allocateCommercialNumber(client, auth.tenantId, 'ACCOUNT_VOUCHER', today) : null;
    const account = (await client.query<{ status: string; account_number: string }>(
      'SELECT status, account_number FROM customer_accounts WHERE tenant_id=$1 AND id=$2 FOR UPDATE', [auth.tenantId, head.account_id])).rows[0]!;
    const row = await lockedReversal(client, auth.tenantId, id);
    if (row.status !== 'PENDING' || row.version !== data.version) {
      fail(409, 'ACCOUNT_BANK_DEPOSIT_REVERSAL_CHANGED', 'El reverso cambió o ya se decidió: vuelve a cargarlo.');
    }
    if (row.expired) fail(409, 'ACCOUNT_BANK_DEPOSIT_REVERSAL_EXPIRED', 'El reverso venció sin decidirse: pídelo de nuevo.');
    if (decision === 'REJECT') {
      await client.query(`UPDATE customer_account_bank_deposit_reversals SET status='REJECTED', decided_by=$3, decision_reason=$4,
        version=version+1 WHERE tenant_id=$1 AND id=$2`, [auth.tenantId, id, auth.userId, data.reason]);
      await releaseReserve(client, { tenantId: auth.tenantId, holdId: row.hold_id!, actorId: auth.userId, reason: 'Reverso rechazado' });
      await audit(client, auth.tenantId, auth.userId, 'ACCOUNT_BANK_DEPOSIT_REVERSAL_REJECTED', 'customer-account', row.account_id,
        { reversalId: id, bankDepositId: row.deposit_id, reason: data.reason });
      return { id, status: 'REJECTED' };
    }
    if (!['ACTIVE', 'SUSPENDED'].includes(account.status)) {
      fail(409, 'ACCOUNT_NOT_OPERABLE', 'La cuenta no admite el reverso en su estado actual.');
    }
    await client.query(`UPDATE customer_account_bank_deposit_reversals SET status='PROCESSING', decided_by=$3, decision_reason=$4,
      version=version+1 WHERE tenant_id=$1 AND id=$2`, [auth.tenantId, id, auth.userId, data.reason]);
    const deposit = await lockedDeposit(client, auth.tenantId, row.deposit_id);
    const inverse = await reverseAccountingEvent(client, { tenantId: auth.tenantId, operationType: 'CUSTOMER_ACCOUNT_BANK_DEPOSIT',
      sourceType: 'customer_account_bank_deposit', sourceId: row.deposit_id, operationalDate: today,
      reason: `Reverso de depósito bancario: ${row.reason}`.slice(0, 480), actorId: auth.userId });
    if (!inverse.reversed || !inverse.reversalEventId || !inverse.reversalEntryId) {
      fail(409, 'ACCOUNT_DEPOSIT_ACCOUNTING_NOT_POSTED', 'El reverso no se pudo contabilizar; no se registró.');
    }
    const movement = await postMovement(client, {
      tenantId: auth.tenantId, accountId: row.account_id, movementType: MOVEMENT_TYPE[deposit.channel], direction: 'DEBIT', amount: row.amount,
      currency: row.currency, operationalDate: today, actorId: auth.userId, sourceModule: 'accounts',
      sourceType: 'customer_account_bank_deposit_reversal', sourceId: id, idempotencyKey: derivedKey(`${id}:compensation`),
      description: `Reverso de ${CHANNEL_LABEL[deposit.channel].toLowerCase()}`, correlationId: id,
      accountingEventId: inverse.reversalEventId, reversalOf: deposit.movement_id, consumedHoldId: row.hold_id,
      documentReferences: [{ kind: 'ACCOUNT_VOUCHER', reference: voucherNumber! }, { kind: 'REVERSAL_OF_VOUCHER', reference: deposit.voucher_number! }]
    });
    await client.query(`UPDATE customer_account_bank_deposits SET status='REVERSED', version=version+1 WHERE tenant_id=$1 AND id=$2`,
      [auth.tenantId, row.deposit_id]);
    const after = await balanceSnapshot(client, auth.tenantId, row.account_id);
    const snapshot = {
      documentType: 'ACCOUNT_BANK_DEPOSIT_REVERSAL', voucherNumber, channel: deposit.channel, amount: row.amount, currency: row.currency,
      account: { accountNumber: account.account_number, ledgerBalanceAfter: after.ledgerBalance },
      originalVoucherNumber: deposit.voucher_number, reason: row.reason, operationalDate: today, bankDepositId: row.deposit_id, reversalId: id
    };
    await client.query(`INSERT INTO customer_account_bank_deposit_vouchers(tenant_id,deposit_id,reversal_id,document_type,voucher_number,
        snapshot,snapshot_sha256,issued_by) VALUES($1,$2,$3,'ACCOUNT_BANK_DEPOSIT_REVERSAL',$4,$5::jsonb,repeat('0',64),$6)`,
    [auth.tenantId, row.deposit_id, id, voucherNumber, JSON.stringify(snapshot), auth.userId]);
    await client.query(`UPDATE customer_account_bank_deposit_reversals SET status='EXECUTED', operational_date=$3::date, movement_id=$4,
        accounting_event_id=$5, journal_entry_id=$6, voucher_number=$7, version=version+1 WHERE tenant_id=$1 AND id=$2`,
    [auth.tenantId, id, today, movement.id, inverse.reversalEventId, inverse.reversalEntryId, voucherNumber]);
    await audit(client, auth.tenantId, auth.userId, 'ACCOUNT_BANK_DEPOSIT_REVERSED', 'customer-account', row.account_id,
      { reversalId: id, bankDepositId: row.deposit_id, amount: row.amount, currency: row.currency, voucherNumber,
        accountingEventId: inverse.reversalEventId, accountMovementId: movement.id });
    return { id, status: 'EXECUTED', voucherNumber };
  });
}

export async function cancelBankDepositReversal(req: Request) {
  const auth = authOf(req), id = String(req.params.bankReversalId), data = bankDepositCloseSchema.parse(req.body);
  return repository.withTenant(auth.tenantId, async client => {
    await assertCommercialAccess(client, auth.tenantId, 'REVERSAL');
    const head = (await client.query<{ account_id: string }>('SELECT account_id FROM customer_account_bank_deposit_reversals WHERE tenant_id=$1 AND id=$2',
      [auth.tenantId, id])).rows[0];
    if (!head) fail(404, 'ACCOUNT_BANK_DEPOSIT_REVERSAL_NOT_FOUND', 'Reverso no encontrado.');
    await client.query('SELECT id FROM customer_accounts WHERE tenant_id=$1 AND id=$2 FOR UPDATE', [auth.tenantId, head.account_id]);
    const row = await lockedReversal(client, auth.tenantId, id);
    if (row.version !== data.version || !['PENDING', 'REVIEW_REQUIRED'].includes(row.status)) {
      fail(409, 'ACCOUNT_BANK_DEPOSIT_REVERSAL_CHANGED', 'El reverso cambió o ya se decidió: vuelve a cargarlo.');
    }
    if (row.status === 'PENDING' && row.requested_by !== auth.userId) {
      fail(403, 'ACCOUNT_BANK_DEPOSIT_REVERSAL_CANCEL_FORBIDDEN', 'Solo quien pidió el reverso puede cancelarlo.');
    }
    await client.query(`UPDATE customer_account_bank_deposit_reversals SET status='CANCELLED', closed_by=$3, close_reason=$4,
      version=version+1 WHERE tenant_id=$1 AND id=$2`, [auth.tenantId, id, auth.userId, data.reason]);
    if (row.hold_id) await releaseReserve(client, { tenantId: auth.tenantId, holdId: row.hold_id, actorId: auth.userId, reason: 'Reverso cancelado' });
    await audit(client, auth.tenantId, auth.userId, 'ACCOUNT_BANK_DEPOSIT_REVERSAL_CANCELLED', 'customer-account', row.account_id,
      { reversalId: id, bankDepositId: row.deposit_id, reason: data.reason });
    return { id, status: 'CANCELLED' };
  });
}

// ------------------------------------------------------------------ consultas

const portfolioFilter = (req: Request, values: unknown[]) => {
  if (!assignedPortfolioOnly(req)) return '';
  values.push(authOf(req).userId);
  return ` AND ${ACCOUNT_IN_PORTFOLIO_SQL('a', `$${values.length}`)}`;
};

export async function bankDepositDetail(req: Request) {
  const auth = authOf(req);
  return repository.withTenant(auth.tenantId, client => detailOf(client, req, String(req.params.bankDepositId)));
}

export async function accountBankDeposits(req: Request) {
  const auth = authOf(req), accountId = String(req.params.accountId), query = bankDepositListSchema.parse(req.query ?? {});
  return repository.withTenant(auth.tenantId, async client => {
    const total = Number((await client.query<{ n: string }>(
      'SELECT count(*)::text AS n FROM customer_account_bank_deposits WHERE tenant_id=$1 AND account_id=$2', [auth.tenantId, accountId])).rows[0]!.n);
    const rows = (await client.query<DetailRow>(`SELECT ${DETAIL_COLUMNS} FROM ${DETAIL_FROM}
       WHERE d.tenant_id=$1 AND d.account_id=$2 ORDER BY d.registered_at DESC, d.id DESC LIMIT $3 OFFSET $4`,
    [auth.tenantId, accountId, query.pageSize, (query.page - 1) * query.pageSize])).rows;
    const pending = (await client.query<{ total: string | null; n: string }>(`SELECT sum(amount)::text AS total, count(*)::text AS n
       FROM customer_account_bank_deposits WHERE tenant_id=$1 AND account_id=$2 AND status='RECEIVED' AND expires_at > CURRENT_TIMESTAMP`,
    [auth.tenantId, accountId])).rows[0]!;
    return { total, page: query.page, pageSize: query.pageSize, inTransit: { count: Number(pending.n), amount: pending.total ?? '0.00' },
      items: rows.map(row => present(row, req)) };
  });
}

export async function pendingBankDeposits(req: Request) {
  const auth = authOf(req);
  return repository.withTenant(auth.tenantId, async client => {
    const values: unknown[] = [auth.tenantId];
    const rows = (await client.query<DetailRow>(`SELECT ${DETAIL_COLUMNS} FROM ${DETAIL_FROM}
       WHERE d.tenant_id=$1 AND d.status='RECEIVED' AND d.expires_at > CURRENT_TIMESTAMP${portfolioFilter(req, values)}
       ORDER BY d.registered_at LIMIT 200`, values)).rows;
    return { items: rows.map(row => present(row, req)) };
  });
}

export async function pendingBankDepositReversals(req: Request) {
  const auth = authOf(req);
  return repository.withTenant(auth.tenantId, async client => {
    const values: unknown[] = [auth.tenantId];
    const rows = (await client.query<Record<string, unknown> & { requestedBy: string; status: string }>(`SELECT r.id, r.deposit_id AS "bankDepositId",
        r.account_id AS "accountId", a.account_number AS "accountNumber", r.amount::text AS amount, r.currency, r.status, r.reason,
        r.evidence, r.review_reason AS "reviewReason", r.requested_at AS "requestedAt", u.name AS "requestedByName",
        r.requested_by AS "requestedBy", r.expires_at AS "expiresAt", r.version, d.channel, d.voucher_number AS "voucherNumber"
      FROM customer_account_bank_deposit_reversals r
      JOIN customer_account_bank_deposits d ON d.tenant_id=r.tenant_id AND d.id=r.deposit_id
      JOIN customer_accounts a ON a.tenant_id=r.tenant_id AND a.id=r.account_id
      LEFT JOIN users u ON u.id=r.requested_by
      WHERE r.tenant_id=$1 AND (r.status='REVIEW_REQUIRED' OR (r.status='PENDING' AND r.expires_at > CURRENT_TIMESTAMP))
        ${portfolioFilter(req, values)} ORDER BY r.requested_at LIMIT 200`, values)).rows;
    return { items: rows.map(({ requestedBy, ...row }) => ({ ...row, capabilities: {
      canDecide: row.status === 'PENDING' && requestedBy !== auth.userId && hasPermission(auth, 'accounts.reversals.approve'),
      canCancel: (row.status === 'PENDING' && requestedBy === auth.userId)
        || (row.status === 'REVIEW_REQUIRED' && hasPermission(auth, 'accounts.reversals.request')),
      selfDecisionBlocked: row.status === 'PENDING' && requestedBy === auth.userId } })) };
  });
}

export async function bankDepositVoucher(req: Request) {
  const auth = authOf(req), id = String(req.params.bankDepositId);
  return repository.withTenant(auth.tenantId, async client => {
    const rows = (await client.query(`SELECT document_type AS "documentType", voucher_number AS "voucherNumber", snapshot,
        snapshot_sha256 AS "snapshotSha256", issued_at AS "issuedAt" FROM customer_account_bank_deposit_vouchers
       WHERE tenant_id=$1 AND deposit_id=$2 ORDER BY issued_at`, [auth.tenantId, id])).rows;
    if (!rows.length) fail(404, 'ACCOUNT_VOUCHER_NOT_FOUND', 'Comprobante no encontrado.');
    return { items: rows };
  });
}

/** Vencimientos (worker): lo pendiente vence sin efecto; el reverso pedido libera su reserva. Espera a la 189. */
export async function expireAccountBankDeposits(tenantId: string) {
  return repository.withTenant(tenantId, async client => {
    const ready = (await client.query<{ ready: boolean }>(
      "SELECT to_regprocedure('public.customer_account_bank_deposits_expire_189(uuid,integer)') IS NOT NULL AS ready")).rows[0]!.ready;
    if (!ready) return 0;
    return Number((await client.query('SELECT customer_account_bank_deposits_expire_189($1, 100) AS count', [tenantId])).rows[0].count);
  });
}
