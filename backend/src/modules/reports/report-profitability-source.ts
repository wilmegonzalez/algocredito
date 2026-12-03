import type { PoolClient } from 'pg';
import { accountSums, accounts, settings, type LineFilters } from '../financial-reporting/financial-reporting.repository.js';
import { addDays, comparativeRange, type AccountNode } from '../financial-reporting/financial-reporting.logic.js';
import { minorToMoneyText, moneyToMinor } from '../../shared/money.js';
import { approvedProfitabilityMethodologies, type ProfitabilityMethodology } from './report-methodology.service.js';
import type { DetailedReportFilters } from './reports.schemas.js';

function totalByType(chart: readonly AccountNode[], balances: Map<string, bigint>, types: AccountNode['accountType'][]) {
  return chart.reduce((total, account) => types.includes(account.accountType)
    ? total + (balances.get(account.id) ?? 0n) : total, 0n);
}

function percentage(result: bigint, denominator: bigint, multiplier = 1n) {
  if (denominator <= 0n) return null;
  const magnitude = result < 0n ? -result : result;
  const units = (magnitude * multiplier * 10_000n + denominator / 2n) / denominator;
  return minorToMoneyText(result < 0n ? -units : units);
}

function classifiedAmounts(
  chart: readonly AccountNode[], balances: Map<string, bigint>, methodology: ProfitabilityMethodology
) {
  let interestIncome = 0n, interestExpense = 0n, otherIncome = 0n, operatingExpense = 0n;
  for (const account of chart) {
    const balance = balances.get(account.id) ?? 0n;
    if (!balance || (account.accountType !== 'INCOME' && account.accountType !== 'EXPENSE')) continue;
    const classification = methodology.classifications[account.id];
    if (!classification || (classification !== 'EXCLUDED'
      && (account.accountType === 'INCOME') !== ['INTEREST_INCOME', 'OTHER_GROSS_INCOME'].includes(classification))) return null;
    switch (classification) {
      case 'INTEREST_INCOME': interestIncome -= balance; break;
      case 'INTEREST_EXPENSE': interestExpense += balance; break;
      case 'OTHER_GROSS_INCOME': otherIncome -= balance; break;
      case 'OPERATING_EXPENSE': operatingExpense += balance; break;
    }
  }
  const netInterest = interestIncome - interestExpense;
  const grossIncome = netInterest + otherIncome;
  return { netInterest, grossIncome, operatingExpense };
}

function profitabilityRatios(
  { netInterest, grossIncome, operatingExpense }: NonNullable<ReturnType<typeof classifiedAmounts>>, methodologyVersion: number | null
) {
  return {
    netInterest: minorToMoneyText(netInterest), grossIncome: minorToMoneyText(grossIncome),
    operatingExpense: minorToMoneyText(operatingExpense), methodologyVersion,
    margin: percentage(netInterest, grossIncome), efficiency: percentage(operatingExpense, grossIncome)
  };
}

export function classifiedProfitability(
  chart: readonly AccountNode[], balances: Map<string, bigint>, methodology: ProfitabilityMethodology
) {
  const amounts = classifiedAmounts(chart, balances, methodology);
  return amounts ? profitabilityRatios(amounts, methodology.version) : null;
}

export async function readProfitabilityReport(
  client: PoolClient, tenantId: string, filter: DetailedReportFilters, page: number, limit: number
) {
  const options = await settings(client, tenantId);
  const currency = options.baseCurrency;
  const coverage = await client.query<{ start: string | null; openingEntry: string | null }>(`
    SELECT CASE a.strategy WHEN 'OPENING_BALANCE_DATE' THEN a.cutover_date ELSE (
      SELECT min(e.operational_date) FROM accounting_journal_entries e
      WHERE e.tenant_id=$1 AND e.currency=$2 AND e.entry_kind='POSTING' AND e.status IN ('POSTED','REVERSED')
    ) END::text AS start,
    CASE WHEN a.strategy='OPENING_BALANCE_DATE' THEN (
      SELECT e.id FROM accounting_journal_entries e
      WHERE e.tenant_id=a.tenant_id AND e.currency=a.currency AND e.source_type='accounting_adoption'
        AND e.source_id=a.id AND e.id::text=(a.progress->>'entryId') AND e.entry_kind='POSTING'
        AND e.operation_type='ADOPTION_OPENING' AND e.status='POSTED' AND e.operational_date=a.cutover_date
    ) END AS "openingEntry"
    FROM accounting_adoptions a WHERE a.tenant_id=$1 AND a.currency=$2 AND a.status='COMPLETED'
  `, [tenantId, currency]);
  const start = options.initialized ? coverage.rows[0]?.start : null;
  const selected = { from: filter.from, to: filter.to };
  const ranges = [selected, comparativeRange(selected.from, selected.to, 'PREVIOUS_PERIOD')!];
  const lineFilters: LineFilters = { currency, branchId: null, allowedBranchIds: null, productId: null,
    officerUserId: null, cashRegisterId: null, bankAccountId: null };
  const covered = ranges.map(({ from, to }) => Boolean(start && start <= from
    && from <= to && to <= filter.operationalDate));
  const entryId = coverage.rows[0]?.openingEntry;
  const [chart, balances, results, methodologies, adoptionLines] = covered.some(Boolean) ? await Promise.all([
    accounts(client, tenantId),
    accountSums(client, tenantId, lineFilters, ranges.flatMap(({ from, to }) => [
      { from: null, to: addDays(from, -1) }, { from: null, to }
    ])),
    accountSums(client, tenantId, lineFilters, ranges, { excludeClosing: true }),
    approvedProfitabilityMethodologies(client, tenantId, ranges[1]!.from, selected.to),
    entryId && ranges.some(range => range.from === start) ? client.query<{ accountId: string; signed: string }>(`
      SELECT l.account_id AS "accountId",sum(l.debit-l.credit)::text AS signed
      FROM accounting_journal_lines l WHERE l.tenant_id=$1 AND l.entry_id=$2 AND l.currency=$3 GROUP BY l.account_id
    `, [tenantId, entryId, currency]).then(result => result.rows) : []
  ]) : [[], [], [], [], []] as const;
  const rows = await Promise.all(ranges.map(async ({ from, to }, index) => {
    const row = { from, to, currency, coverageFrom: start ?? null, openingDate: addDays(from, -1), netResult: null as string | null, averageAssets: null as string | null,
      averageEquity: null as string | null, roa: null as string | null, roe: null as string | null,
      margin: null, efficiency: null, methodologyVersion: null, netInterest: null, grossIncome: null, operatingExpense: null, status: 'Cobertura contable insuficiente' };
    if (!covered[index]) return row;
    const adoptedOpening = from === start && adoptionLines.length > 0;
    const openingCovered = adoptedOpening || start! <= addDays(from, -1);
    const opening = adoptedOpening
      ? new Map(adoptionLines.map(line => [line.accountId, moneyToMinor(line.signed)])) : balances[index * 2]!;
    const closing = balances[index * 2 + 1]!;
    const net = -totalByType(chart, results[index]!, ['INCOME', 'EXPENSE']);
    const assets = totalByType(chart, opening, ['ASSET']) + totalByType(chart, closing, ['ASSET']);
    const equity = totalByType(chart, opening, ['ASSET', 'LIABILITY']) + totalByType(chart, closing, ['ASSET', 'LIABILITY']);
    const average = (value: bigint) => minorToMoneyText((value + (value < 0n ? -1n : 1n)) / 2n);
    const methodology = methodologies.find(version => version.effectiveOn <= from);
    const changes = methodologies.filter(version => from < version.effectiveOn && version.effectiveOn <= to).reverse();
    let ratios = methodology ? classifiedProfitability(chart, results[index]!, methodology) : null;
    if (methodology && changes.length) {
      const versions = [methodology, ...changes];
      const segments = versions.map((version, i) => ({ from: i === 0 ? from : version.effectiveOn,
        to: versions[i + 1] ? addDays(versions[i + 1]!.effectiveOn, -1) : to }));
      const sums = await accountSums(client, tenantId, lineFilters, segments, { excludeClosing: true });
      const amounts = versions.map((version, i) => classifiedAmounts(chart, sums[i]!, version));
      const combined = { netInterest: 0n, grossIncome: 0n, operatingExpense: 0n };
      for (const amount of amounts) {
        if (!amount) continue;
        combined.netInterest += amount.netInterest;
        combined.grossIncome += amount.grossIncome;
        combined.operatingExpense += amount.operatingExpense;
      }
      ratios = amounts.every(Boolean) ? profitabilityRatios(combined, null) : null;
    }
    const status = !methodology ? 'Sin metodología aprobada para el período'
        : !ratios ? 'Existen cuentas con movimientos sin clasificar'
          : ratios.margin == null ? 'El ingreso bruto del período no es positivo'
            : changes.length ? `Metodologías aplicadas por tramo: ${[methodology, ...changes].map(item => item.version).join(', ')}`
              : 'Metodología aprobada';
    return { ...row, ...ratios, openingDate: adoptedOpening ? from : row.openingDate, netResult: minorToMoneyText(net),
      averageAssets: openingCovered ? average(assets) : null, averageEquity: openingCovered ? average(equity) : null,
      roa: openingCovered ? percentage(net, assets, 2n) : null, roe: openingCovered ? percentage(net, equity, 2n) : null,
      status: openingCovered ? status : `${status}. Apertura no acreditada para ROA y ROE.` };
  }));
  return { total: rows.length, rows: rows.slice((page - 1) * limit, page * limit), summary: [] };
}
