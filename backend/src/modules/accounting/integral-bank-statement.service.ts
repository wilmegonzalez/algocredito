import { createHash } from 'node:crypto';
import type { Request } from 'express';
import { assignedPortfolioOnly, authOf, uuid } from '../../shared/http/request-helpers.js';
import { audit } from '../../shared/utils.js';
import { assertAuthorizedBranch, branchContextOf } from '../branches/branch-access.service.js';
import { accountingRepository } from './accounting.repository.js';
import { integralStatementSchema, parseIntegralStatement } from './integral-bank-statement.rules.js';

export async function listIntegralStatements(req: Request) {
  const auth = authOf(req);
  const bankId = uuid.parse(req.query.bankAccountId);
  if (assignedPortfolioOnly(req)) throw { status: 403, code: 'STATEMENT_SCOPE', message: 'Se requiere alcance contable sobre la sucursal.' };
  return accountingRepository.withTenant(auth.tenantId, async client => {
    const bank = (await client.query('SELECT branch_id FROM accounting_bank_accounts WHERE tenant_id=$1 AND id=$2', [auth.tenantId, bankId])).rows[0];
    if (!bank) throw { status: 404, code: 'STATEMENT_BANK', message: 'Banco no encontrado.' };
    assertAuthorizedBranch(req, bank.branch_id);
    const { rows: [schema] } = await client.query("SELECT to_regclass('public.bank_statement_details_221') IS NOT NULL AS available");
    if (!schema.available) return { available: false, statements: [] };
    const { rows } = await client.query(`
      SELECT d.import_id AS id, d.period_start::text AS "from", d.period_end::text AS "to",
        d.opening_balance::text AS opening, d.closing_balance::text AS closing,
        jsonb_array_length(d.movements) AS count, i.currency, i.created_at AS "importedAt"
      FROM bank_statement_details_221 d
      JOIN bank_statement_imports i ON i.tenant_id=d.tenant_id AND i.id=d.import_id
      WHERE d.tenant_id=$1 AND d.bank_account_id=$2
      ORDER BY d.period_end DESC, d.import_id LIMIT 24`, [auth.tenantId, bankId]);
    return { available: true, statements: rows };
  });
}

export async function importIntegralStatement(req: Request) {
  const auth = authOf(req);
  if (assignedPortfolioOnly(req)) throw { status: 403, code: 'STATEMENT_SCOPE', message: 'Se requiere alcance contable sobre la sucursal.' };
  const data = integralStatementSchema.parse(req.body);
  const { csv, bankAccountId, from, to, opening, closing, delimiter, columns } = data;
  let movements: ReturnType<typeof parseIntegralStatement>;
  try {
    movements = parseIntegralStatement(data);
  } catch {
    throw { status: 400, code: 'STATEMENT_FORMAT', message: 'Revisa las columnas, fechas, importes, identificadores y saldos del extracto.' };
  }
  const hash = createHash('sha256').update(csv).digest('hex');
  const mapping = JSON.stringify({ delimiter, columns });
  const normalized = JSON.stringify(movements);
  return accountingRepository.withTenant(auth.tenantId, async client => {
    const { rows: [schema] } = await client.query("SELECT to_regclass('public.bank_statement_details_221') IS NOT NULL AS available");
    if (!schema.available) throw { status: 409, code: 'STATEMENT_SCHEMA', message: 'La importación requiere el esquema 221.' };
    const scope = branchContextOf(req);
    const { rows: [bank] } = await client.query(
      `SELECT branch_id, currency FROM accounting_bank_accounts
       WHERE tenant_id=$1 AND id=$2 AND is_active AND ($3::boolean OR branch_id=ANY($4::uuid[])) FOR UPDATE`,
      [auth.tenantId, bankAccountId, scope.canViewAll && !scope.branchId,
        scope.branchId ? [scope.branchId] : scope.allowedBranchIds]
    );
    if (!bank) throw { status: 404, code: 'STATEMENT_BANK', message: 'Banco no encontrado.' };
    assertAuthorizedBranch(req, bank.branch_id);
    if (movements.some(row => row.currency !== bank.currency)) {
      throw { status: 400, code: 'STATEMENT_CURRENCY', message: 'El extracto debe usar la moneda de la cuenta bancaria.' };
    }
    const { rows: [existing] } = await client.query(`
      SELECT i.id, coalesce(d.period_start=$4 AND d.period_end=$5 AND d.opening_balance=$6
        AND d.closing_balance=$7 AND d.mapping=$8::jsonb AND d.movements=$9::jsonb,false) AS replay
      FROM bank_statement_imports i
      LEFT JOIN bank_statement_details_221 d ON d.tenant_id=i.tenant_id AND d.import_id=i.id
      WHERE i.tenant_id=$1 AND i.bank_account_id=$2 AND i.file_sha256=$3`,
    [auth.tenantId, bankAccountId, hash, from, to, opening, closing, mapping, normalized]);
    if (existing?.replay) return { id: existing.id, replayed: true };
    if (existing) throw { status: 409, code: 'STATEMENT_DUPLICATE_FILE', message: 'El archivo ya está registrado con otra configuración.' };
    const { rows: [evidence] } = await client.query(`
      INSERT INTO bank_statement_imports(tenant_id,branch_id,bank_account_id,currency,file_sha256,csv_text,imported_by)
      VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
    [auth.tenantId, bank.branch_id, bankAccountId, bank.currency, hash, csv, auth.userId]);
    try {
      await client.query(`
        INSERT INTO bank_statement_details_221(tenant_id,import_id,branch_id,bank_account_id,
          period_start,period_end,opening_balance,closing_balance,mapping,movements)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [auth.tenantId, evidence.id, bank.branch_id, bankAccountId, from, to, opening, closing, mapping, normalized]);
    } catch (error) {
      const dbError = error as { code?: string; message?: string };
      switch (dbError.message) {
        case 'STATEMENT_TRANSACTION_EXISTS':
          throw { status: 409, code: dbError.message, message: 'Un identificador bancario ya fue importado para esta cuenta.' };
        case 'STATEMENT_PERIOD_OVERLAP':
          throw { status: 409, code: dbError.message, message: 'El período se superpone con otro extracto de esta cuenta.' };
        case 'STATEMENT_PERIOD_BALANCE':
          throw { status: 409, code: dbError.message, message: 'El saldo de apertura no coincide con el cierre del período contiguo.' };
        default: throw error;
      }
    }
    await audit(client, auth.tenantId, auth.userId, 'BANK_STATEMENT_IMPORTED', 'bank-statement',
      evidence.id, { rowCount: movements.length, sha256: hash, bankAccountId, branchId: bank.branch_id, from, to });
    return { id: evidence.id, replayed: false };
  });
}
