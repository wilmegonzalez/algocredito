import type { PoolClient } from 'pg';
import type { DetailedReportFilters } from './reports.schemas.js';

export async function readBankReconciliationReport(
  client: PoolClient, tenantId: string, filters: DetailedReportFilters, page: number, limit: number
) {
  // As in Contabilidad → Bancos, statements compare the submitted statement
  // balance against the posted GL for that bank's account through the cutoff.
  // Imported credits are evidence. A deposit link is not a closed GL match.
  const { rows: [schema] } = await client.query(
    "SELECT to_regclass('public.bank_statement_details_221') IS NOT NULL AS available, to_regclass('public.bank_statement_matches_221') IS NOT NULL AS matches"
  );
  const events = schema?.matches ? `
    SELECT e.*,b.name,b.currency,(e.created_at AT TIME ZONE b.timezone)::date AS day
    FROM bank_statement_matches_221 e
    JOIN bank_statement_details_221 d ON (d.tenant_id,d.import_id,d.branch_id)=(e.tenant_id,e.import_id,e.branch_id)
    JOIN banks b ON (b.tenant_id,b.id,b.branch_id)=(d.tenant_id,d.bank_account_id,d.branch_id)
    WHERE e.tenant_id=$1 AND e.created_at<b.observed_before` : '';
  const actions = schema?.matches ? `
    UNION ALL
    SELECT e.id,e.name,e.currency,e.day,'Historial de conciliación',
      CASE e.action WHEN 'AUTO' THEN 'Propuesta automática' WHEN 'MANUAL' THEN 'Propuesta manual'
        WHEN 'APPROVE' THEN 'Aprobada' WHEN 'REJECT' THEN 'Rechazada' WHEN 'REVERSE' THEN 'Revertida' END,
      NULL::text,NULL::int,NULL::numeric,NULL::numeric,NULL::numeric,NULL::numeric,NULL::numeric,
      NULL::numeric,NULL::numeric,NULL::numeric,NULL::text,NULL::int,coalesce(e.proposal_id,e.id)::text
    FROM match_events e WHERE e.day BETWEEN $2::date AND $3::date` : '';
  const matchSource = schema?.matches ? `
    SELECT p.import_id,p.id,p.bank_ids,p.ledger_ids,
      EXISTS(SELECT 1 FROM match_events e
        WHERE e.tenant_id=p.tenant_id AND e.proposal_id=p.id AND e.action='APPROVE') AS approved
    FROM match_events p WHERE p.action IN ('MANUAL','AUTO')
      AND NOT EXISTS(SELECT 1 FROM match_events e
        WHERE e.tenant_id=p.tenant_id AND e.proposal_id=p.id AND e.action IN ('REJECT','REVERSE'))`
    : 'SELECT NULL::uuid AS import_id, NULL::uuid AS id, NULL::text[] AS bank_ids, NULL::uuid[] AS ledger_ids, false AS approved WHERE false';
  const integralRows = schema?.available ? `
    UNION ALL
    SELECT d.import_id, b.name, b.currency, d.period_end, 'Extracto importado', 'Evidencia validada',
      NULL::text, 1, NULL::numeric, d.closing_balance, coalesce(gl.amount,0),
      d.closing_balance-coalesce(gl.amount,0), d.opening_balance, NULL::numeric, NULL::numeric, NULL::numeric, NULL::text, NULL::int, NULL::text
    FROM banks b JOIN bank_statement_details_221 d
      ON d.tenant_id=b.tenant_id AND d.bank_account_id=b.id AND d.branch_id=b.branch_id
    JOIN bank_statement_imports i ON (i.tenant_id,i.id)=(d.tenant_id,d.import_id) AND i.created_at<b.observed_before
    LEFT JOIN LATERAL (SELECT sum(l.amount) AS amount FROM ledger l WHERE l.bank_id=b.id AND l.date<=d.period_end) gl ON true
    WHERE d.period_end BETWEEN $2::date AND $3::date
    UNION ALL
    SELECT md5(d.import_id::text || ':' || s."transactionId")::uuid, b.name, b.currency, s.date, 'Movimiento de extracto',
      CASE WHEN m.approved THEN 'Conciliada' WHEN m.id IS NOT NULL THEN 'Pendiente de aprobación' ELSE 'Sin vínculo en extracto' END,
      s.reference, 1, s.credit-s.debit, NULL, NULL, NULL, NULL, s.debit, s.credit, s.balance, s."transactionId", CASE WHEN NOT coalesce(m.approved,false) THEN $3::date-s.date END, m.id::text
    FROM banks b JOIN bank_statement_details_221 d
      ON d.tenant_id=b.tenant_id AND d.bank_account_id=b.id AND d.branch_id=b.branch_id
    JOIN bank_statement_imports i ON (i.tenant_id,i.id)=(d.tenant_id,d.import_id) AND i.created_at<b.observed_before
    CROSS JOIN LATERAL jsonb_to_recordset(d.movements) s("transactionId" text, date date, reference text, credit numeric, debit numeric, balance numeric)
    LEFT JOIN active_matches m ON m.import_id=d.import_id AND s."transactionId"=ANY(m.bank_ids)
    WHERE s.date BETWEEN $2::date AND $3::date` : '';
  const query = `WITH banks AS (
    SELECT b.*,o.timezone,(($3::date+1)::timestamp AT TIME ZONE o.timezone) AS observed_before
    FROM accounting_bank_accounts b JOIN financial_organizations_177 o ON o.id=b.tenant_id
    WHERE b.tenant_id=$1 AND ($4::uuid IS NULL OR b.branch_id=$4)
      AND ($5='' OR b.name ILIKE '%'||$5||'%')
  ), ${events ? `match_events AS (${events}), ` : ''}active_matches AS (${matchSource}), ledger AS (
    SELECT b.id AS bank_id, l.id AS line_id, l.debit-l.credit AS amount, e.operational_date AS date,
      e.entry_number::text AS reference
    FROM banks b
    JOIN accounting_journal_lines l ON l.tenant_id=b.tenant_id AND l.account_id=b.gl_account_id AND l.branch_id=b.branch_id
    JOIN accounting_journal_entries e ON e.tenant_id=l.tenant_id AND e.id=l.entry_id AND e.currency=b.currency
    WHERE e.entry_kind='POSTING' AND e.operational_date<=$3::date AND e.posted_at<b.observed_before
  ), statement_rows AS (
    SELECT r.id, b.name AS "bankName", b.currency, r.statement_date AS date,
      'Corte bancario' AS source, CASE WHEN r.closed_at<b.observed_before THEN 'Cerrado' ELSE 'Abierto' END AS status,
      NULL::text AS reference, NULL::int AS imports, NULL::numeric AS amount,
      r.statement_balance AS "statementBalance", coalesce(gl.amount,0) AS "ledgerBalance",
      r.statement_balance-coalesce(gl.amount,0) AS difference, NULL::text AS "matchId"
    FROM banks b JOIN accounting_bank_reconciliations r ON r.tenant_id=b.tenant_id AND r.bank_account_id=b.id
    LEFT JOIN LATERAL (SELECT sum(l.amount) AS amount FROM ledger l WHERE l.bank_id=b.id AND l.date<=r.statement_date) gl ON true
    WHERE r.statement_date BETWEEN $2::date AND $3::date AND r.created_at<b.observed_before
  ), ledger_rows AS (
    SELECT l.line_id AS id, b.name AS "bankName", b.currency, l.date, 'Partida contable' AS source,
      CASE WHEN r.closed_at<b.observed_before OR a.approved THEN 'Conciliada' WHEN a.id IS NOT NULL THEN 'Pendiente de aprobación' WHEN r.id IS NOT NULL THEN 'Vinculada a corte abierto'
        ELSE 'Pendiente de conciliación' END AS status, l.reference, NULL::int AS imports, l.amount,
      NULL::numeric AS "statementBalance", NULL::numeric AS "ledgerBalance", NULL::numeric AS difference, a.id::text AS "matchId"
    FROM ledger l JOIN banks b ON b.id=l.bank_id
    LEFT JOIN accounting_bank_reconciliation_lines m ON m.tenant_id=b.tenant_id AND m.journal_line_id=l.line_id
      AND m.created_at<b.observed_before
    LEFT JOIN accounting_bank_reconciliations r ON r.tenant_id=m.tenant_id AND r.id=m.reconciliation_id AND r.bank_account_id=b.id
      AND r.created_at<b.observed_before
    LEFT JOIN active_matches a ON l.line_id=ANY(a.ledger_ids)
    WHERE l.date >= $2::date
  ), evidence_rows AS (
    SELECT s.id, b.name AS "bankName", b.currency, s.bank_date AS date, 'Crédito en extracto' AS source,
      CASE WHEN EXISTS (SELECT 1 FROM bank_statement_deposit_matches m WHERE m.tenant_id=s.tenant_id AND m.credit_id=s.id
        AND m.created_at<b.observed_before)
        THEN 'Evidencia vinculada a depósito' ELSE 'Evidencia sin vínculo de depósito' END AS status,
      s.transaction_id AS reference, coalesce(imports.count,0) AS imports, s.amount,
      NULL::numeric AS "statementBalance", NULL::numeric AS "ledgerBalance", NULL::numeric AS difference, NULL::text AS "matchId"
    FROM banks b JOIN bank_statement_credits s ON s.tenant_id=b.tenant_id AND s.bank_account_id=b.id AND s.branch_id=b.branch_id
    JOIN LATERAL (
      SELECT count(*)::int FROM bank_statement_import_credits i
      JOIN bank_statement_imports file ON (file.tenant_id,file.id)=(i.tenant_id,i.import_id)
      WHERE i.tenant_id=s.tenant_id AND i.credit_id=s.id AND file.created_at<b.observed_before
    ) imports ON imports.count>0
    WHERE s.bank_date BETWEEN $2::date AND $3::date
  ), report_rows AS (
    SELECT id,"bankName",currency,date,source,status,reference,imports,amount,"statementBalance","ledgerBalance",difference, NULL::numeric AS "openingBalance", NULL::numeric AS debit,
      NULL::numeric AS credit, NULL::numeric AS "runningBalance",
      NULL::text AS "transactionId",
      CASE WHEN source='Partida contable' AND status<>'Conciliada' THEN $3::date-original.date END AS "daysSinceMovement", "matchId"
    FROM (SELECT * FROM statement_rows UNION ALL SELECT * FROM ledger_rows UNION ALL SELECT * FROM evidence_rows) original
    ${integralRows}
    ${actions}
  )`;
  const values = [tenantId, filters.from, filters.to, filters.branchId || null, filters.search];
  const counters = (window: string) => `count(*)${window}::int AS "__total",
    count(*) FILTER (WHERE source='Partida contable' AND status='Conciliada')${window}::int AS "__ledgerMatched",
    count(*) FILTER (WHERE source='Partida contable' AND status<>'Conciliada')${window}::int AS "__ledgerPending",
    count(*) FILTER (WHERE source='Movimiento de extracto')${window}::int AS "__statementMovements",
    count(*) FILTER (WHERE source='Movimiento de extracto' AND status<>'Conciliada')${window}::int AS "__statementPending"`;
  const result = await client.query(`${query} SELECT id,"bankName",currency,date::text,source,status,reference,imports,
      amount,"statementBalance","ledgerBalance",difference,"openingBalance",debit,credit,"runningBalance",
      "transactionId","daysSinceMovement","matchId",${counters(' OVER()')}
    FROM report_rows ORDER BY report_rows.date DESC, source, id LIMIT $6 OFFSET $7`, [...values, limit, (page - 1) * limit]);
  const counts = result.rows[0] ?? (page > 1
    ? (await client.query(`${query} SELECT ${counters('')} FROM report_rows`, values)).rows[0] : undefined);
  return {
    total: counts?.__total ?? 0,
    rows: result.rows.map(({ __total, __ledgerMatched, __ledgerPending, __statementMovements, __statementPending, ...row }) => row),
    summary: [
      { label: 'Partidas del mayor conciliadas', value: counts?.__ledgerMatched ?? 0, type: 'integer' as const },
      { label: 'Partidas del mayor pendientes de cierre', value: counts?.__ledgerPending ?? 0, type: 'integer' as const },
      ...(schema?.available && schema.matches ? [
        { label: 'Movimientos de extractos validados', value: counts?.__statementMovements ?? 0, type: 'integer' as const },
        { label: 'Partidas bancarias pendientes', value: counts?.__statementPending ?? 0, type: 'integer' as const }
      ] : [{ label: 'Cobertura de extractos integrales', value: 'Requiere el candidato 221', type: 'text' as const }])
    ]
  };
}
