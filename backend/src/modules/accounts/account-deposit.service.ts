import { randomUUID } from 'node:crypto';
import type { Request } from 'express';
import type { PoolClient } from 'pg';
import { accountsRepository as repository } from './accounts.repository.js';
import { authOf } from '../../shared/http/request-helpers.js';
import { audit } from '../../shared/utils.js';
import { allocateCommercialNumber } from '../numbering/numbering.engine.js';
import { receiveAccountDeposit } from '../cash/cash-account-deposit.service.js';
import * as accountingRepository from '../accounting/accounting.repository.js';
import { recordExplicitAccountingEvent } from '../accounting/accounting-ledger.service.js';
import { assertCommercialAccess, classAuthorized, fail, resolveCommercialAccess } from './account-gates.js';
import { assertDecisionAllowed } from './accounts.service.js';
import { postMovement } from './account-ledger.service.js';
import { depositCreateSchema, depositFingerprint, depositListSchema } from './account-deposit.rules.js';
import { clientDisplayName } from '../../shared/client-display-name.js';

/**
 * Depósito en efectivo a una cuenta de cliente (163).
 *
 * Una sola transacción y un solo PoolClient confirman, en este orden: la
 * entrada física en Caja (jornada, billetes, cambio y CJ), el hecho contable y
 * su asiento por roles (débito caja del cajero, crédito pasivo de depósitos;
 * nunca ingreso), el crédito CASH_DEPOSIT del subledger, el depósito que los
 * une, su comprobante y la auditoría. Cualquier fallo revierte todo: no hay
 * hecho contable UNMAPPED ni pieza parcial (la base lo comprueba al COMMIT).
 *
 * Orden de bloqueos: jornada de caja → período contable → cuenta (guarda 162).
 * La clave de idempotencia identifica el depósito: un reintento con el mismo
 * contenido devuelve el mismo resultado; otro contenido con la misma clave es
 * un conflicto. Sin excepción de OWNER en ninguna validación.
 */

export interface DepositAccountRow {
  id: string; account_number: string; status: string; restriction: string; currency: string;
  branch_id: string; branch_name: string; regulatory_class: string; product_name: string;
  dual_control_threshold: string | null; holder_client_id: string | null;
}

async function lockedDepositKey(client: PoolClient, tenantId: string, key: string) {
  await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 163))', [`${tenantId}:deposit:${key}`]);
  const existing = await client.query<{ id: string; request_fingerprint: string; account_id: string }>(
    'SELECT id, request_fingerprint, account_id FROM customer_account_deposits WHERE tenant_id=$1 AND idempotency_key=$2',
    [tenantId, key]);
  return existing.rows[0];
}

export async function readDepositAccount(client: PoolClient, tenantId: string, accountId: string): Promise<DepositAccountRow> {
  const result = await client.query<DepositAccountRow>(`SELECT a.id, a.account_number, a.status, a.restriction, a.currency,
        a.branch_id, b.name AS branch_name, t.regulatory_class, v.name AS product_name,
        v.dual_control_threshold::text AS dual_control_threshold, holder.client_id AS holder_client_id
      FROM customer_accounts a
      JOIN account_product_types t ON t.code=a.product_type
      JOIN account_product_versions v ON v.tenant_id=a.tenant_id AND v.id=a.product_version_id
      JOIN branches b ON b.tenant_id=a.tenant_id AND b.id=a.branch_id
      LEFT JOIN customer_account_parties holder ON holder.tenant_id=a.tenant_id AND holder.account_id=a.id
        AND holder.role='PRIMARY_HOLDER' AND holder.valid_until IS NULL
     WHERE a.tenant_id=$1 AND a.id=$2`, [tenantId, accountId]);
  const row = result.rows[0];
  if (!row) fail(404, 'ACCOUNT_NOT_FOUND', 'Cuenta no encontrada.');
  return row;
}

function minor(text: string) {
  const [whole, fraction = ''] = text.split('.');
  return BigInt(whole!) * 100n + BigInt(fraction.padEnd(2, '0').slice(0, 2));
}

export async function assertDepositable(client: PoolClient, tenantId: string, account: DepositAccountRow, depositorClientId: string, amount: string, approvedOperationId?: string) {
  if (account.status !== 'ACTIVE') fail(409, 'ACCOUNT_NOT_OPERABLE', 'La cuenta no admite depósitos en su estado actual.');
  if (account.restriction === 'NO_CREDITS' || account.restriction === 'TOTAL') {
    fail(409, 'ACCOUNT_RESTRICTED', 'La restricción vigente de la cuenta no permite depósitos.');
  }
  // Solo el titular vigente identificado deposita en 2B; terceros, después.
  if (!account.holder_client_id || account.holder_client_id !== depositorClientId) {
    fail(422, 'ACCOUNT_DEPOSIT_DEPOSITOR_NOT_HOLDER', 'Solo el titular vigente de la cuenta puede depositar en esta fase.');
  }
  const holder = await client.query<{ approval_status: string; is_archived: boolean; is_anonymized: boolean; document_number: string | null }>(
    'SELECT approval_status::text, is_archived, is_anonymized, document_number FROM clients WHERE tenant_id=$1 AND id=$2',
    [tenantId, depositorClientId]);
  const row = holder.rows[0];
  if (!row || row.approval_status !== 'APPROVED' || row.is_archived || row.is_anonymized || !row.document_number) {
    fail(422, 'ACCOUNT_DEPOSIT_DEPOSITOR_NOT_IDENTIFIED', 'El titular debe ser un cliente aprobado, vigente y con documento de identidad.');
  }
  if (!await classAuthorized(client, tenantId, account.regulatory_class)) {
    fail(409, 'ACCOUNT_AUTHORIZATION_REQUIRED',
      'La empresa no tiene una autorización legal vigente para esta clase de producto. La registra la plataforma.');
  }
  // El alta directa no recibe efectivo sujeto a doble control. El workflow2C.1
  // autoriza y revalida la ejecución dentro de la misma transacción.
  if (account.dual_control_threshold !== null && minor(amount) >= minor(account.dual_control_threshold) && !approvedOperationId) {
    fail(409, 'ACCOUNT_DEPOSIT_DUAL_CONTROL_PENDING',
      'El importe requiere doble control. Prepara un depósito con aprobación en Solicitudes y devoluciones antes de recibir el efectivo.');
  }
}

async function roleAccount(client: PoolClient, tenantId: string, branchId: string, currency: string,
  role: 'CASHIER_CASH_CONTROL' | 'CUSTOMER_DEPOSITS_LIABILITY') {
  const resolved = await accountingRepository.resolveRole(client, { tenantId, branchId, role, currency });
  if (!resolved) {
    fail(409, 'ACCOUNT_DEPOSIT_ACCOUNTING_NOT_CONFIGURED', role === 'CASHIER_CASH_CONTROL'
      ? 'Contabilidad no tiene configurada la cuenta de caja de gavetas para esta sucursal y moneda.'
      : 'Contabilidad no tiene configurada la cuenta de pasivo de depósitos de clientes para esta sucursal y moneda.');
  }
  return resolved;
}

const depositColumns = `d.id, d.account_id AS "accountId", a.account_number AS "accountNumber", d.client_id AS "depositorClientId",
  c.first_name AS "depositorFirstName", c.last_name AS "depositorLastName", d.branch_id AS "branchId", b.name AS "branchName",
  d.currency, d.amount::text AS amount, d.received_amount::text AS "receivedAmount", d.change_amount::text AS "changeAmount",
  d.operational_date::text AS "operationalDate", d.cash_session_id AS "cashSessionId", d.cash_register_id AS "cashRegisterId",
  d.custodian_user_id AS "custodianUserId", cu.name AS "custodianName", d.cash_movement_id AS "cashMovementId",
  d.cash_sequence_code AS "cashOperationCode", d.accounting_event_id AS "accountingEventId", d.journal_entry_id AS "journalEntryId",
  e.entry_number::text AS "journalEntryNumber", d.account_movement_id AS "accountMovementId", d.status, d.description,
  d.created_by AS "createdBy", u.name AS "createdByName", d.created_at AS "createdAt",
  v.voucher_number AS "voucherNumber", v.id AS "voucherId"`;
const depositJoins = `FROM customer_account_deposits d
  JOIN customer_accounts a ON a.tenant_id=d.tenant_id AND a.id=d.account_id
  JOIN clients c ON c.tenant_id=d.tenant_id AND c.id=d.client_id
  JOIN branches b ON b.tenant_id=d.tenant_id AND b.id=d.branch_id
  JOIN accounting_journal_entries e ON e.tenant_id=d.tenant_id AND e.id=d.journal_entry_id
  LEFT JOIN customer_account_vouchers v ON v.tenant_id=d.tenant_id AND v.deposit_id=d.id
  LEFT JOIN users u ON u.id=d.created_by
  LEFT JOIN users cu ON cu.id=d.custodian_user_id`;

async function depositById(client: PoolClient, tenantId: string, depositId: string) {
  // La cuenta respeta su alcance de sucursal: un depósito ajeno responde 404.
  const result = await client.query(`SELECT ${depositColumns} ${depositJoins} WHERE d.tenant_id=$1 AND d.id=$2`, [tenantId, depositId]);
  if (!result.rows[0]) fail(404, 'ACCOUNT_DEPOSIT_NOT_FOUND', 'Depósito no encontrado.');
  return result.rows[0];
}

/** Lo que el comprobante muestra, copiado una vez y nunca reconstruido. */
async function voucherSnapshot(client: PoolClient, input: {
  tenantId: string; depositId: string; voucherNumber: string; cashOperationCode: string; account: DepositAccountRow;
  depositorClientId: string; amount: string; receivedAmount: string; changeAmount: string; operationalDate: string;
  cashSessionId: string; cashRegisterId: string; custodianUserId: string; branchId: string; actorId: string;
  description: string | null; journalEntryId: string;
}) {
  const context = await client.query<{
    company: string | null; tax_id: string | null; tax_id_type: string | null; branch: string | null;
    register_code: string | null; register_name: string | null; cashier_name: string | null; cashier_code: string | null;
    recorder: string | null; first_name: string; last_name: string; document_type: string | null; document_number: string | null;
    ledger_after: string; entry_number: string; recorded_at: string;
  }>(`SELECT coalesce(o.legal_name, o.name) AS company, o.tax_id, o.tax_id_type,
        (SELECT name FROM branches WHERE tenant_id=$1 AND id=$2) AS branch,
        (SELECT code FROM cash_registers WHERE tenant_id=$1 AND id=$3) AS register_code,
        (SELECT name FROM cash_registers WHERE tenant_id=$1 AND id=$3) AS register_name,
        (SELECT name FROM users WHERE id=$4) AS cashier_name,
        (SELECT cashier_code FROM cashier_identities_132 WHERE tenant_id=$1 AND user_id=$4) AS cashier_code,
        (SELECT name FROM users WHERE id=$5) AS recorder,
        c.first_name, c.last_name, c.document_type::text AS document_type, c.document_number,
        customer_account_ledger_balance_162($1, $7)::text AS ledger_after,
        (SELECT entry_number::text FROM accounting_journal_entries WHERE tenant_id=$1 AND id=$8) AS entry_number,
        to_char(CURRENT_TIMESTAMP AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS recorded_at
      FROM financial_organizations_177 o JOIN clients c ON c.tenant_id=o.id AND c.id=$6 WHERE o.id=$1`,
  [input.tenantId, input.branchId, input.cashRegisterId, input.custodianUserId, input.actorId, input.depositorClientId,
    input.account.id, input.journalEntryId]);
  const row = context.rows[0]!;
  const denominations = await client.query<{ source_type: string; face_value: string; kind: string; quantity: number }>(
    `SELECT d.source_type, c.face_value::text AS face_value, c.kind, d.quantity
       FROM cash_denomination_movements d JOIN currency_denominations c ON c.id=d.denomination_id
      WHERE d.tenant_id=$1 AND d.source_id=$2 AND d.source_type IN ('CUSTOMER_ACCOUNT_DEPOSIT','CUSTOMER_DEPOSIT_CHANGE')
      ORDER BY d.source_type, c.face_value DESC`, [input.tenantId, input.depositId]);
  const lines = (type: string) => denominations.rows.filter(line => line.source_type === type)
    .map(line => ({ faceValue: line.face_value, kind: line.kind, quantity: line.quantity }));
  const document = row.document_number ? `${'•'.repeat(Math.max(0, row.document_number.length - 4))}${row.document_number.slice(-4)}` : null;
  return {
    documentType: 'ACCOUNT_DEPOSIT',
    voucherNumber: input.voucherNumber,
    cashOperationCode: input.cashOperationCode,
    journalEntryNumber: row.entry_number,
    company: { name: row.company, taxIdType: row.tax_id_type, taxId: row.tax_id },
    branch: { name: row.branch },
    register: { code: row.register_code, name: row.register_name },
    cashier: { name: row.cashier_name, code: row.cashier_code },
    account: { number: input.account.account_number, productName: input.account.product_name, currency: input.account.currency },
    depositor: { name: clientDisplayName({ firstName: row.first_name, lastName: row.last_name }), documentType: row.document_type, documentMasked: document,
      relationship: 'PRIMARY_HOLDER' },
    amount: input.amount,
    receivedAmount: input.receivedAmount,
    changeAmount: input.changeAmount,
    received: lines('CUSTOMER_ACCOUNT_DEPOSIT'),
    change: lines('CUSTOMER_DEPOSIT_CHANGE'),
    ledgerBalanceAfter: row.ledger_after,
    operationalDate: input.operationalDate,
    recordedAt: row.recorded_at,
    recordedBy: row.recorder,
    description: input.description
  };
}

/** Internal orchestration: approval execution reuses this PoolClient; no nested transaction. */
export async function executeDepositInTransaction(client: PoolClient, auth: {tenantId:string;userId:string},
 accountId: string, data: ReturnType<typeof depositCreateSchema.parse>, print: string, approvedOperationId?: string) {
    await assertCommercialAccess(client, auth.tenantId);
    const account = await readDepositAccount(client, auth.tenantId, accountId);
    await assertDepositable(client, auth.tenantId, account, data.depositorClientId, data.amount, approvedOperationId);
    const id = randomUUID();

    // 1. Caja: jornada del cajero, billetes, cambio y CJ.
    const cash = await receiveAccountDeposit(client, {
      tenantId: auth.tenantId, actorId: auth.userId, depositId: id, accountNumber: account.account_number,
      currency: account.currency, amount: data.amount, cashSessionId: data.cashSessionId,
      receivedLines: data.receivedLines, changeLines: data.changeLines
    });

    // 2. Contabilidad por roles: sin las dos cuentas no hay depósito.
    const cashAccount = await roleAccount(client, auth.tenantId, cash.branchId, account.currency, 'CASHIER_CASH_CONTROL');
    const liability = await roleAccount(client, auth.tenantId, account.branch_id, account.currency, 'CUSTOMER_DEPOSITS_LIABILITY');
    const accounting = await recordExplicitAccountingEvent(client, {
      tenantId: auth.tenantId,
      operationType: 'CUSTOMER_ACCOUNT_DEPOSIT',
      sourceType: 'cash_movement',
      sourceId: cash.cashMovementId,
      branchId: cash.branchId,
      currency: account.currency,
      amount: data.amount,
      operationalDate: cash.operationalDate,
      description: `Depósito en efectivo a la cuenta ${account.account_number} (${cash.sequenceCode}).`,
      actorId: auth.userId,
      lines: [
        { accountId: cashAccount.accountId, direction: 'DEBIT', amount: data.amount, branchId: cash.branchId,
          description: 'Efectivo recibido en caja' },
        { accountId: liability.accountId, direction: 'CREDIT', amount: data.amount, branchId: account.branch_id,
          description: `Depósito de cliente, cuenta ${account.account_number}` }
      ]
    });
    if (!accounting.posted) {
      fail(409, 'ACCOUNT_DEPOSIT_ACCOUNTING_NOT_POSTED', 'El depósito no se pudo contabilizar; no se registró.');
    }

    // 3. Comprobante (serie propia) y crédito en el subledger.
    const voucherNumber = await allocateCommercialNumber(client, auth.tenantId, 'ACCOUNT_VOUCHER', cash.operationalDate);
    const movement = await postMovement(client, {
      tenantId: auth.tenantId, accountId, movementType: 'CASH_DEPOSIT', direction: 'CREDIT', amount: data.amount,
      currency: account.currency, operationalDate: cash.operationalDate, actorId: auth.userId,
      sourceModule: 'accounts', sourceType: 'customer_account_deposit', sourceId: id, idempotencyKey: id,
      documentReferences: [{ kind: 'CASH_OPERATION', reference: cash.sequenceCode }, { kind: 'ACCOUNT_VOUCHER', reference: voucherNumber }],
      description: data.description, correlationId: cash.cashMovementId, accountingEventId: accounting.eventId
    });

    // 4. El depósito une las piezas; la guarda de la base las verifica.
    await client.query(`INSERT INTO customer_account_deposits(id,tenant_id,account_id,client_id,branch_id,currency,amount,
        received_amount,change_amount,operational_date,cash_session_id,cash_register_id,custodian_user_id,cash_movement_id,
        cash_sequence_code,accounting_event_id,journal_entry_id,account_movement_id,description,idempotency_key,
        request_fingerprint,created_by)
      VALUES($1,$2,$3,$4,$5,$6,$7::numeric,$8::numeric,$9::numeric,$10::date,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22)`,
    [id, auth.tenantId, accountId, data.depositorClientId, cash.branchId, account.currency, data.amount, cash.receivedAmount,
      cash.changeAmount, cash.operationalDate, cash.cashSessionId, cash.cashRegisterId, cash.custodianUserId, cash.cashMovementId,
      cash.sequenceCode, accounting.eventId, accounting.entryId, movement.id, data.description, data.idempotencyKey, print,
      auth.userId]);
    const snapshot = await voucherSnapshot(client, {
      tenantId: auth.tenantId, depositId: id, voucherNumber, cashOperationCode: cash.sequenceCode, account,
      depositorClientId: data.depositorClientId, amount: data.amount, receivedAmount: cash.receivedAmount,
      changeAmount: cash.changeAmount, operationalDate: cash.operationalDate, cashSessionId: cash.cashSessionId,
      cashRegisterId: cash.cashRegisterId, custodianUserId: cash.custodianUserId, branchId: cash.branchId,
      actorId: auth.userId, description: data.description, journalEntryId: accounting.entryId
    });
    await client.query(`INSERT INTO customer_account_vouchers(tenant_id,deposit_id,voucher_number,snapshot,snapshot_sha256,issued_by)
      VALUES($1,$2,$3,$4::jsonb,repeat('0',64),$5)`, [auth.tenantId, id, voucherNumber, JSON.stringify(snapshot), auth.userId]);

    // 5. Auditoría en la misma transacción.
    await audit(client, auth.tenantId, auth.userId, 'ACCOUNT_DEPOSIT_RECORDED', 'customer-account', accountId, {
      depositId: id, amount: data.amount, currency: account.currency, cashOperationCode: cash.sequenceCode,
      voucherNumber, cashMovementId: cash.cashMovementId, accountingEventId: accounting.eventId,
      journalEntryId: accounting.entryId, accountMovementId: movement.id, cashSessionId: cash.cashSessionId
    });
    return id;
}

export async function createDeposit(req: Request) {
  const auth = authOf(req), data = depositCreateSchema.parse(req.body), accountId = String(req.params.accountId);
  const print = depositFingerprint(accountId, auth.userId, data);
  // Replay antes que la comprobación de decisión: un reintento del mismo
  // depósito ya confirmado responde igual aunque cambie la declaración.
  const replay = await repository.withTenant(auth.tenantId, async client => {
    const existing = await lockedDepositKey(client, auth.tenantId, data.idempotencyKey);
    if (!existing) return null;
    if (existing.request_fingerprint !== print || existing.account_id !== accountId) {
      fail(409, 'IDEMPOTENCY_CONFLICT', 'Esa clave ya se usó para otro depósito.');
    }
    return existing.id;
  });
  if (replay) {
    return { replayed: true, ...await repository.withTenant(auth.tenantId, client => depositById(client, auth.tenantId, replay)) };
  }
  await assertDecisionAllowed(req, accountId, 'DEPOSIT');
  const depositId = await repository.withTenant(auth.tenantId, async client => {
    const existing = await lockedDepositKey(client, auth.tenantId, data.idempotencyKey);
    if (existing) {
      if (existing.request_fingerprint !== print || existing.account_id !== accountId) {
        fail(409, 'IDEMPOTENCY_CONFLICT', 'Esa clave ya se usó para otro depósito.');
      }
      return existing.id;
    }
    return executeDepositInTransaction(client, auth, accountId, data, print);
  });
  return { replayed: false, ...await repository.withTenant(auth.tenantId, client => depositById(client, auth.tenantId, depositId)) };
}

export async function accountDeposits(req: Request) {
  const auth = authOf(req), accountId = String(req.params.accountId), filters = depositListSchema.parse(req.query ?? {});
  return repository.withTenant(auth.tenantId, async client => {
    const visible = await client.query('SELECT 1 FROM customer_accounts WHERE tenant_id=$1 AND id=$2', [auth.tenantId, accountId]);
    if (!visible.rowCount) fail(404, 'ACCOUNT_NOT_FOUND', 'Cuenta no encontrada.');
    const total = await client.query<{ total: number }>(
      'SELECT count(*)::int AS total FROM customer_account_deposits WHERE tenant_id=$1 AND account_id=$2', [auth.tenantId, accountId]);
    const rows = await client.query(`SELECT ${depositColumns} ${depositJoins} WHERE d.tenant_id=$1 AND d.account_id=$2
        ORDER BY d.created_at DESC, d.id LIMIT $3 OFFSET $4`,
    [auth.tenantId, accountId, filters.pageSize, (filters.page - 1) * filters.pageSize]);
    return { items: rows.rows, total: total.rows[0]!.total, page: filters.page, pageSize: filters.pageSize };
  });
}

export async function depositDetail(req: Request) {
  const auth = authOf(req);
  return repository.withTenant(auth.tenantId, client => depositById(client, auth.tenantId, String(req.params.depositId)));
}

/** Reimpresión: devuelve el snapshot original sin recalcular nada y la deja auditada. */
export async function depositVoucher(req: Request) {
  const auth = authOf(req), depositId = String(req.params.depositId);
  return repository.withTenant(auth.tenantId, async client => {
    await depositById(client, auth.tenantId, depositId);
    const voucher = await client.query<{ id: string; voucherNumber: string; snapshot: unknown; snapshotSha256: string; issuedAt: string }>(
      `SELECT id, voucher_number AS "voucherNumber", snapshot, snapshot_sha256 AS "snapshotSha256", issued_at AS "issuedAt"
         FROM customer_account_vouchers WHERE tenant_id=$1 AND deposit_id=$2`, [auth.tenantId, depositId]);
    const row = voucher.rows[0];
    if (!row) fail(404, 'ACCOUNT_VOUCHER_NOT_FOUND', 'Comprobante no encontrado.');
    await audit(client, auth.tenantId, auth.userId, 'ACCOUNT_VOUCHER_REPRINTED', 'customer-account-voucher', row.id,
      { depositId, voucherNumber: row.voucherNumber });
    return row;
  });
}

/**
 * Lo que la pantalla necesita para preparar un depósito: titular, jornadas
 * abiertas del propio usuario en la moneda, denominaciones y si Contabilidad
 * tiene los roles. Solo informa; al registrar todo se valida de nuevo.
 */
export async function depositContext(req: Request) {
  const auth = authOf(req), accountId = String(req.params.accountId);
  return repository.withTenant(auth.tenantId, async client => {
    const account = await readDepositAccount(client, auth.tenantId, accountId);
    const holder = account.holder_client_id ? (await client.query<{ firstName: string; lastName: string }>(
      'SELECT first_name AS "firstName", last_name AS "lastName" FROM clients WHERE tenant_id=$1 AND id=$2',
      [auth.tenantId, account.holder_client_id])).rows[0] ?? null : null;
    const sessions = await client.query(`SELECT s.id, s.session_code AS "sessionCode", s.operational_date::text AS "operationalDate",
        s.branch_id AS "branchId", b.name AS "branchName", r.code AS "registerCode", r.name AS "registerName"
      FROM cash_sessions s JOIN branches b ON b.tenant_id=s.tenant_id AND b.id=s.branch_id
      JOIN cash_registers r ON r.tenant_id=s.tenant_id AND r.id=s.cash_register_id
      WHERE s.tenant_id=$1 AND s.responsible_user_id=$2 AND s.currency=$3 AND s.status IN ('OPEN','REOPENED')
        AND r.status='ACTIVE' AND r.register_type='PHYSICAL' ORDER BY s.opened_at DESC`,
    [auth.tenantId, auth.userId, account.currency]);
    const denominations = await client.query(`SELECT id, face_value::text AS "faceValue", kind FROM currency_denominations
      WHERE currency=$1 AND is_active ORDER BY face_value DESC`, [account.currency]);
    const liability = await accountingRepository.resolveRole(client,
      { tenantId: auth.tenantId, branchId: account.branch_id, role: 'CUSTOMER_DEPOSITS_LIABILITY', currency: account.currency });
    const commercial = await resolveCommercialAccess(client, auth.tenantId);
    return {
      accountId, accountNumber: account.account_number, currency: account.currency, status: account.status,
      restriction: account.restriction,
      depositor: account.holder_client_id ? { clientId: account.holder_client_id, firstName: holder?.firstName ?? null,
        lastName: holder?.lastName ?? null, relationship: 'PRIMARY_HOLDER' } : null,
      sessions: sessions.rows, denominations: denominations.rows,
      accountingConfigured: Boolean(liability), commercialAvailable: commercial.available,
      exitAvailable: (await resolveCommercialAccess(client,auth.tenantId,'REVERSAL')).available
    };
  });
}
