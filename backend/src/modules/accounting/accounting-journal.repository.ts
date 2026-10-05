import type { PoolClient } from 'pg';

/**
 * Diario general (139): documentos de asiento manual y de apertura, y las
 * lecturas del Libro Diario.
 *
 * Un borrador vive en `accounting_manual_entries`, nunca en el diario: ninguna
 * consulta de saldos puede contarlo. Asentarlo lo hace la función de la base
 * `accounting_post_manual_entry_139`, que crea hecho, asiento y líneas en la
 * misma transacción y bajo las mismas guardas que cualquier hecho de negocio.
 */

export type ManualEntryType = 'MANUAL' | 'OPENING_BALANCE';
export type ManualEntryStatus = 'DRAFT' | 'POSTED' | 'CANCELED';

export interface ManualEntryLineInput {
  accountId: string;
  debit: string;
  credit: string;
  description?: string | null;
  branchId?: string | null;
  clientId?: string | null;
  loanId?: string | null;
  loanProductId?: string | null;
}

const MANUAL_ENTRY_COLUMNS = `
  documento.id, documento.branch_id AS "branchId", sucursal.name AS "branchName",
  documento.entry_type AS "entryType", documento.status,
  documento.accounting_date::text AS "accountingDate", documento.description,
  documento.currency, documento.correlation_id AS "correlationId",
  documento.idempotency_key AS "idempotencyKey", documento.version,
  documento.created_by AS "createdByUserId", creador.name AS "createdBy",
  documento.created_at AS "createdAt", documento.updated_at AS "updatedAt",
  documento.posted_by AS "postedByUserId", asentador.name AS "postedBy",
  documento.posted_at AS "postedAt", documento.journal_entry_id AS "journalEntryId",
  asiento.entry_number::text AS "entryNumber", asiento.status AS "journalStatus",
  asiento.reversed_by_entry_id AS "reversedByEntryId",
  documento.canceled_by AS "canceledByUserId", documento.canceled_at AS "canceledAt",
  documento.cancel_reason AS "cancelReason",
  coalesce(totales.debit, 0)::numeric(18,2)::text AS "totalDebit",
  coalesce(totales.credit, 0)::numeric(18,2)::text AS "totalCredit",
  coalesce(totales.lines, 0)::int AS "lineCount"`;

const MANUAL_ENTRY_JOINS = `
  FROM accounting_manual_entries documento
  JOIN branches sucursal ON sucursal.tenant_id = documento.tenant_id AND sucursal.id = documento.branch_id
  JOIN users creador ON creador.id = documento.created_by
  LEFT JOIN users asentador ON asentador.id = documento.posted_by
  LEFT JOIN accounting_journal_entries asiento
    ON asiento.tenant_id = documento.tenant_id AND asiento.id = documento.journal_entry_id
  LEFT JOIN LATERAL (
    SELECT sum(linea.debit) AS debit, sum(linea.credit) AS credit, count(*) AS lines
      FROM accounting_manual_entry_lines linea
     WHERE linea.tenant_id = documento.tenant_id AND linea.manual_entry_id = documento.id
  ) totales ON true`;

export interface ManualEntryRow {
  id: string;
  branchId: string;
  branchName: string;
  entryType: ManualEntryType;
  status: ManualEntryStatus;
  accountingDate: string;
  description: string;
  currency: string;
  correlationId: string | null;
  idempotencyKey: string;
  version: number;
  createdByUserId: string;
  createdBy: string;
  postedByUserId: string | null;
  journalEntryId: string | null;
  entryNumber: string | null;
  journalStatus: string | null;
  reversedByEntryId: string | null;
  totalDebit: string;
  totalCredit: string;
  lineCount: number;
}

export async function manualEntries(
  client: PoolClient,
  input: {
    tenantId: string;
    branchId: string | null;
    status?: ManualEntryStatus;
    entryType?: ManualEntryType;
    from?: string;
    to?: string;
  }
) {
  const result = await client.query(
    `SELECT ${MANUAL_ENTRY_COLUMNS}
     ${MANUAL_ENTRY_JOINS}
     WHERE documento.tenant_id = $1
       AND ($2::uuid IS NULL OR documento.branch_id = $2)
       AND ($3::varchar IS NULL OR documento.status = $3)
       AND ($4::varchar IS NULL OR documento.entry_type = $4)
       AND ($5::date IS NULL OR documento.accounting_date >= $5::date)
       AND ($6::date IS NULL OR documento.accounting_date <= $6::date)
     ORDER BY documento.status = 'DRAFT' DESC, documento.accounting_date DESC, documento.created_at DESC
     LIMIT 500`,
    [
      input.tenantId, input.branchId, input.status ?? null, input.entryType ?? null,
      input.from ?? null, input.to ?? null
    ]
  );
  return result.rows as ManualEntryRow[];
}

export async function manualEntryById(
  client: PoolClient,
  tenantId: string,
  manualEntryId: string,
  lock = false
) {
  if (lock) {
    await client.query(
      `SELECT id FROM accounting_manual_entries WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
      [tenantId, manualEntryId]
    );
  }
  const result = await client.query(
    `SELECT ${MANUAL_ENTRY_COLUMNS}
     ${MANUAL_ENTRY_JOINS}
     WHERE documento.tenant_id = $1 AND documento.id = $2`,
    [tenantId, manualEntryId]
  );
  return result.rows[0] as ManualEntryRow | undefined;
}

export async function manualEntryByIdempotencyKey(
  client: PoolClient,
  tenantId: string,
  idempotencyKey: string
) {
  const result = await client.query(
    `SELECT id FROM accounting_manual_entries WHERE tenant_id = $1 AND idempotency_key = $2`,
    [tenantId, idempotencyKey]
  );
  return result.rows[0] as { id: string } | undefined;
}

export async function manualEntryLines(client: PoolClient, tenantId: string, manualEntryId: string) {
  const result = await client.query(
    `SELECT linea.id, linea.line_number AS "lineNumber", linea.account_id AS "accountId",
            cuenta.code AS "accountCode", cuenta.name AS "accountName",
            cuenta.account_type AS "accountType",
            linea.debit::text AS debit, linea.credit::text AS credit, linea.currency,
            linea.transaction_amount::text AS "transactionAmount",
            linea.exchange_rate::text AS "exchangeRate", linea.description,
            linea.branch_id AS "branchId", sucursal.name AS "branchName",
            linea.client_id AS "clientId", linea.loan_id AS "loanId",
            prestamo.loan_number AS "loanNumber", linea.loan_product_id AS "loanProductId"
       FROM accounting_manual_entry_lines linea
       JOIN accounting_chart_of_accounts cuenta
         ON cuenta.tenant_id = linea.tenant_id AND cuenta.id = linea.account_id
       LEFT JOIN branches sucursal ON sucursal.tenant_id = linea.tenant_id AND sucursal.id = linea.branch_id
       LEFT JOIN loans prestamo ON prestamo.tenant_id = linea.tenant_id AND prestamo.id = linea.loan_id
      WHERE linea.tenant_id = $1 AND linea.manual_entry_id = $2
      ORDER BY linea.line_number`,
    [tenantId, manualEntryId]
  );
  return result.rows;
}

export async function insertManualEntry(
  client: PoolClient,
  input: {
    tenantId: string;
    branchId: string;
    entryType: ManualEntryType;
    accountingDate: string;
    description: string;
    currency: string;
    idempotencyKey: string;
    actorId: string;
  }
) {
  const result = await client.query(
    `INSERT INTO accounting_manual_entries (
       tenant_id, branch_id, entry_type, accounting_date, description, currency,
       idempotency_key, created_by
     ) VALUES ($1,$2,$3,$4::date,$5,$6,$7,$8)
     ON CONFLICT (tenant_id, idempotency_key) DO NOTHING
     RETURNING id`,
    [
      input.tenantId, input.branchId, input.entryType, input.accountingDate,
      input.description, input.currency, input.idempotencyKey, input.actorId
    ]
  );
  return result.rows[0] as { id: string } | undefined;
}

export async function updateManualEntryHeader(
  client: PoolClient,
  input: {
    tenantId: string;
    manualEntryId: string;
    branchId: string;
    accountingDate: string;
    description: string;
  }
) {
  await client.query(
    `UPDATE accounting_manual_entries
        SET branch_id = $3, accounting_date = $4::date, description = $5
      WHERE tenant_id = $1 AND id = $2`,
    [input.tenantId, input.manualEntryId, input.branchId, input.accountingDate, input.description]
  );
}

/** Las líneas de un borrador se reemplazan enteras: es el documento que se edita. */
export async function replaceManualEntryLines(
  client: PoolClient,
  input: {
    tenantId: string;
    manualEntryId: string;
    currency: string;
    lines: ManualEntryLineInput[];
  }
) {
  await client.query(
    `DELETE FROM accounting_manual_entry_lines WHERE tenant_id = $1 AND manual_entry_id = $2`,
    [input.tenantId, input.manualEntryId]
  );
  let number = 0;
  for (const line of input.lines) {
    number += 1;
    await client.query(
      `INSERT INTO accounting_manual_entry_lines (
         tenant_id, manual_entry_id, line_number, account_id, debit, credit, currency,
         transaction_amount, exchange_rate, description, branch_id, client_id, loan_id, loan_product_id
       ) VALUES ($1,$2,$3,$4,$5::numeric,$6::numeric,$7,$5::numeric + $6::numeric,1,$8,$9,$10,$11,$12)`,
      [
        input.tenantId, input.manualEntryId, number, line.accountId, line.debit, line.credit,
        input.currency, line.description ?? null, line.branchId ?? null, line.clientId ?? null,
        line.loanId ?? null, line.loanProductId ?? null
      ]
    );
  }
}

export async function cancelManualEntry(
  client: PoolClient,
  input: { tenantId: string; manualEntryId: string; actorId: string; reason: string }
) {
  await client.query(
    `UPDATE accounting_manual_entries
        SET status = 'CANCELED', canceled_by = $3, canceled_at = CURRENT_TIMESTAMP, cancel_reason = $4
      WHERE tenant_id = $1 AND id = $2`,
    [input.tenantId, input.manualEntryId, input.actorId, input.reason]
  );
}

/** Asienta por la función de la base: maker-checker, cuadre, período y guardas. */
export async function postManualEntry(
  client: PoolClient,
  input: { tenantId: string; manualEntryId: string; actorId: string }
) {
  const result = await client.query(
    `SELECT accounting_post_manual_entry_139($1, $2, $3) AS "journalEntryId"`,
    [input.tenantId, input.manualEntryId, input.actorId]
  );
  return result.rows[0].journalEntryId as string;
}

// --- Libro Diario ---------------------------------------------------------

const JOURNAL_ENTRY_COLUMNS = `
  asiento.id, asiento.entry_number::text AS "entryNumber",
  asiento.operational_date::text AS "accountingDate",
  asiento.entry_type AS "entryType", asiento.source_module AS "sourceModule",
  asiento.operation_type AS "operationType", asiento.source_type AS "sourceType",
  asiento.source_id AS "sourceId", asiento.correlation_id AS "correlationId",
  asiento.idempotency_key AS "idempotencyKey", asiento.description, asiento.currency,
  asiento.amount::text AS amount, asiento.status,
  asiento.reversal_of_entry_id AS "reversalOfEntryId",
  asiento.reversed_by_entry_id AS "reversedByEntryId",
  asiento.branch_id AS "branchId", sucursal.name AS "branchName",
  asiento.created_by AS "createdByUserId", creador.name AS "createdBy",
  asiento.posted_by AS "postedByUserId", asentador.name AS "postedBy",
  asiento.posted_at AS "postedAt", asiento.period_id AS "periodId"`;

export async function journalBook(
  client: PoolClient,
  input: {
    tenantId: string;
    branchId: string | null;
    from: string;
    to: string;
    currency: string;
    entryType?: string;
    sourceModule?: string;
    offset: number;
    limit: number;
  }
) {
  const entries = await client.query(
    `SELECT ${JOURNAL_ENTRY_COLUMNS}
       FROM accounting_journal_entries asiento
       JOIN branches sucursal ON sucursal.tenant_id = asiento.tenant_id AND sucursal.id = asiento.branch_id
       JOIN users creador ON creador.id = asiento.created_by
       LEFT JOIN users asentador ON asentador.id = asiento.posted_by
      WHERE asiento.tenant_id = $1 AND asiento.entry_kind = 'POSTING'
        AND ($2::uuid IS NULL OR asiento.branch_id = $2)
        AND asiento.operational_date BETWEEN $3::date AND $4::date
        AND ($5::varchar IS NULL OR asiento.entry_type = $5)
        AND ($6::varchar IS NULL OR asiento.source_module = $6)
        AND asiento.currency = $9
      ORDER BY asiento.operational_date, asiento.entry_number
      OFFSET $7 LIMIT $8`,
    [
      input.tenantId, input.branchId, input.from, input.to, input.entryType ?? null,
      input.sourceModule ?? null, input.offset, input.limit, input.currency
    ]
  );
  const totals = await client.query(
    `SELECT count(DISTINCT asiento.id)::int AS entries,
            coalesce(sum(linea.debit), 0)::numeric(18,2)::text AS debit,
            coalesce(sum(linea.credit), 0)::numeric(18,2)::text AS credit
       FROM accounting_journal_entries asiento
       JOIN accounting_journal_lines linea
         ON linea.tenant_id = asiento.tenant_id AND linea.entry_id = asiento.id
      WHERE asiento.tenant_id = $1 AND asiento.entry_kind = 'POSTING'
        AND ($2::uuid IS NULL OR asiento.branch_id = $2)
        AND asiento.operational_date BETWEEN $3::date AND $4::date
        AND ($5::varchar IS NULL OR asiento.entry_type = $5)
        AND ($6::varchar IS NULL OR asiento.source_module = $6)
        AND asiento.currency = $7`,
    [input.tenantId, input.branchId, input.from, input.to, input.entryType ?? null, input.sourceModule ?? null, input.currency]
  );
  const ids = entries.rows.map((row) => row.id as string);
  const lineRows = ids.length
    ? (await client.query(
      `SELECT linea.entry_id AS "entryId", linea.id AS "lineId", cuenta.id AS "accountId",
              cuenta.code AS "accountCode", cuenta.name AS "accountName",
              linea.debit::text AS debit, linea.credit::text AS credit, linea.description,
              linea.branch_id AS "branchId", linea.loan_id AS "loanId",
              prestamo.loan_number AS "loanNumber", linea.client_id AS "clientId"
         FROM accounting_journal_lines linea
         JOIN accounting_chart_of_accounts cuenta
           ON cuenta.tenant_id = linea.tenant_id AND cuenta.id = linea.account_id
         LEFT JOIN loans prestamo ON prestamo.tenant_id = linea.tenant_id AND prestamo.id = linea.loan_id
        WHERE linea.tenant_id = $1 AND linea.entry_id = ANY($2::uuid[])
        ORDER BY linea.entry_id, linea.direction DESC, cuenta.code, linea.id`,
      [input.tenantId, ids]
    )).rows
    : [];
  const byEntry = new Map<string, unknown[]>();
  for (const line of lineRows) {
    const list = byEntry.get(line.entryId as string) ?? [];
    list.push(line);
    byEntry.set(line.entryId as string, list);
  }
  return {
    entries: entries.rows.map((row) => ({ ...row, lines: byEntry.get(row.id as string) ?? [] })),
    total: totals.rows[0] as { entries: number; debit: string; credit: string }
  };
}

// --- Períodos: cierre blando ---------------------------------------------

export async function softClosePeriod(
  client: PoolClient,
  input: { tenantId: string; periodId: string; actorId: string; reason: string }
) {
  const result = await client.query(
    `SELECT accounting_period_soft_close_139($1, $2, $3, $4) AS status`,
    [input.tenantId, input.periodId, input.actorId, input.reason]
  );
  return result.rows[0] as { status: string };
}

export async function softReopenPeriod(
  client: PoolClient,
  input: { tenantId: string; periodId: string; actorId: string; reason: string }
) {
  const result = await client.query(
    `SELECT accounting_period_soft_reopen_139($1, $2, $3, $4) AS status`,
    [input.tenantId, input.periodId, input.actorId, input.reason]
  );
  return result.rows[0] as { status: string };
}
