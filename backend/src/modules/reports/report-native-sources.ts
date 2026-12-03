import { readBranchGoals } from './report-branch-goals.js';
import { readCrossLoanRecovery } from './report-risk-recovery.js';
import { readRiskDepositReport } from './report-risk-balances.js';
import { readCollectionRevisions } from './report-collection-revisions.js';
import { readCollectionReconciliation } from './report-collection-reconciliation.js';
import { readCollectionCohorts } from './report-collection-cohorts.js';
import type { PoolClient } from 'pg';
import { grantsPermission } from '../../core/security/permissions.js';
import type { BranchContext } from '../../shared/types.js';
import { readAccountBalanceReport, readAccountLifecycleReport } from '../accounts/accounts.service.js';
import { MOVEMENT_STATE_LABELS, readAccountMovementPage, type MOVEMENT_STATES } from '../accounts/account-movements-report.service.js';
import { audits } from '../cash/cash-audits.repository.js';
import { readVaultReport } from '../cash/cash-vault.repository.js';
import { sessions } from '../cash/cash.repository.js';
import { branchMetrics } from '../branches/branches.repository.js';
import { findings } from '../reconciliation/reconciliation.repository.js';
import { readCapitalRisk } from '../portfolio-aging/portfolio-aging.repository.js';
import { readCollateralCoverage } from '../guarantees/collateral-coverage.repository.js';
import { readEconomicGroupExposure } from './report-economic-group-source.js';
import { readProfitabilityReport } from './report-profitability-source.js';
import { readOperationalSummary } from './report-operational-summary.js';
import { readProvisionBalance } from './report-provision-balance.js';
import { readCreditApplicationsReport, readCreditGuaranteesReport, readPaymentAgreementsReport } from './report-credit-source.js';
import { readAutoDebitReport, readDepositConcentration, readSavingsBalanceHistory, readSavingsInterestActivity } from './report-savings-source.js';
import { readCollectionActionActivity, readCollectionActionRecovery, readCollectionGoalReport, readRecordedCollectionAttribution } from './report-goals-source.js';
import { readPortfolioObservationSeries } from './report-portfolio-capture.js';
import { readPortfolioSnapshotComparison } from './report-snapshot-source.js';
import { readBankReconciliationReport } from './report-bank-source.js';
import { readClientRegistrations } from './report-client-registrations.js';
import { detailedReportData, type DetailedReportData } from './reports.repository.js';
import type { ReportCode } from './report-catalog.js';
import type { DetailedReportFilters } from './reports.schemas.js';
import type { ReportActor } from './reports.service.js';

async function readConcentration(client: PoolClient, tenantId: string, filters: DetailedReportFilters, page: number, limit: number, grouped: boolean) {
  const current = await readRiskDepositReport(client,tenantId,filters,page,limit,grouped ? 'group' : 'individual');
  if (current) return current;
  const legacy = await readDepositConcentration(client,tenantId,filters,page,limit,grouped);
  return { ...legacy,summary:[...legacy.summary,
    { label:'Corte',type:'text' as const,value:'Saldo vigente. El corte histórico y la cotitularidad requieren el esquema 229.' }] };
}

export async function readReportData(
  client: PoolClient, auth: ReportActor, branch: BranchContext, filters: DetailedReportFilters,
  code: ReportCode, page: number, limit: number
): Promise<DetailedReportData> {
  const { tenantId, userId } = auth;
  const assignedOnly = filters.assignedOnly;
  const canReadRecovery = ['loans.view','payments.view','collections.view'].every(permission => grantsPermission(auth.permissions,permission));
  const names = grantsPermission(auth.permissions, 'clients.view');
  const scoped = { tenantId, userId, assignedOnly };
  let rows: Record<string, unknown>[];
  let total: number;
  switch (code) {
    case 'CLIENT_REGISTRATION_HISTORY':
      return readClientRegistrations(client, tenantId, branch, filters, page, limit);
    case 'COLLECTION_APPROVED_REVISIONS':
      return readCollectionRevisions(client, tenantId, branch, filters, page, limit);
    case 'COLLECTION_COHORT_RECONCILIATION':
      return readCollectionReconciliation(client, tenantId, filters, page, limit);
    case 'COLLECTION_COHORT_EFFECTIVENESS':
      return readCollectionCohorts(client, tenantId, filters, page, limit, canReadRecovery);
    case 'OPERATIONAL_SUMMARY':
      return readOperationalSummary(client, auth, branch, filters, page, limit);
    case 'CROSS_LOAN_RECOVERY':
      return readCrossLoanRecovery(client, tenantId, filters, page, limit);
    case 'COLLECTION_ACTION_RECOVERY':
      return readCollectionActionRecovery(client, tenantId, filters, page, limit, canReadRecovery);
    case 'COLLECTION_ACTIONS_ACTIVITY':
      return readCollectionActionActivity(client, tenantId, filters, page, limit);
    case 'SAVINGS_BALANCE_HISTORY':
      return readSavingsBalanceHistory(client, tenantId, filters, page, limit);
    case 'RECORDED_COLLECTION_ATTRIBUTION':
      return readRecordedCollectionAttribution(client, tenantId, filters, page, limit, canReadRecovery);
    case 'SAVINGS_INTEREST_ACTIVITY':
      return readSavingsInterestActivity(client, tenantId, filters, page, limit);
    case 'PORTFOLIO_OBSERVATION_SERIES':
    case 'PORTFOLIO_LEDGER_OBSERVATIONS':
      return readPortfolioObservationSeries(client, tenantId, filters, page, limit, code === 'PORTFOLIO_LEDGER_OBSERVATIONS');
    case 'PORTFOLIO_HISTORY_COMPARISON':
    case 'PORTFOLIO_ARREARS_MIGRATION':
      return readPortfolioSnapshotComparison(client, tenantId, filters, page, limit, code === 'PORTFOLIO_ARREARS_MIGRATION');
    case 'COLLATERAL_COVERAGE':
      if (!branch.canViewAll || branch.mode!=='ALL') throw {status:403,code:'REPORT_INSTITUTIONAL_SCOPE_REQUIRED',
        message:'Selecciona Todas las sucursales y usa el filtro de sucursal del reporte.'};
      return readCollateralCoverage(client,{tenantId,userId,date:filters.operationalDate,branchId:filters.branchId,
        productId:filters.productId,ownerId:filters.userId,search:filters.search,readArchivedClients:filters.readArchivedClients},page,limit);
    case 'CREDIT_GUARANTEES':
      return readCreditGuaranteesReport(client, tenantId, filters, page, limit);
    case 'AUTO_DEBIT_MANDATES':
      return readAutoDebitReport(client, tenantId, filters, page, limit);
    case 'SAVINGS_CONCENTRATION':
      return readConcentration(client,tenantId,filters,page,limit,false);
    case 'SAVINGS_GROUP_CONCENTRATION':
      if (!branch.canViewAll || branch.mode !== 'ALL') throw { status: 403, code: 'REPORT_INSTITUTIONAL_SCOPE_REQUIRED',
        message: 'Selecciona Todas las sucursales para consultar los grupos aprobados.' };
      return readConcentration(client,tenantId,filters,page,limit,true);
    case 'SAVINGS_INSURED_COVERAGE':
      if (!branch.canViewAll || branch.mode !== 'ALL' || filters.branchId) {
        throw { status: 403, code: 'REPORT_INSTITUTIONAL_SCOPE_REQUIRED', message: 'Selecciona Todas las sucursales para aplicar el límite por persona.' };
      }
      return await readRiskDepositReport(client, tenantId, filters, page, limit, 'coverage') ?? { rows: [], total: 0,
        summary: [{ label: 'Fuente', type: 'text', value: 'Cobertura institucional disponible desde el esquema 229.' }] };
    case 'CREDIT_APPLICATIONS_ASSESSMENTS':
      return readCreditApplicationsReport(client, tenantId, filters, page, limit);
    case 'PAYMENT_AGREEMENTS':
      return readPaymentAgreementsReport(client, tenantId, filters, page, limit);
    case 'COLLECTION_GOAL_ATTAINMENT':
    case 'INSTITUTIONAL_PROFITABILITY':
    case 'PROVISION_ALLOWANCE_BALANCE':
      if (branch.mode !== 'ALL' || !branch.canViewAll || filters.branchId) {
        throw { status: 403, code: 'REPORT_INSTITUTIONAL_SCOPE_REQUIRED',
          message: 'Selecciona Todas las sucursales para consultar el reporte institucional.' };
      }
      if (code === 'PROVISION_ALLOWANCE_BALANCE') return readProvisionBalance(client, tenantId, filters, page, limit);
      return code === 'INSTITUTIONAL_PROFITABILITY'
        ? readProfitabilityReport(client, tenantId, filters, page, limit)
        : readCollectionGoalReport(client, tenantId, filters, page, limit, canReadRecovery);
    case 'ECONOMIC_GROUP_EXPOSURE':
      if (!branch.canViewAll || branch.mode !== 'ALL') {
        throw { status: 403, code: 'REPORT_INSTITUTIONAL_SCOPE_REQUIRED',
          message: 'Selecciona Todas las sucursales y acota la cartera con el filtro de sucursal del reporte.' };
      }
      return readEconomicGroupExposure(client, tenantId, filters, page, limit);
    case 'PORTFOLIO_AT_RISK':
    case 'CREDIT_CONCENTRATION': {
      const data = await readCapitalRisk(client, { ...scoped, date: filters.operationalDate, branchId: filters.branchId,
        productId: filters.productId, ownerId: filters.userId, byClient: code === 'CREDIT_CONCENTRATION',
        readArchivedClients: filters.readArchivedClients ?? false, page, limit });
      return { ...data, summary: [] };
    }
    case 'BANK_RECONCILIATION': {
      return readBankReconciliationReport(client, tenantId, filters, page, limit);
    }
    case 'ACCOUNT_BALANCES': {
      const result = await readAccountBalanceReport(client, { ...scoped, names },
        { status: filters.status, clientId: filters.clientId }, filters.branchId, page, limit);
      return { rows: result.items, total: result.total, summary: result.totals.flatMap(row => [
        { label: 'Saldo contable', value: row.ledgerBalance, type: 'money' as const, currency: row.currency },
        { label: 'Saldo retenido', value: row.heldBalance, type: 'money' as const, currency: row.currency }
      ]) };
    }
    case 'ACCOUNT_MOVEMENTS': {
      const result = await readAccountMovementPage(client, scoped, {
        from: filters.from, to: filters.to, branchId: filters.branchId || undefined,
        state: (filters.status || undefined) as typeof MOVEMENT_STATES[number] | undefined
      }, names, page, limit);
      rows = result.items.map(item => ({ ...item, state: MOVEMENT_STATE_LABELS[item.state] }));
      total = result.total;
      break;
    }
    case 'CASH_AUDITS': {
      const params = { tenantId, branchId: filters.branchId || null, from: filters.from, to: filters.to };
      const items = await audits(client, { ...params, limit, offset: (page - 1) * limit });
      total = items[0]?.totalCount ?? (page > 1 ? (await audits(client, { ...params, limit: 1 }))[0]?.totalCount ?? 0 : 0);
      rows = items.map(({ id, operationalDate, auditCode, branchName, auditType, status, currency,
        expectedAmount, declaredAmount, differenceAmount }) => ({
        id, operationalDate, auditCode, branchName, auditType, status, currency,
        expectedAmount, declaredAmount, differenceAmount
      }));
      break;
    }
    case 'PAYMENT_RECONCILIATION': {
      const result = await findings(client, { ...scoped, branchId: filters.branchId || null,
        allowedBranchIds: branch.canViewAll ? [] : branch.allowedBranchIds,
        reviewStatus: filters.status, findingType: '', severity: '', search: filters.search,
        canSeeClients: false, page, limit });
      rows = result.items.map(item => ({
        id: item.id, operationalDate: item.operationalDate, findingType: item.findingType, severity: item.severity,
        reviewStatus: item.reviewStatus, loanNumber: item.loanNumber, currency: item.currency,
        expectedAmount: item.currency ? item.expectedAmount : null, foundAmount: item.currency ? item.foundAmount : null,
        differenceAmount: item.currency ? item.differenceAmount : null
      }));
      total = result.total;
      break;
    }
    case 'BRANCH_INSTITUTIONAL_GOALS':
      return readBranchGoals(client,auth,branch,filters,page,limit);
    case 'BRANCH_PERFORMANCE': {
      const branchId = filters.branchId || null;
      const items = await branchMetrics(client, tenantId, branchId, { limit, offset: (page - 1) * limit });
      total = items[0]?.totalCount ?? (page > 1 ? (await branchMetrics(client, tenantId, branchId, { limit: 1, offset: 0 }))[0]?.totalCount ?? 0 : 0);
      rows = items.map(({ code, name, clientCount, loanCount, activeLoanCount }) => ({ code, name, clientCount, loanCount, activeLoanCount }));
      break;
    }
    case 'VAULT_MOVEMENTS': {
      const vault = await readVaultReport(client, { tenantId, branchId: filters.branchId || null, from: filters.from, to: filters.to,
        limit, offset: (page - 1) * limit });
      return { total: vault.total, rows: vault.rows,
        summary: vault.current.map(({ currency, value }) => ({ currency, value, label: 'Existencia vigente', type: 'money' })) };
    }
    case 'ACCOUNT_LIFECYCLE': {
      const result = await readAccountLifecycleReport(client, scoped, filters, page, limit);
      rows = result.items;
      total = result.total;
      break;
    }
    case 'CASH_SESSION_RECONCILIATION': {
      const params = { tenantId, branchId: filters.branchId || undefined, from: filters.from, to: filters.to, includeLatestClosure: true };
      const items = await sessions(client, { ...params, page, limit });
      total = items[0]?.total ?? (page > 1 ? (await sessions(client, { ...params, page: 1, limit: 1 }))[0]?.total ?? 0 : 0);
      rows = items.map(({ operationalDate, sessionCode, branchName, cashRegisterName, status, currency, openingAmount,
        closureStatus, expectedTotal, declaredTotal, differenceTotal }) => ({ operationalDate, sessionCode, branchName,
        cashRegisterName, status, currency, openingAmount, closureStatus, expectedTotal, declaredTotal, differenceTotal }));
      break;
    }
    default:
      return detailedReportData(client, tenantId, filters, code, page, limit);
  }
  return { rows, total, summary: [{ label: 'Registros', value: total, type: 'integer' }] };
}
