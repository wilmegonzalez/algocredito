import { randomUUID } from 'node:crypto';
import { ACCOUNT_IN_PORTFOLIO_SQL } from './account-portfolio-scope.js';
import type { Request } from 'express';
import type { PoolClient } from 'pg';
import { accountsRepository as repository } from './accounts.repository.js';
import { authOf, assignedPortfolioOnly } from '../../shared/http/request-helpers.js';
import { hasPermission } from '../../core/security/auth.middleware.js';
import { audit } from '../../shared/utils.js';
import { assertDecisionAllowed } from './accounts.service.js';
import { assertCommercialAccess, classAuthorized, fail } from './account-gates.js';
import { readDepositAccount, assertDepositable, executeDepositInTransaction } from './account-deposit.service.js';
import { depositCreateSchema, depositFingerprint } from './account-deposit.rules.js';
import { fingerprint } from './account-ledger.rules.js';
import { balanceSnapshot, postMovement, reserveFunds, releaseReserve } from './account-ledger.service.js';
import { reverseAccountingEvent } from '../accounting/accounting-ledger.service.js';
import { receiveAccountDeposit } from '../cash/cash-account-deposit.service.js';
import { deliverAccountWithdrawal } from '../cash/cash-account-withdrawal.service.js';
import { allocateCommercialNumber } from '../numbering/numbering.engine.js';
import { operationDecisionSchema, operationExecuteSchema, operationRequestSchema, operationListSchema } from './account-operation.rules.js';
import { clientNameSql } from '../../shared/client-display-name.js';
interface Operation {
    id: string;
    tenant_id: string;
    account_id: string;
    client_id: string;
    kind: 'DEPOSIT_APPROVAL' | 'DEPOSIT_REVERSAL' | 'WITHDRAWAL_REVERSAL';
    original_deposit_id: string | null;
    original_withdrawal_id: string | null;
    amount: string;
    currency: string;
    status: string;
    hold_id: string | null;
    expires_at: string;
    requested_by: string;
    decided_by: string | null;
    version: number;
    reason: string;
    evidence: string;
    request_fingerprint: string;
    execution_fingerprint: string | null;
    execution_key: string | null;
    deposit_id: string | null;
}
const columns = `o.*,o.amount::text AS amount,o.expires_at<=CURRENT_TIMESTAMP AS expired,a.account_number AS "accountNumber"`;
async function row(client: PoolClient, tenant: string, id: string, lock = false) {
    const result = await client.query<Operation & {
        expired: boolean;
    }>(`SELECT ${columns} FROM customer_account_operations o
 JOIN customer_accounts a ON a.tenant_id=o.tenant_id AND a.id=o.account_id WHERE o.tenant_id=$1 AND o.id=$2 ${lock ? 'FOR UPDATE OF o' : ''}`, [tenant, id]);
    if (!result.rows[0])
        fail(404, 'ACCOUNT_OPERATION_NOT_FOUND', 'Solicitud no encontrada.');
    return result.rows[0];
}
function requirePermission(req: Request, kind: Operation['kind'], action: 'request' | 'approve' | 'execute') {
    const permission = kind === 'DEPOSIT_APPROVAL' ? `accounts.deposits.${action === 'request' ? 'create' : action}` : `accounts.reversals.${action}`;
    if (!hasPermission(authOf(req), permission))
        fail(403, 'ACCOUNT_OPERATION_FORBIDDEN', 'No tienes permiso para realizar esta acción.');
}
async function checkActor(client: PoolClient, req: Request, op: Pick<Operation, 'account_id' | 'client_id' | 'kind'>, release = false) {
    const auth = authOf(req);
    await assertCommercialAccess(client, auth.tenantId, release ? 'RELEASE' : op.kind === 'DEPOSIT_APPROVAL' ? 'NEW_ACTIVITY' : 'REVERSAL');
    const account = await readDepositAccount(client, auth.tenantId, op.account_id);
    if (!await classAuthorized(client, auth.tenantId, account.regulatory_class))
        fail(409, 'ACCOUNT_AUTHORIZATION_REQUIRED', 'La institución tiene bloqueadas las nuevas operaciones de este tipo.');
    await client.query('SELECT account_operation_actor_check_165($1,$2,$3,$4,$5)', [auth.tenantId, op.account_id, op.client_id, auth.userId, op.kind === 'DEPOSIT_REVERSAL']);
    return account;
}
export async function expireAccountOperations(tenantId: string) {
    return repository.withTenant(tenantId, async (client) => Number((await client.query('SELECT account_operations_expire_165($1,100) AS count', [tenantId])).rows[0].count));
}
export async function operationDetail(req: Request) {
    const a = authOf(req);
    return repository.withTenant(a.tenantId, async (c) => {
        const o = await row(c, a.tenantId, String(req.params.operationId));
        const events = await c.query('SELECT previous_status,status,actor_id,reason,recorded_at FROM customer_account_operation_events WHERE tenant_id=$1 AND operation_id=$2 ORDER BY recorded_at,id', [a.tenantId, o.id]);
        const voucher = await c.query('SELECT voucher_number,snapshot,snapshot_sha256 FROM customer_account_operation_vouchers WHERE tenant_id=$1 AND operation_id=$2', [a.tenantId, o.id]);
        if (req.query?.print === '1') {
            if (!voucher.rows[0])
                fail(404, 'ACCOUNT_OPERATION_VOUCHER_NOT_FOUND', 'El comprobante no está disponible.');
            await audit(c, a.tenantId, a.userId, 'ACCOUNT_REVERSAL_VOUCHER_VIEWED', 'customer-account', o.account_id, { operationId: o.id });
        }
        return { ...o, status: o.expired && ['PENDING', 'APPROVED'].includes(o.status) ? 'EXPIRED' : o.status, events: events.rows, voucher: voucher.rows[0] ?? null };
    });
}
export async function listOperations(req: Request) {
    const a = authOf(req);
    return repository.withTenant(a.tenantId, async (c) => {
        const account = req.params.accountId ? String(req.params.accountId) : null;
        const filter=operationListSchema.parse(req.query??{});
        const limited=assignedPortfolioOnly(req);
        const total=Number((await c.query(`SELECT count(*) FROM customer_account_operations o JOIN customer_accounts a ON a.tenant_id=o.tenant_id AND a.id=o.account_id
 WHERE o.tenant_id=$1 AND ($2::uuid IS NULL OR o.account_id=$2) AND ($3::boolean=false OR ${ACCOUNT_IN_PORTFOLIO_SQL('a','$4::uuid')})`,[a.tenantId,account,limited,a.userId])).rows[0].count);
        const result = await c.query(`SELECT ${columns},CASE WHEN o.status IN ('PENDING','APPROVED') AND o.expires_at<=now() THEN 'EXPIRED' ELSE o.status END AS status
 FROM customer_account_operations o JOIN customer_accounts a ON a.tenant_id=o.tenant_id AND a.id=o.account_id
 WHERE o.tenant_id=$1 AND ($2::uuid IS NULL OR o.account_id=$2) AND ($5::boolean=false OR ${ACCOUNT_IN_PORTFOLIO_SQL('a','$6::uuid')}) ORDER BY o.requested_at DESC,o.id DESC LIMIT $3 OFFSET $4`, [a.tenantId, account,filter.pageSize,(filter.page-1)*filter.pageSize,limited,a.userId]);
        return { items: result.rows,total,page:filter.page,pageSize:filter.pageSize };
    });
}
export async function requestOperation(req: Request) {
    const a = authOf(req), data = operationRequestSchema.parse(req.body), accountId = String(req.params.accountId);
    requirePermission(req, data.kind, 'request');
    const print = fingerprint(['ACCOUNT_OPERATION', accountId, a.userId, data]);
    await assertDecisionAllowed(req, accountId, 'OPERATION_REQUEST');
    const id = await repository.withTenant(a.tenantId, async (c) => {
        await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,165))', [`${a.tenantId}:operation:${data.idempotencyKey}`]);
        const existing = (await c.query<Operation>('SELECT * FROM customer_account_operations WHERE tenant_id=$1 AND idempotency_key=$2', [a.tenantId, data.idempotencyKey])).rows[0];
        if (existing) {
            if (existing.request_fingerprint !== print)
                fail(409, 'IDEMPOTENCY_CONFLICT', 'La clave corresponde a otra solicitud.');
            return existing.id;
        }
        const account = await checkActor(c, req, { account_id: accountId, client_id: data.holderClientId, kind: data.kind });
        if (data.kind === 'DEPOSIT_APPROVAL')
            await assertDepositable(c, a.tenantId, account, data.holderClientId, data.amount, 'request-only');
        const originalTable = data.kind === 'DEPOSIT_REVERSAL' ? 'customer_account_deposits' : 'customer_account_withdrawals';
        if (data.originalId) {
            const original = (await c.query(`SELECT account_id,client_id,amount::text,currency,account_movement_id FROM ${originalTable}
 WHERE tenant_id=$1 AND id=$2 ${data.kind === 'WITHDRAWAL_REVERSAL' ? "AND status='EXECUTED'" : ''}`, [a.tenantId, data.originalId])).rows[0];
            if (!original || original.account_id !== accountId || original.client_id !== data.holderClientId || original.amount !== data.amount || original.currency !== account.currency)
                fail(422, 'ACCOUNT_REVERSAL_ORIGINAL_INVALID', 'El reverso debe corresponder al importe completo de la operación original.');
            if ((await c.query('SELECT id FROM customer_account_movements WHERE tenant_id=$1 AND reversal_of=$2', [a.tenantId, original.account_movement_id])).rowCount)
                fail(409, 'ACCOUNT_MOVEMENT_ALREADY_REVERSED', 'La operación ya tiene una compensación.');
        }
        const id = randomUUID();
        const expiry = (await c.query(`SELECT to_char(least(now()+interval '8 hours',((now() AT TIME ZONE timezone)::date+1)::timestamp AT TIME ZONE timezone)
 AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS value FROM financial_organizations_177 WHERE id=$1`, [a.tenantId])).rows[0].value;
        let holdId: string | null = null, status = data.reviewOnly ? 'REVIEW_REQUIRED' : 'PENDING';
        if (data.kind === 'DEPOSIT_REVERSAL' && !data.reviewOnly) {
            await c.query('SELECT id FROM customer_accounts WHERE tenant_id=$1 AND id=$2 FOR UPDATE', [a.tenantId, accountId]);
            const balance = await balanceSnapshot(c, a.tenantId, accountId);
            // Exact decimal comparison delegated to PostgreSQL; retain an auditable case instead of overdraft.
            const enough = (await c.query('SELECT $1::numeric >= $2::numeric AS value', [balance.availableBalance, data.amount])).rows[0].value;
            if (!enough)
                status = 'REVIEW_REQUIRED';
            else
                holdId = (await reserveFunds(c, { tenantId: a.tenantId, accountId, amount: data.amount, currency: account.currency, actorId: a.userId,
                    reason: data.reason, sourceModule: 'accounts', sourceType: 'account_cash_reversal', sourceId: id, expiresAt: expiry, idempotencyKey: id })).id;
        }
        await c.query(`INSERT INTO customer_account_operations(id,tenant_id,account_id,client_id,kind,original_deposit_id,original_withdrawal_id,
 amount,currency,status,reason,evidence,hold_id,expires_at,requested_by,idempotency_key,request_fingerprint)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8::numeric,$9,$10,$11,$12,$13,$14,$15,$16,$17)`, [id, a.tenantId, accountId, data.holderClientId, data.kind,
            data.kind === 'DEPOSIT_REVERSAL' ? data.originalId : null, data.kind === 'WITHDRAWAL_REVERSAL' ? data.originalId : null,
            data.amount, account.currency, status, data.reason, data.evidence, holdId, expiry, a.userId, data.idempotencyKey, print]);
        await audit(c, a.tenantId, a.userId, status === 'REVIEW_REQUIRED' ? 'ACCOUNT_REVERSAL_REGULARIZATION_REQUIRED' : 'ACCOUNT_OPERATION_REQUESTED', 'customer-account', accountId, { operationId: id, kind: data.kind, status, amount: data.amount });
        return id;
    });
    return repository.withTenant(a.tenantId, c => row(c, a.tenantId, id));
}
function current(o: Operation & {
    expired: boolean;
}, version: number, states: string[]) {
    if (o.expired)
        fail(409, 'ACCOUNT_OPERATION_EXPIRED', 'La solicitud venció; prepara una nueva.');
    if (o.version !== version)
        fail(409, 'ACCOUNT_OPERATION_VERSION_CONFLICT', 'La solicitud cambió; actualiza la pantalla.');
    if (!states.includes(o.status))
        fail(409, 'ACCOUNT_OPERATION_TRANSITION_INVALID', 'La solicitud no admite esta acción.');
}
export async function decideOperation(req: Request, action: 'approve' | 'reject' | 'cancel') {
    const a = authOf(req), id = String(req.params.operationId), data = operationDecisionSchema.parse(req.body);
    await expireAccountOperations(a.tenantId);
    await repository.withTenant(a.tenantId, async (c) => {
        const o = await row(c, a.tenantId, id, true);
        requirePermission(req, o.kind, action === 'cancel' ? 'request' : 'approve');
        current(o, data.version, action === 'cancel' ? ['PENDING', 'APPROVED', 'REVIEW_REQUIRED'] : ['PENDING']);
        await checkActor(c, req, o, action !== 'approve');
        if (action !== 'cancel' && o.requested_by === a.userId)
            fail(403, 'ACCOUNT_OPERATION_SELF_APPROVAL', 'Debe decidir otra persona.');
        if (action === 'cancel' && o.requested_by !== a.userId)
            fail(403, 'ACCOUNT_OPERATION_CANCEL_FORBIDDEN', 'Solo el solicitante puede cancelar su solicitud.');
        if (action !== 'approve' && o.hold_id)
            await releaseReserve(c, { tenantId: a.tenantId, holdId: o.hold_id, actorId: a.userId, reason: data.reason });
        await c.query(action === 'cancel' ? `UPDATE customer_account_operations SET status='CANCELLED',closed_by=$3,close_reason=$4,version=version+1 WHERE tenant_id=$1 AND id=$2` :
            `UPDATE customer_account_operations SET status='${action === 'approve' ? 'APPROVED' : 'REJECTED'}',decided_by=$3,decided_at=now(),decision_reason=$4,version=version+1 WHERE tenant_id=$1 AND id=$2`, [a.tenantId, id, a.userId, data.reason]);
        await audit(c, a.tenantId, a.userId, `ACCOUNT_OPERATION_${action.toUpperCase()}`, 'customer-account', o.account_id, { operationId: id, reason: data.reason });
    });
    return operationDetail(req);
}
export async function executeOperation(req: Request) {
    const a = authOf(req), id = String(req.params.operationId), data = operationExecuteSchema.parse(req.body);
    const print = fingerprint(['ACCOUNT_OPERATION_EXECUTE', id, a.userId, data.cashSessionId, [...data.lines].sort((x, y) => x.denominationId.localeCompare(y.denominationId)), data.evidence]);
    const replayed = await repository.withTenant(a.tenantId, async (c) => {
        await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,165))', [`${a.tenantId}:operation-execute:${data.idempotencyKey}`]);
        const used = (await c.query<Operation>('SELECT * FROM customer_account_operations WHERE tenant_id=$1 AND execution_key=$2', [a.tenantId, data.idempotencyKey])).rows[0];
        if (used) {
            if (used.id !== id || used.execution_fingerprint !== print)
                fail(409, 'IDEMPOTENCY_CONFLICT', 'La clave corresponde a otra ejecución.');
            requirePermission(req, used.kind, 'execute');
            return true;
        }
        const o = await row(c, a.tenantId, id, true);
        requirePermission(req, o.kind, 'execute');
        current(o, data.version, ['APPROVED']);
        if (o.decided_by === a.userId)
            fail(403, 'ACCOUNT_OPERATION_SELF_APPROVAL', 'Quien aprueba no ejecuta la operación.');
        const account = await checkActor(c, req, o);
        const values: unknown[] = [a.tenantId, id, a.userId, data.evidence, data.idempotencyKey, print];
        if (o.kind === 'DEPOSIT_APPROVAL') {
            const payload = depositCreateSchema.parse({ depositorClientId: o.client_id, amount: o.amount, cashSessionId: data.cashSessionId, receivedLines: data.lines,
                changeLines: [], description: o.reason.slice(0, 300), idempotencyKey: data.idempotencyKey });
            const depositId = await executeDepositInTransaction(c, a, o.account_id, payload, depositFingerprint(o.account_id, a.userId, payload), o.id);
            values.push(depositId);
            await c.query(`UPDATE customer_account_operations SET status='EXECUTED',executed_by=$3,executed_at=now(),cash_confirmed=true,
 execution_evidence=$4,execution_key=$5,execution_fingerprint=$6,deposit_id=$7,version=version+1 WHERE tenant_id=$1 AND id=$2`, values);
        }
        else {
            const originalTable = o.kind === 'DEPOSIT_REVERSAL' ? 'customer_account_deposits' : 'customer_account_withdrawals';
            const original = (await c.query(`SELECT account_movement_id,accounting_event_id,cash_movement_id,cash_session_id FROM ${originalTable} WHERE tenant_id=$1 AND id=$2`, [a.tenantId, o.original_deposit_id ?? o.original_withdrawal_id])).rows[0];
            // Only current custody in the original cash branch; inverse GL keeps original dimensions.
            const originalBranch = (await c.query('SELECT branch_id FROM cash_sessions WHERE tenant_id=$1 AND id=$2', [a.tenantId, original.cash_session_id])).rows[0].branch_id;
            const cash = o.kind === 'DEPOSIT_REVERSAL' ? await deliverAccountWithdrawal(c, { tenantId: a.tenantId, actorId: a.userId, withdrawalId: id, accountNumber: account.account_number,
                currency: o.currency, amount: o.amount, cashSessionId: data.cashSessionId, deliveredLines: data.lines, reversal: { evidence: data.evidence } }) :
                await receiveAccountDeposit(c, { tenantId: a.tenantId, actorId: a.userId, depositId: id, accountNumber: account.account_number,
                    currency: o.currency, amount: o.amount, cashSessionId: data.cashSessionId, receivedLines: data.lines, changeLines: [], reversal: { evidence: data.evidence } });
            if (cash.branchId !== originalBranch)
                fail(409, 'ACCOUNT_REVERSAL_BRANCH_MISMATCH', 'La devolución debe registrarse en la sucursal de caja original.');
            const inverse = await reverseAccountingEvent(c, { tenantId: a.tenantId, operationType: o.kind === 'DEPOSIT_REVERSAL' ? 'CUSTOMER_ACCOUNT_DEPOSIT' : 'CUSTOMER_ACCOUNT_WITHDRAWAL',
                sourceType: 'cash_movement', sourceId: original.cash_movement_id, actorId: a.userId, reason: o.reason, operationalDate: cash.operationalDate });
            if (!inverse.reversed || !inverse.reversalEventId)
                fail(409, 'ACCOUNT_REVERSAL_NOT_POSTED', 'La operación original no admite este reverso.');
            const voucher = await allocateCommercialNumber(c, a.tenantId, 'ACCOUNT_VOUCHER', cash.operationalDate);
            const movement = await postMovement(c, { tenantId: a.tenantId, accountId: o.account_id, movementType: o.kind === 'DEPOSIT_REVERSAL' ? 'CASH_DEPOSIT' : 'CASH_WITHDRAWAL',
                direction: o.kind === 'DEPOSIT_REVERSAL' ? 'DEBIT' : 'CREDIT', amount: o.amount, currency: o.currency, operationalDate: cash.operationalDate, actorId: a.userId,
                sourceModule: 'accounts', sourceType: 'account_cash_reversal', sourceId: id, idempotencyKey: id, description: o.reason.slice(0, 500),
                accountingEventId: inverse.reversalEventId, reversalOf: original.account_movement_id, consumedHoldId: o.hold_id,
                documentReferences: [{ kind: 'ACCOUNT_VOUCHER', reference: voucher }, { kind: 'CASH_OPERATION', reference: cash.sequenceCode }] });
            values.push(cash.cashMovementId, inverse.reversalEventId, movement.id, cash.sequenceCode, cash.operationalDate);
            await c.query(`UPDATE customer_account_operations SET status='EXECUTED',executed_by=$3,executed_at=now(),cash_confirmed=true,
 execution_evidence=$4,execution_key=$5,execution_fingerprint=$6,cash_movement_id=$7,accounting_event_id=$8,account_movement_id=$9,
 cash_sequence_code=$10,operational_date=$11::date,version=version+1 WHERE tenant_id=$1 AND id=$2`, values);
            const balance = await balanceSnapshot(c, a.tenantId, o.account_id);
            const voucherContext = (await c.query(`SELECT coalesce(org.legal_name,org.name) AS company,org.tax_id AS tax_id,
 (SELECT name FROM branches WHERE tenant_id=$1 AND id=$2) AS branch,
 (SELECT name FROM users WHERE id=$3) AS cashier,
 (SELECT code FROM cash_registers WHERE tenant_id=$1 AND id=$4) AS register,
 (SELECT ${clientNameSql('holder_client')} FROM clients holder_client WHERE holder_client.tenant_id=$1 AND holder_client.id=$5) AS holder,
 to_char(CURRENT_TIMESTAMP AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"') AS recorded_at
 FROM financial_organizations_177 org WHERE org.id=$1`, [a.tenantId, cash.branchId, a.userId, cash.cashRegisterId, o.client_id])).rows[0];
            await c.query(`INSERT INTO customer_account_operation_vouchers(tenant_id,operation_id,voucher_number,snapshot,snapshot_sha256,issued_by)
 VALUES($1,$2,$3,$4::jsonb,repeat('0',64),$5)`, [a.tenantId, id, voucher, JSON.stringify({ documentType: o.kind, voucherNumber: voucher,
                    companyName: voucherContext.company, companyTaxId: voucherContext.tax_id, branchName: voucherContext.branch, cashierName: voucherContext.cashier, registerCode: voucherContext.register, holderName: voucherContext.holder, recordedAt: voucherContext.recorded_at,
                    accountNumber: account.account_number, originalId: o.original_deposit_id ?? o.original_withdrawal_id, amount: o.amount, currency: o.currency,
                    cashOperationCode: cash.sequenceCode, operationalDate: cash.operationalDate, reason: o.reason, evidence: data.evidence,
                    ledgerBalanceAfter: balance.ledgerBalance, accountingEventId: inverse.reversalEventId, recordedBy: a.userId }), a.userId]);
        }
        await audit(c, a.tenantId, a.userId, 'ACCOUNT_OPERATION_EXECUTED', 'customer-account', o.account_id, { operationId: id, kind: o.kind });
        return false;
    });
    return { replayed, ...await operationDetail(req) };
}
