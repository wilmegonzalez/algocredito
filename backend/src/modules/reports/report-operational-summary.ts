import type { PoolClient } from 'pg';
import { grantsPermission } from '../../core/security/permissions.js';
import { minorToMoneyText, moneyToMinor } from '../../shared/money.js';
import type { BranchContext } from '../../shared/types.js';
import { readVaultReport } from '../cash/cash-vault.repository.js';
import { readHistoricalCashControl } from './report-historical-cash-control.js';
import { readPortfolioSnapshotComparison } from './report-snapshot-source.js';
import { readProfitabilityReport } from './report-profitability-source.js';
import { readSavingsBalanceHistory } from './report-savings-source.js';
import { detailedReportData, operationalContext } from './reports.repository.js';
import type { DetailedReportFilters } from './reports.schemas.js';
import type { ReportActor } from './reports.service.js';

export async function readOperationalSummary(
  client: PoolClient, auth: ReportActor, branch: BranchContext, filter: DetailedReportFilters,
  page: number, limit: number
) {
  const { tenantId, permissions } = auth;
  const credit = await detailedReportData(client, tenantId, filter, 'OPERATIONAL_SUMMARY', 1, null);
  const selectedPeriod = `${filter.from} a ${filter.to}`;
  const rows: Record<string, unknown>[] = credit.rows.map(row => ({
    ...row, measuredAt: row.metric === 'Cobrado en el período' ? selectedPeriod : filter.operationalDate
  }));
  // A loan-only filter must not silently be ignored by another auxiliary.
  const consolidates = !filter.assignedOnly && !filter.productId && !filter.clientId && !filter.userId && !filter.status && !filter.search;
  if (consolidates && grantsPermission(permissions, 'accounts.view')) {
    const savings = await readSavingsBalanceHistory(client, tenantId, {
      ...filter, from: filter.operationalDate, to: filter.operationalDate
    }, 1, null);
    const balances = new Map<string, bigint>();
    for (const row of savings.rows) {
      balances.set(row.currency, (balances.get(row.currency) ?? 0n) + moneyToMinor(row.finalBalance));
    }
    for (const [currency, amount] of [...balances].sort(([left], [right]) => left.localeCompare(right))) {
      rows.push({ metric: 'Saldo de captaciones', currency, amount: minorToMoneyText(amount), measuredAt: filter.operationalDate });
    }
  }
  const cashEnabled = consolidates && grantsPermission(permissions, 'cash.view')
    && (await operationalContext(client, tenantId)).cashModuleEnabled === true;
  if (cashEnabled) {
    const vault = await readVaultReport(client, { tenantId, branchId: filter.branchId ?? null,
      from: filter.from, to: filter.to, limit: 1, offset: 0 });
    for (const row of vault.current) {
      rows.push({ metric: 'Existencia en bóveda', currency: row.currency, amount: row.value, measuredAt: filter.operationalDate });
    }
  }
  if (consolidates && filter.from < filter.to && filter.to <= filter.operationalDate) {
    const appendCuts = (metric: string, lines: { currency: string; measuredAt: string; amount: string | null }[]) => {
      const sums = new Map<string, bigint>();
      for (const { currency, measuredAt, amount } of lines) {
        if (amount === null) continue;
        const key = JSON.stringify([currency, measuredAt]);
        sums.set(key, (sums.get(key) ?? 0n) + moneyToMinor(amount));
      }
      for (const [key, amount] of sums) {
        const [currency, measuredAt] = JSON.parse(key) as [string, string];
        rows.push({ metric, currency, measuredAt, amount: minorToMoneyText(amount) });
      }
    };
    if (grantsPermission(permissions, 'accounts.view')) {
      const savings = await readSavingsBalanceHistory(client, tenantId, filter, 1, null);
      const completeOpening = new Set(savings.rows.map(row => row.currency));
      for (const row of savings.rows) {
        if (row.initialBalance === null) completeOpening.delete(row.currency);
      }
      appendCuts('Saldo histórico de captaciones', savings.rows.flatMap(row => [
        { currency: row.currency, measuredAt: filter.from, amount: completeOpening.has(row.currency) ? row.initialBalance : null },
        { currency: row.currency, measuredAt: filter.to, amount: row.finalBalance }
      ]));
    }
    if (grantsPermission(permissions, 'loans.view') && grantsPermission(permissions, 'branches.reports.view')) {
      const portfolio = await readPortfolioSnapshotComparison(client, tenantId, filter, 1, null, false);
      appendCuts('Capital de cartera observado', portfolio.rows.flatMap(row => [
        { currency: row.currency, measuredAt: filter.from, amount: row.openingCapital },
        { currency: row.currency, measuredAt: filter.to, amount: row.closingCapital }
      ]));
    }
    if (branch.mode === 'ALL' && branch.canViewAll && cashEnabled) {
      for (const cutoff of [filter.from, filter.to]) {
        const cash = await readHistoricalCashControl(client, { tenantId, cutoff, branchId: filter.branchId || null, currency: null });
        for (const [custody, label] of [
          ['VAULT', 'Existencia histórica en bóveda'], ['CASHIER', 'Existencia histórica en gavetas'],
          ['OFFICER', 'Existencia histórica en caja de oficiales']
        ] as const) {
          appendCuts(label, cash.filter(row => row.custody === custody)
            .map(row => ({ currency: row.currency, measuredAt: cutoff, amount: row.subledger })));
        }
      }
    }
  }
  // The same dataset serves screen and files. Apply the stricter export guard
  // to any accounting results included in this generic report.
  if (consolidates && branch.mode === 'ALL' && branch.canViewAll && !filter.branchId
    && grantsPermission(permissions, 'accounting.view') && grantsPermission(permissions, 'accounting.export')) {
    const profitability = await readProfitabilityReport(client, tenantId, filter, 1, 2);
    for (const row of profitability.rows) {
      if (row.netResult !== null) rows.push({ metric: 'Resultado neto contable', currency: row.currency,
        amount: row.netResult, measuredAt: `${row.from} a ${row.to}` });
    }
  }
  return { rows: rows.slice((page - 1) * limit, page * limit), total: rows.length,
    summary: [{ label: 'Registros', type: 'integer' as const, value: rows.length }] };
}
