import type { Request } from 'express';
import type { PoolClient } from 'pg';
import { createHash } from 'node:crypto';
import { accountsRepository as repository } from './accounts.repository.js';
import { authOf, assignedPortfolioOnly } from '../../shared/http/request-helpers.js';
import { hasPermission } from '../../core/security/auth.middleware.js';
import { assertAuthorizedBranch } from '../branches/branch-access.service.js';
import { audit } from '../../shared/utils.js';
import { fail } from './account-gates.js';
import { statementImportSchema, parseStatement } from './bank-statement.rules.js';
import { normalizeBankRef } from './account-bank-deposit.rules.js';
import { z } from 'zod';
export function statementAuthority(req: Request) {
    const auth = authOf(req);
    if (!hasPermission(auth, 'accounting.view') || !hasPermission(auth, 'accounts.deposits.approve') || assignedPortfolioOnly(req))
        fail(403, 'STATEMENT_PERMISSION', 'Se requiere revisión de depósitos y consulta contable, sin alcance limitado a una cartera.');
    return auth;
}
async function selectedBank(client: PoolClient, req: Request, id: string) {
    const auth = statementAuthority(req);
    const b = (await client.query('SELECT id,branch_id,currency FROM accounting_bank_accounts WHERE tenant_id=$1 AND id=$2 AND is_active', [auth.tenantId, id])).rows[0];
    if (!b)
        fail(404, 'STATEMENT_BANK', 'Banco no encontrado.');
    assertAuthorizedBranch(req, b.branch_id);
    return b;
}
export async function importStatement(req: Request) {
    const auth = statementAuthority(req), data = statementImportSchema.parse(req.body);
    let rows;
    try {
        rows = parseStatement(data.csv);
    }
    catch {
        fail(400, 'STATEMENT_FORMAT', 'El CSV no cumple el formato: transaction_id,date,currency,amount,reference; hasta 1000 créditos, sin filas duplicadas.');
    }
    const sha = createHash('sha256').update(data.csv).digest('hex');
    return repository.withTenant(auth.tenantId, async (c) => {
        const b = await selectedBank(c, req, data.bankAccountId);
        await c.query('SELECT id FROM accounting_bank_accounts WHERE tenant_id=$1 AND id=$2 FOR UPDATE', [auth.tenantId, b.id]);
        if (rows.some(r => r.currency !== b.currency))
            fail(400, 'STATEMENT_CURRENCY', 'La moneda del extracto no coincide con el banco.');
        const old = (await c.query('SELECT id FROM bank_statement_imports WHERE tenant_id=$1 AND bank_account_id=$2 AND file_sha256=$3', [auth.tenantId, b.id, sha])).rows[0];
        if (old)
            return { id: old.id, replayed: true };
        const imp = (await c.query(`INSERT INTO bank_statement_imports(tenant_id,branch_id,bank_account_id,currency,file_sha256,csv_text,imported_by) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id`, [auth.tenantId, b.branch_id, b.id, b.currency, sha, data.csv, auth.userId])).rows[0];
        for (const row of rows.sort((a, b) => a.transactionId.localeCompare(b.transactionId))) {
            const existing = (await c.query('SELECT * FROM bank_statement_credits WHERE tenant_id=$1 AND bank_account_id=$2 AND transaction_id=$3', [auth.tenantId, b.id, row.transactionId])).rows[0];
            if (existing && (existing.bank_date.toString().slice(0, 10) !== row.date || existing.currency !== row.currency || existing.amount !== row.amount || normalizeBankRef(existing.reference) !== normalizeBankRef(row.reference)))
                fail(409, 'STATEMENT_TRANSACTION_CHANGED', 'Una transacción ya importada contiene datos distintos. No se sobrescribió el extracto.');
            const credit = existing ?? (await c.query(`INSERT INTO bank_statement_credits(tenant_id,branch_id,bank_account_id,transaction_id,bank_date,currency,amount,reference) VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`, [auth.tenantId, b.branch_id, b.id, row.transactionId, row.date, row.currency, row.amount, row.reference])).rows[0];
            await c.query('INSERT INTO bank_statement_import_credits(tenant_id,import_id,credit_id,branch_id) VALUES($1,$2,$3,$4)', [auth.tenantId, imp.id, credit.id, b.branch_id]);
        }
        await audit(c, auth.tenantId, auth.userId, 'BANK_STATEMENT_IMPORTED', 'bank-statement', imp.id, { rowCount: rows.length, sha256: sha, bankAccountId: b.id });
        return { id: imp.id, replayed: false };
    });
}
export async function statementReview(req: Request) {
    const auth = statementAuthority(req), id = z.string().uuid().parse(req.params.statementId);
    return repository.withTenant(auth.tenantId, async (c) => {
        const h = (await c.query('SELECT id,bank_account_id AS "bankAccountId",branch_id,created_at AS "createdAt" FROM bank_statement_imports WHERE tenant_id=$1 AND id=$2', [auth.tenantId, id])).rows[0];
        if (!h)
            fail(404, 'STATEMENT_NOT_FOUND', 'Extracto no encontrado.');
        await selectedBank(c, req, h.bankAccountId);
        const credits = (await c.query(`SELECT s.id,s.transaction_id AS "transactionId",s.bank_date::text AS date,s.amount::text,s.currency,s.reference,m.deposit_id AS "usedBy",EXISTS(SELECT 1 FROM accounting_bank_reconciliation_lines old
 JOIN accounting_bank_reconciliations rec ON rec.tenant_id=old.tenant_id AND rec.id=old.reconciliation_id
 JOIN accounting_journal_lines line ON line.tenant_id=old.tenant_id AND line.id=old.journal_line_id
 WHERE old.tenant_id=s.tenant_id AND rec.bank_account_id=s.bank_account_id AND old.bank_date=s.bank_date
 AND public.account_bank_ref_norm_189(old.bank_reference)=public.account_bank_ref_norm_189(s.reference)
 AND line.debit=s.amount AND line.currency=s.currency) AS "bankReconciled"
   FROM bank_statement_import_credits i JOIN bank_statement_credits s ON s.tenant_id=i.tenant_id AND s.id=i.credit_id
   LEFT JOIN bank_statement_deposit_matches m ON m.tenant_id=s.tenant_id AND m.credit_id=s.id WHERE i.tenant_id=$1 AND i.import_id=$2 ORDER BY s.bank_date,s.transaction_id`, [auth.tenantId, id])).rows;
        const candidates = (await c.query(`SELECT id,version,amount::text,currency,bank_reference AS reference,value_date::text AS date,registered_by AS "registeredBy" FROM customer_account_bank_deposits WHERE tenant_id=$1 AND bank_account_id=$2 AND status='RECEIVED' AND expires_at>current_timestamp AND reference_key=ANY($3::text[]) ORDER BY registered_at LIMIT 1001`, [auth.tenantId, h.bankAccountId, [...new Set(credits.map(r=>normalizeBankRef(r.reference)))]])).rows;
        if (candidates.length > 1000)
            fail(422, 'STATEMENT_SCOPE_TOO_LARGE', 'Hay demasiados depósitos pendientes para revisar este extracto.');
        return { ...h, credits: credits.map(r => {
                const possible = candidates.filter(d => normalizeBankRef(d.reference) === normalizeBankRef(r.reference));
                const exact = possible.filter(d => d.amount === r.amount && d.currency === r.currency && d.date === r.date);
                return { ...r, classification: (r.usedBy || r.bankReconciled) ? 'DUPLICATE' : exact.length === 1 && possible.length === 1 ? 'EXACT' : possible.length ? 'AMBIGUOUS' : 'UNMATCHED', candidates: possible.map(d => ({ ...d, canConfirm: exact.includes(d) && d.registeredBy !== auth.userId })).map(({ registeredBy, ...d }) => d) };
            }) };
    });
}
/** Locked after the canonical account/deposit locks; never an independent money transaction. */
export async function lockStatementCredit(c: PoolClient, req: Request, creditId: string, row: {
    id: string;
    bank_account_id: string;
    branch_id: string;
    currency: string;
    amount: string;
    bank_reference: string | null;
    value_date: string;
}) {
    const auth = statementAuthority(req);
    assertAuthorizedBranch(req, row.branch_id);
    const credit = (await c.query('SELECT *,bank_date::text AS date FROM bank_statement_credits WHERE tenant_id=$1 AND id=$2', [auth.tenantId, creditId])).rows[0];
    if (!credit || credit.bank_account_id !== row.bank_account_id || credit.currency !== row.currency || credit.amount !== row.amount || credit.date !== row.value_date || normalizeBankRef(credit.reference) !== normalizeBankRef(row.bank_reference))
        fail(409, 'STATEMENT_MISMATCH', 'La fila bancaria no coincide exactamente con este depósito.');
    await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,190))', [`${auth.tenantId}:${creditId}`]);
    // Exclude an already reconciled bank credit. A short shared table lock serializes
    // the check with the existing reconciliation writer without changing that writer.
    await c.query('LOCK TABLE accounting_bank_reconciliation_lines IN SHARE MODE');
    const reconciled=await c.query(`SELECT 1 FROM accounting_bank_reconciliation_lines old
      JOIN accounting_bank_reconciliations rec ON rec.tenant_id=old.tenant_id AND rec.id=old.reconciliation_id
      JOIN accounting_journal_lines line ON line.tenant_id=old.tenant_id AND line.id=old.journal_line_id
      WHERE old.tenant_id=$1 AND rec.bank_account_id=$2 AND old.bank_date=$3::date
        AND public.account_bank_ref_norm_189(old.bank_reference)=public.account_bank_ref_norm_189($4)
        AND line.debit=$5::numeric AND line.currency=$6 LIMIT 1`,[auth.tenantId,row.bank_account_id,credit.date,credit.reference,credit.amount,credit.currency]);
    if(reconciled.rowCount)fail(409,'STATEMENT_ALREADY_RECONCILED','El ingreso ya corresponde a un movimiento bancario conciliado. No se acreditará otra vez.');
    const used = (await c.query('SELECT deposit_id FROM bank_statement_deposit_matches WHERE tenant_id=$1 AND (credit_id=$2 OR deposit_id=$3)', [auth.tenantId, creditId, row.id])).rows;
    if (used.length)
        fail(409, 'STATEMENT_USED', 'La fila o el depósito ya tienen una correspondencia registrada.');
}
