import type { PoolClient } from 'pg';
import { minorToMoneyText, moneyToMinor } from '../../shared/money.js';
import { clientNameSql } from '../../shared/client-display-name.js';
import { ACCOUNT_IN_PORTFOLIO_SQL } from '../accounts/account-portfolio-scope.js';
import type { DetailedReportFilters } from './reports.schemas.js';

export async function readDepositConcentration(
  client: PoolClient, tenantId: string, filter: DetailedReportFilters, page: number, limit: number, byGroup = false
) {
  if (byGroup) {
    const schema = await client.query<{ available: boolean }>("SELECT to_regclass('public.economic_group_versions') IS NOT NULL AS available");
    if (!schema.rows[0]?.available) return { rows: [], total: 0, summary: [
      { label: 'Fuente', type: 'text' as const, value: 'Requiere grupos económicos del esquema 218' }
    ] };
  }
  const groups = byGroup ? `latest_group AS (
    SELECT DISTINCT ON (group_id) group_id,name,valid_until,members FROM economic_group_versions
    WHERE tenant_id=$1 AND status='APPROVED' AND valid_from<=$6::date ORDER BY group_id,valid_from DESC
  ), membership AS (
    SELECT g.group_id,g.name,m."clientId" AS client_id FROM latest_group g
    CROSS JOIN LATERAL jsonb_to_recordset(g.members) m("clientId" uuid)
    WHERE g.valid_until IS NULL OR g.valid_until>$6::date
  ), ` : '';
  const source = `WITH ${groups}deposits AS MATERIALIZED (
    SELECT a.currency, ${byGroup ? "coalesce('G:'||g.group_id::text,'C:'||c.id::text)" : 'c.id::text'} AS holder_id,
      ${byGroup ? `coalesce(g.name,${clientNameSql('c')})` : clientNameSql('c')} AS holder,
      customer_account_ledger_balance_162(a.tenant_id,a.id) AS balance
    FROM customer_accounts a JOIN account_product_types t ON t.code=a.product_type
    JOIN customer_account_parties h ON h.tenant_id=a.tenant_id AND h.account_id=a.id
      AND h.role='PRIMARY_HOLDER' AND h.valid_until IS NULL
    JOIN clients c ON c.tenant_id=h.tenant_id AND c.id=h.client_id
    ${byGroup ? 'LEFT JOIN membership g ON g.client_id=c.id' : ''}
    WHERE a.tenant_id=$1 AND t.regulatory_class='DEPOSIT_TAKING' AND a.status IN ('ACTIVE','SUSPENDED')
      AND NOT c.is_anonymized AND ($5::boolean OR NOT c.is_archived)
      AND ($2::uuid IS NULL OR a.branch_id=$2)
      AND (NOT $3 OR ${ACCOUNT_IN_PORTFOLIO_SQL('a', '$4')})
  ), ranked AS (
    SELECT holder_id,max(holder) AS holder,currency,count(*)::int AS accounts,sum(balance) AS balance,
      round(sum(balance)*100/nullif(sum(sum(balance)) OVER (PARTITION BY currency),0),2) AS share
    FROM deposits WHERE balance>0 GROUP BY holder_id,currency
  )`;
  const args = [tenantId, filter.branchId || null, filter.assignedOnly, filter.currentUserId, filter.readArchivedClients ?? false,
    ...(byGroup ? [filter.operationalDate] : [])];
  const result = await client.query(`${source} SELECT ${byGroup ? '' : 'holder_id AS "clientId",'}holder,currency,accounts,
    balance,share,count(*) OVER()::int AS "__total" FROM ranked ORDER BY currency,balance DESC,holder_id
    LIMIT $${args.length + 1} OFFSET $${args.length + 2}`, [...args, limit, (page - 1)*limit]);
  const total = result.rows[0]?.__total ?? (page > 1
    ? (await client.query(`${source} SELECT count(*)::int AS total FROM ranked`, args)).rows[0]?.total ?? 0 : 0);
  const byCurrency = total ? (await client.query<{ currency: string; balance: string; topOne: string; topFive: string }>(`${source},
    ordered AS (SELECT currency,balance,row_number() OVER (PARTITION BY currency ORDER BY balance DESC,holder_id) AS position FROM ranked)
    SELECT currency,sum(balance)::text AS balance,
      round(max(balance)*100/nullif(sum(balance),0),2)::text AS "topOne",
      round(sum(balance) FILTER (WHERE position<=5)*100/nullif(sum(balance),0),2)::text AS "topFive"
    FROM ordered GROUP BY currency ORDER BY currency`, args)).rows : [];
  return { rows: result.rows.map(({ __total: _total, ...row }) => row), total,
    summary: byCurrency.flatMap(({ currency, balance, topOne, topFive }) => [
      { label: 'Saldo positivo visible', type: 'money' as const, value: balance, currency },
      { label: `${byGroup ? 'Mayor segmento' : 'Mayor titular'} · ${currency}`, type: 'text' as const, value: `${topOne}%` },
      { label: `${byGroup ? 'Cinco mayores segmentos' : 'Cinco mayores titulares'} · ${currency}`, type: 'text' as const, value: `${topFive}%` }
    ]) };
}

export async function readAutoDebitReport(
  client: PoolClient, tenantId: string, filter: DetailedReportFilters, page: number, limit: number
) {
  const source = `WITH visible_mandates AS (
    SELECT m.id,m.tenant_id,m.loan_id,m.currency,m.business_instrument_id,m.registered_at,
      m.status,m.start_date,m.end_date,m.max_amount,l.loan_number,o.timezone
    FROM customer_account_autodebit_mandates m
    JOIN organizations o ON o.id=m.tenant_id
    JOIN customer_accounts a ON a.tenant_id=m.tenant_id AND a.id=m.account_id
    JOIN loans l ON l.tenant_id=m.tenant_id AND l.id=m.loan_id
    JOIN clients c ON c.tenant_id=m.tenant_id AND c.id=m.client_id
    WHERE m.tenant_id=$1 AND ($4::uuid IS NULL OR m.branch_id=$4)
      AND (NOT $5 OR l.assigned_to=$6)
      AND ($7 OR (NOT c.is_archived AND NOT c.is_anonymized))
      AND ($8='' OR l.loan_number ILIKE '%'||$8||'%')
      AND ($9::uuid IS NULL OR l.product_id=$9)
      AND ($10::uuid IS NULL OR l.assigned_to=$10)
  ), report_rows AS (
    SELECT m.id,m.loan_id,m.loan_number,m.currency,m.business_instrument_id,
      (m.registered_at AT TIME ZONE m.timezone)::date AS day,'Mandato' AS source,m.status,
      m.start_date,m.end_date,m.max_amount,NULL::numeric AS amount,NULL::int AS attempts
    FROM visible_mandates m
    WHERE m.registered_at >= $2::date::timestamp AT TIME ZONE m.timezone
      AND m.registered_at < ($3::date+1)::timestamp AT TIME ZONE m.timezone
    UNION ALL
    SELECT x.id,m.loan_id,m.loan_number,m.currency,m.business_instrument_id,
      x.obligation_due_date,'Ejecución',x.status,NULL::date,NULL::date,NULL::numeric,x.amount,x.attempts
    FROM customer_account_autodebit_executions x JOIN visible_mandates m ON m.tenant_id=x.tenant_id AND m.id=x.mandate_id
    WHERE x.tenant_id=$1 AND x.obligation_due_date BETWEEN $2::date AND $3::date
  )`;
  const args = [tenantId, filter.from, filter.to, filter.branchId || null, filter.assignedOnly, filter.currentUserId,
    filter.readArchivedClients ?? false, filter.search, filter.productId || null, filter.userId || null];
  const result = await client.query(`${source} SELECT id,loan_id AS "loanId",loan_number AS "loanNumber",currency,
    CASE WHEN business_instrument_id IS NULL THEN 'Personal' ELSE 'Empresarial' END AS "mandateType",
    day::text,source,status,start_date::text AS "startsOn",end_date::text AS "endsOn",max_amount AS "maxAmount",
    amount,attempts,count(*) OVER()::int AS "__total" FROM report_rows ORDER BY report_rows.day DESC,source,id
    LIMIT $11 OFFSET $12`, [...args, limit, (page - 1)*limit]);
  const total = result.rows[0]?.__total ?? (page > 1
    ? (await client.query(`${source} SELECT count(*)::int AS total FROM report_rows`, args)).rows[0]?.total ?? 0 : 0);
  return { rows: result.rows.map(({ __total: _total, ...row }) => row), total,
    summary: [{ label: 'Registros', type: 'integer' as const, value: total }] };
}

export async function readSavingsInterestActivity(
  client: PoolClient, tenantId: string, filter: DetailedReportFilters, page: number, limit: number
) {
  const reservationsInstalled = (await client.query<{ installed: boolean }>(
    "SELECT to_regclass('public.external_interest_reservations_225') IS NOT NULL AS installed"
  )).rows[0]?.installed;
  const cashInstalled = reservationsInstalled && (await client.query<{ installed: boolean }>(
    "SELECT to_regclass('public.external_interest_cash_postings_226') IS NOT NULL AS installed"
  )).rows[0]?.installed;
  const bankInstalled = cashInstalled && (await client.query<{installed:boolean}>(
    "SELECT to_regclass('public.interest_bank_facts_227') IS NOT NULL AS installed"
  )).rows[0]?.installed;
  const liquidationFacts = `(
    SELECT tenant_id,account_id,branch_id,currency,gross,withheld,net,operational_date,kind,'CASH' AS channel
      FROM external_interest_cash_postings_226
    ${bankInstalled ? `UNION ALL SELECT tenant_id,account_id,branch_id,currency,gross,withheld,net,operational_date,kind,'BANK'
      FROM interest_bank_facts_227` : ''}
  )`;
  const source = `WITH secured_accounts AS (
    SELECT a.id,a.tenant_id FROM customer_accounts a
    WHERE a.tenant_id=$1 AND ($4::uuid IS NULL OR a.branch_id=$4)
      AND (NOT $5 OR ${ACCOUNT_IN_PORTFOLIO_SQL('a', '$6')})
  ), movements AS (
    SELECT j.operational_date AS date,d.currency,d.amount,'ACCRUED' AS part
    FROM customer_account_interest_accruals d
    JOIN secured_accounts a ON a.tenant_id=d.tenant_id AND a.id=d.account_id
    JOIN accounting_journal_entries j ON j.tenant_id=d.tenant_id AND j.id=d.journal_entry_id AND j.entry_kind='POSTING'
    WHERE ($4::uuid IS NULL OR d.branch_id=$4)
    UNION ALL
    SELECT j.operational_date,d.currency,d.amount,'ACCRUAL_REVERSED'
    FROM customer_account_interest_accruals d
    JOIN secured_accounts a ON (a.tenant_id,a.id)=(d.tenant_id,d.account_id)
    JOIN accounting_events reversal ON reversal.tenant_id=d.tenant_id
      AND reversal.reversal_of_event_id=d.accounting_event_id AND reversal.operation_type='ACCOUNT_INTEREST_ACCRUAL'
    JOIN accounting_journal_entries j ON (j.tenant_id,j.id)=(reversal.tenant_id,reversal.journal_entry_id)
    WHERE d.status='REVERSED' AND j.entry_kind='POSTING'
      AND ($4::uuid IS NULL OR d.branch_id=$4)
    UNION ALL
    SELECT p.operational_date,p.currency,p.amount,'CREDITED'
    FROM customer_account_interest_postings p
    JOIN secured_accounts a ON a.tenant_id=p.tenant_id AND a.id=p.account_id
    WHERE p.status IN ('CREDITED','REVERSED') AND ($4::uuid IS NULL OR p.branch_id=$4)
    UNION ALL
    SELECT r.operational_date,r.currency,r.amount,'REVERSED'
    FROM customer_account_interest_reversals r
    JOIN secured_accounts a ON a.tenant_id=r.tenant_id AND a.id=r.account_id
    WHERE r.status='EXECUTED' AND ($4::uuid IS NULL OR r.branch_id=$4)
  )`;
  const grouped = `${source}, monthly_facts AS (
    SELECT currency,date,amount,part FROM movements
    ${cashInstalled ? `UNION ALL
    SELECT p.currency,p.operational_date,f.amount,p.channel||'_'||p.kind||'_'||f.component
    FROM ${liquidationFacts} p
    JOIN secured_accounts a ON (a.tenant_id,a.id)=(p.tenant_id,p.account_id)
    CROSS JOIN LATERAL (VALUES ('GROSS',p.gross),('TAX',p.withheld),('NET',p.net)) f(component,amount)
    WHERE ($4::uuid IS NULL OR p.branch_id=$4)` : ''}
  ), report_rows AS (
    SELECT currency,date_trunc('month',date)::date AS month,
      coalesce(sum(amount) FILTER (WHERE part='ACCRUED'),0) AS accrued,
      coalesce(sum(amount) FILTER (WHERE part='ACCRUAL_REVERSED'),0) AS "reversedAccrual",
      coalesce(sum(amount) FILTER (WHERE part='ACCRUED'),0)
        - coalesce(sum(amount) FILTER (WHERE part='ACCRUAL_REVERSED'),0) AS "netAccrued",
      coalesce(sum(amount) FILTER (WHERE part='CREDITED'),0) AS credited,
      coalesce(sum(amount) FILTER (WHERE part='REVERSED'),0) AS reversed,
      coalesce(sum(amount) FILTER (WHERE part='CREDITED'),0)
        - coalesce(sum(amount) FILTER (WHERE part='REVERSED'),0) AS "netCredited",
      sum(amount) FILTER (WHERE part='CASH_PAYMENT_GROSS') AS "cashGross",
      sum(amount) FILTER (WHERE part='BANK_PAYMENT_GROSS') AS "bankGross",
      sum(amount) FILTER (WHERE part IN ('CASH_PAYMENT_TAX','BANK_PAYMENT_TAX')) AS "taxWithheld",
      sum(amount) FILTER (WHERE part IN ('CASH_PAYMENT_NET','BANK_PAYMENT_NET')) AS "externalNet",
      sum(amount) FILTER (WHERE part IN ('CASH_RETURN_GROSS','BANK_RETURN_GROSS')) AS "externalReturned",
      sum(amount) FILTER (WHERE part IN ('CASH_RETURN_TAX','BANK_RETURN_TAX')) AS "taxReturned"
    FROM monthly_facts WHERE date BETWEEN $2::date AND $3::date GROUP BY currency,date_trunc('month',date)
  )`;
  const lastDate = filter.to < filter.operationalDate ? filter.to : filter.operationalDate;
  const args = [tenantId, filter.from, lastDate, filter.branchId || null, filter.assignedOnly, filter.currentUserId];
  const result = await client.query(`${grouped} SELECT month::text,currency,accrued,"reversedAccrual","netAccrued",credited,reversed,"netCredited",
    "cashGross","bankGross","taxWithheld","externalNet","externalReturned","taxReturned",
    count(*) OVER()::int AS "__total" FROM report_rows ORDER BY report_rows.month,currency LIMIT $7 OFFSET $8`,
  [...args, limit, (page-1)*limit]);
  const total = result.rows[0]?.__total ?? (page>1
    ? (await client.query(`${grouped} SELECT count(*)::int AS total FROM report_rows`, args)).rows[0]?.total ?? 0 : 0);
  const pending = await client.query<{ currency: string; amount: string }>(`${source}
    SELECT currency,sum(CASE WHEN part IN ('ACCRUED','REVERSED') THEN amount ELSE -amount END)::text AS amount
    FROM movements WHERE date<=least($2::date,$3::date) GROUP BY currency ORDER BY currency`,
  [tenantId,filter.to,filter.operationalDate,filter.branchId || null,filter.assignedOnly,filter.currentUserId]);
  const cashTotals = cashInstalled ? (await client.query<{
    channel: string; currency: string; paid: string; returned: string; net: string; net_returned: string; withheld: string; withheld_returned: string;
  }>(`
    SELECT p.channel,p.currency,
      coalesce(sum(p.gross) FILTER (WHERE p.kind='PAYMENT'),0)::text AS paid,
      coalesce(sum(p.gross) FILTER (WHERE p.kind='RETURN'),0)::text AS returned,
      coalesce(sum(p.net) FILTER (WHERE p.kind='PAYMENT'),0)::text AS net,
      coalesce(sum(p.net) FILTER (WHERE p.kind='RETURN'),0)::text AS net_returned,
      coalesce(sum(p.withheld) FILTER (WHERE p.kind='PAYMENT'),0)::text AS withheld,
      coalesce(sum(p.withheld) FILTER (WHERE p.kind='RETURN'),0)::text AS withheld_returned
    FROM ${liquidationFacts} p
    JOIN customer_accounts a ON (a.tenant_id,a.id)=(p.tenant_id,p.account_id)
    WHERE p.tenant_id=$1 AND p.operational_date BETWEEN $2::date AND least($3::date,$7::date)
      AND ($4::uuid IS NULL OR p.branch_id=$4)
      AND (NOT $5 OR ${ACCOUNT_IN_PORTFOLIO_SQL('a', '$6')})
    GROUP BY p.channel,p.currency ORDER BY p.channel,p.currency`,
  [tenantId,filter.from,filter.to,filter.branchId || null,filter.assignedOnly,filter.currentUserId,filter.operationalDate])).rows : [];
  const pendingCash = cashInstalled ? (await client.query<{currency: string; amount: string}>(`
    SELECT p.currency,sum(CASE WHEN p.kind='PAYMENT' THEN p.gross ELSE -p.gross END)::text AS amount
    FROM ${liquidationFacts} p
    JOIN customer_accounts a ON (a.tenant_id,a.id)=(p.tenant_id,p.account_id)
    WHERE p.tenant_id=$1 AND p.operational_date<=least($2::date,$3::date)
      AND ($4::uuid IS NULL OR p.branch_id=$4)
      AND (NOT $5 OR ${ACCOUNT_IN_PORTFOLIO_SQL('a', '$6')})
    GROUP BY p.currency`,
  [tenantId,filter.to,filter.operationalDate,filter.branchId || null,filter.assignedOnly,filter.currentUserId])).rows : [];
  const reserved = reservationsInstalled ? (await client.query<{ currency: string; amount: string }>(`
    WITH cutoff AS (
      SELECT CASE WHEN $2::date >= $3::date THEN statement_timestamp()
        ELSE ($2::date+1)::timestamp AT TIME ZONE timezone END AS instant,
        $2::date < $3::date AS historical
      FROM organizations WHERE id=$1
    )
    SELECT r.currency,sum(r.gross_amount)::text AS amount
    FROM external_interest_reservations_225 r
    JOIN customer_accounts a ON (a.tenant_id,a.id)=(r.tenant_id,r.account_id)
    ${bankInstalled ? "LEFT JOIN interest_bank_orders_227 b ON (b.tenant_id,b.request_id)=(r.tenant_id,r.request_id)" : ""}
    CROSS JOIN cutoff c
    WHERE r.tenant_id=$1 AND ($4::uuid IS NULL OR r.branch_id=$4)
      AND (NOT $5 OR ${ACCOUNT_IN_PORTFOLIO_SQL('a', '$6')})
      AND CASE WHEN c.historical
        THEN r.reserved_at<c.instant AND ${bankInstalled ? "CASE WHEN b.id IS NOT NULL THEN least(b.hold_ended_at,CASE WHEN b.dispatched_at IS NULL THEN r.expires_at ELSE 'infinity'::timestamptz END) ELSE least(r.expires_at,r.released_at) END" : 'least(r.expires_at,r.released_at)'}>=c.instant
        ELSE r.reserved_at<=c.instant AND ${bankInstalled ? "CASE WHEN b.id IS NOT NULL THEN least(b.hold_ended_at,CASE WHEN b.dispatched_at IS NULL THEN r.expires_at ELSE 'infinity'::timestamptz END) ELSE least(r.expires_at,r.released_at) END" : 'least(r.expires_at,r.released_at)'}>c.instant END
      ${cashInstalled ? `AND NOT EXISTS (SELECT 1 FROM external_interest_cash_postings_226 p
        WHERE (p.tenant_id,p.request_id,p.kind)=(r.tenant_id,r.request_id,'PAYMENT')
         AND CASE WHEN c.historical THEN p.recorded_at<c.instant ELSE p.recorded_at<=c.instant END)` : ''}
    GROUP BY r.currency ORDER BY r.currency`,
  [tenantId,filter.to,filter.operationalDate,filter.branchId || null,filter.assignedOnly,filter.currentUserId])).rows : [];
  return { rows: result.rows.map(({ __total: _total, ...row }) => row), total, summary: [
    ...pending.rows.map(({ currency, amount }) => ({
      label: 'Interés pendiente de acreditar al corte',
      value: cashInstalled ? minorToMoneyText(moneyToMinor(amount) -
        moneyToMinor(pendingCash.find(row => row.currency === currency)?.amount ?? '0')) : amount,
      currency, type: 'money' as const
    })),
    ...reserved.map(({ currency, amount }) => ({
      label: 'Interés reservado al corte', value: amount, currency, type: 'money' as const
    })),
    ...(reservationsInstalled ? [] : [{ label: 'Reserva de intereses', value: 'Requiere el candidato 225.', type: 'text' as const }]),
    ...cashTotals.flatMap(row => (row.channel==='BANK' ? [
      ['Bruto bancario simulado',row.paid],['Retención bancaria aplicada',row.withheld],['Neto bancario simulado',row.net],
      ['Bruto bancario revertido',row.returned],['Retención bancaria revertida',row.withheld_returned],
      ['Neto bancario restituido',row.net_returned]
    ] as const : [
      ['Pago bruto en efectivo', row.paid], ['Retención aplicada', row.withheld], ['Efectivo entregado', row.net],
      ['Bruto revertido', row.returned], ['Retención revertida', row.withheld_returned], ['Efectivo restituido', row.net_returned]
    ] as const).map(([label,value]) => ({ label,value,currency:row.currency,type:'money' as const }))),
    { label: 'Liquidación externa', value: bankInstalled ? 'Transferencias exclusivamente simuladas.' : cashInstalled ? 'Efectivo según configuración aprobada. Transferencia bloqueada.'
      : 'Efectivo y transferencia bloqueados. Retenciones, pagos y reversos externos sin fuente operativa.', type: 'text' as const }
  ] };
}

export async function readSavingsBalanceHistory(
  client: PoolClient, tenantId: string, filter: DetailedReportFilters, page: number, limit: number | null
) {
  if (filter.to > filter.operationalDate) {
    throw { status: 422, code: 'REPORT_RANGE_INVALID', message: 'El corte final no puede ser posterior al día operativo.' };
  }
  const source = `WITH movements AS (
    SELECT a.branch_id,m.currency,m.operational_date,
      CASE m.direction WHEN 'CREDIT' THEN m.amount ELSE -m.amount END AS amount
    FROM customer_account_movements m
    JOIN customer_accounts a ON (a.tenant_id,a.id)=(m.tenant_id,m.account_id)
    JOIN account_product_types p ON p.code=a.product_type
    WHERE m.tenant_id=$1 AND p.regulatory_class='DEPOSIT_TAKING'
      AND m.operational_date<=$3::date AND ($4::uuid IS NULL OR a.branch_id=$4)
  ), balances AS (
    SELECT branch_id,currency,sum(amount) FILTER (WHERE operational_date<=$2::date) AS opening,
      sum(amount) AS closing,min(operational_date) AS first_day
    FROM movements GROUP BY branch_id,currency
  )`;
  const args = [tenantId, filter.from, filter.to, filter.branchId || null];
  const result = await client.query(`${source}
    SELECT b.name AS branch,m.currency,m.opening AS "initialBalance",m.closing AS "finalBalance",
      m.closing-m.opening AS change,
      CASE WHEN m.opening>0 THEN round(100*(m.closing-m.opening)/m.opening,2) END AS growth,
      m.first_day::text AS "firstDay",count(*) OVER()::int AS "__total"
    FROM balances m JOIN branches b ON b.tenant_id=$1 AND b.id=m.branch_id
    ORDER BY b.name,m.currency,m.branch_id LIMIT $5 OFFSET $6`, [...args, limit, (page - 1) * (limit ?? 0)]);
  const total = result.rows[0]?.__total ?? (page > 1
    ? (await client.query(`${source} SELECT count(*)::int AS total FROM balances`, args)).rows[0]?.total ?? 0 : 0);
  return { rows: result.rows.map(({ __total: _total, ...row }) => row), total, summary: [] };
}
