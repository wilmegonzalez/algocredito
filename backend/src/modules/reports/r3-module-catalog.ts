import type { Request } from 'express';
import { grantsPermission } from '../../core/security/permissions.js';
import { assignedPortfolioOnly, authOf } from '../../shared/http/request-helpers.js';
import { branchContextOf } from '../branches/branch-access.service.js';
import { ComplianceError, withCompliance } from '../compliance/compliance-context.js';
import { programAccess } from '../compliance/program.service.js';

interface ModuleReport {
  id: string;
  title: string;
  module: string;
  route: string;
  query: Readonly<Record<string, string>>;
}

const financialViews = [
  ['36', 'BALANCE_SHEET', 'Estado de situación financiera'],
  ['37', 'INCOME_STATEMENT', 'Estado de resultados'],
  ['38', 'CASH_FLOW', 'Estado de flujo de efectivo'],
  ['39', 'TRIAL_BALANCE', 'Balance de comprobación'],
  ['40-diario', 'JOURNAL', 'Libro diario'],
  ['40-mayor', 'GENERAL_LEDGER', 'Mayor general'],
  ['41', 'EQUITY_CHANGES', 'Estado de cambios en el patrimonio'],
  ['42-cartera', 'PORTFOLIO_SUBLEDGER', 'Auxiliar contable de cartera']
] as const;

export async function moduleReportsFor(req: Request): Promise<ModuleReport[]> {
  const { permissions } = authOf(req);
  const allows = (permission: string) => grantsPermission(permissions, permission);
  const reports: ModuleReport[] = [];

  if (allows('accounting.view') && !assignedPortfolioOnly(req)) {
    reports.push(...financialViews.map(([id, estado, title]) => ({
      id, title, module: 'Contabilidad', route: '/contabilidad', query: { tab: 'ESTADOS', estado }
    })));
    reports.push({ id: '42', title: 'Conciliación contable de auxiliares', module: 'Contabilidad',
      route: '/contabilidad', query: { tab: 'CONTROL' } });
    if (allows('fiscal.view') && branchContextOf(req)?.canViewAll === true) {
      reports.push({ id: '43', title: 'Reportes fiscales', module: 'Contabilidad',
        route: '/contabilidad', query: { tab: 'FISCAL', fiscal: 'registro' } });
    }
  }
  if (allows('audit.view')) {
    reports.push({ id: '50', title: 'Bitácora de auditoría', module: 'Administración',
      route: '/auditoria', query: {} });
    if (branchContextOf(req)?.canViewAll && !assignedPortfolioOnly(req)
      && ['accounting.view', 'loans.view', 'payments.view', 'payroll.view', 'cash.view'].some(allows)) {
      reports.push({ id: '50-funciones', title: 'Supervisión de funciones', module: 'Administración',
        route: '/auditoria/segregacion', query: {} });
    }
  }
  if (allows('compliance.view') && !assignedPortfolioOnly(req) && branchContextOf(req)?.mode === 'ALL') {
    try {
      await withCompliance(req, db => programAccess(db, req), { readOnlySnapshot: true });
      reports.push({ id: '49', title: 'Programa anual de cumplimiento', module: 'Cumplimiento',
        route: '/cumplimiento/programa-anual', query: { vista: 'informe' } });
    } catch (error) {
      if (!(error instanceof ComplianceError) || error.code !== 'C7_SCOPE' || error.status !== 403) throw error;
    }
  }
  return reports;
}
