import type { PortfolioSelectionItem } from '../models/portfolio.models';

const LOAN_STATUS_LABELS: Readonly<Record<string, string>> = {
  DISBURSED: 'Desembolsado',
  ACTIVE: 'Activo',
  DEFAULTED: 'Incumplimiento formal'
};

const RISK_LABELS: Readonly<Record<string, string>> = {
  CURRENT: 'Al día',
  LOW: 'Riesgo bajo',
  MEDIUM: 'Riesgo medio',
  HIGH: 'Riesgo alto',
  CRITICAL: 'Riesgo crítico'
};

const JOB_STATUS_LABELS: Readonly<Record<string, string>> = {
  PENDING: 'En cola',
  PROCESSING: 'Asignando cartera',
  COMPLETED: 'Completada',
  PARTIAL: 'Completada con incidencias',
  FAILED: 'Fallida'
};

const ASSIGNMENT_STATUS_LABELS: Readonly<Record<string, string>> = {
  SCHEDULED: 'Programada',
  ACTIVE: 'Activa',
  ENDED: 'Finalizada',
  CANCELED: 'Cancelada'
};

export function portfolioLoanStatusLabel(status: string): string {
  return LOAN_STATUS_LABELS[status] || status;
}

export function portfolioRiskLabel(risk: string): string {
  return RISK_LABELS[risk] || risk;
}

export function portfolioGuaranteeLabel(type: string): string {
  return type === 'PERSONAL_GUARANTOR'
    ? 'Garante personal'
    : type.replaceAll('_', ' ');
}

export function portfolioGuaranteeSummary(
  loan: Pick<
    PortfolioSelectionItem,
    'guaranteeTypes' | 'collateralValue' | 'currency'
  >,
  money: (value: number, currency: string) => string
): string {
  if (!loan.guaranteeTypes.length) return 'Sin garantía';
  return `${loan.guaranteeTypes.map(portfolioGuaranteeLabel).join(', ')} · ${money(loan.collateralValue, loan.currency)}`;
}

export function portfolioJobStatusLabel(status: string): string {
  return JOB_STATUS_LABELS[status] || status;
}

export function portfolioAssignmentStatusLabel(status: string): string {
  return ASSIGNMENT_STATUS_LABELS[status] || status;
}

export function portfolioManagementErrorMessage(cause: unknown): string {
  const response = cause as { error?: { message?: string } };
  return response.error?.message || 'No pudimos consultar la cartera.';
}
