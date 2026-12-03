import { clientNameSql } from '../../shared/client-display-name.js';
export const SQL_REPORT_CODES = [
  'LOANS',
  'INSTALLMENTS',
  'PORTFOLIO',
  'AGING_BALANCE',
  'OVERDUE_LOANS',
  'ENDING_SOON',
  'COMPLETED_LOANS',
  'PRINCIPAL_PREPAYMENTS',
  'LOAN_WORKOUTS',
  'COLLECTION_PROJECTION',
  'COLLECTIONS_PERIOD',
  'COLLECTIONS_MONTHLY',
  'PORTFOLIO_BY_COLLECTOR',
  'PAYMENT_PROMISES',
  'PAYMENTS_RECEIVED',
  'CLIENTS',
  'ACTIVE_CLIENTS',
  'DELINQUENT_CLIENTS',
  'DAILY_CASH_FLOW',
  'DISBURSEMENTS',
  'OPERATIONAL_SUMMARY',
  'GENERAL_BALANCE',
  'MOVEMENTS',
  'CASH_REGISTERS',
  'CASH_MOVEMENTS',
  'EMPLOYEES',
  'EMPLOYEE_CONTRACTS_EXPIRING',
  'EMPLOYEE_SALARIES',
  'EMPLOYEE_ADVANCES',
  'PAYROLL_BY_PERIOD',
  'PAYROLL_COST',
  'PAYROLL_EARNINGS_DEDUCTIONS',
  'EMPLOYEE_PAYROLL_HISTORY', 'LOAN_LOSS_PROVISIONS', 'LOAN_CHARGE_OFF_RECOVERIES'
] as const;

export const REPORT_CODES = [...SQL_REPORT_CODES,
  'ACCOUNT_BALANCES', 'ACCOUNT_MOVEMENTS', 'CASH_AUDITS', 'PAYMENT_RECONCILIATION', 'BRANCH_INSTITUTIONAL_GOALS', 'BRANCH_PERFORMANCE', 'VAULT_MOVEMENTS',
  'ACCOUNT_LIFECYCLE', 'CASH_SESSION_RECONCILIATION', 'PORTFOLIO_AT_RISK', 'CREDIT_CONCENTRATION', 'INSTITUTIONAL_PROFITABILITY', 'BANK_RECONCILIATION',
  'PAYMENT_AGREEMENTS', 'CREDIT_APPLICATIONS_ASSESSMENTS', 'SAVINGS_CONCENTRATION', 'AUTO_DEBIT_MANDATES',
  'CREDIT_GUARANTEES', 'COLLECTION_GOAL_ATTAINMENT', 'PORTFOLIO_HISTORY_COMPARISON', 'PORTFOLIO_ARREARS_MIGRATION', 'SAVINGS_INTEREST_ACTIVITY', 'RECORDED_COLLECTION_ATTRIBUTION',
  'PORTFOLIO_OBSERVATION_SERIES', 'PORTFOLIO_LEDGER_OBSERVATIONS',
  'ECONOMIC_GROUP_EXPOSURE', 'COLLATERAL_COVERAGE', 'COLLECTION_COHORT_EFFECTIVENESS', 'COLLECTION_COHORT_RECONCILIATION', 'COLLECTION_APPROVED_REVISIONS',
  'COLLECTION_ACTIONS_ACTIVITY', 'SAVINGS_BALANCE_HISTORY', 'PROVISION_ALLOWANCE_BALANCE', 'CLIENT_REGISTRATION_HISTORY',
  'COLLECTION_ACTION_RECOVERY', 'SAVINGS_GROUP_CONCENTRATION', 'SAVINGS_INSURED_COVERAGE', 'CROSS_LOAN_RECOVERY'
] as const;

export type ReportCode = typeof REPORT_CODES[number];
export interface ReportStatusFilter {
  label: string;
  values: readonly string[];
  defaultValue?: string;
}

const LOAN_STATUSES = [
  'DRAFT', 'PENDING_APPROVAL', 'APPROVED_PENDING_DOCUMENTS', 'READY_FOR_DISBURSEMENT',
  'DISBURSED', 'ACTIVE', 'PAID', 'DEFAULTED', 'REJECTED', 'CANCELED'
] as const;
/** Préstamos con dinero fuera en algún momento: los únicos con cobros. */
const DISBURSED_LOAN_STATUSES = ['DISBURSED', 'ACTIVE', 'PAID', 'DEFAULTED', 'CANCELED'] as const;
const LIVE_STATUSES = ['DISBURSED', 'ACTIVE', 'DEFAULTED'] as const;
const INSTALLMENT_STATUSES = ['PENDING', 'PARTIAL', 'PAID'] as const;
const CLIENT_STATUSES = ['ACTIVE', 'INACTIVE'] as const;

/** Nombre de cada estado en los archivos exportados (la pantalla usa el suyo). */
export const STATUS_FILTER_LABELS: Readonly<Record<string, string>> = {
  GROUP: 'Grupo económico', BORROWER: 'Deudor', SECTOR: 'Sector económico',
  PRODUCT: 'Producto', CURRENCY: 'Moneda', BRANCH: 'Sucursal',
  DRAFT: 'Borrador', PENDING_APPROVAL: 'Pendiente de aprobación',
  APPROVED_PENDING_DOCUMENTS: 'Aprobado, faltan documentos',
  READY_FOR_DISBURSEMENT: 'Listo para desembolso', DISBURSED: 'Desembolsado',
  VALIDATED: 'Validada', SCHEDULED: 'Programado', RETRY_PENDING: 'Reintento pendiente', NOTHING_DUE: 'Sin monto exigible',
  SUCCEEDED: 'Completado', FAILED: 'Fallido', CANCELLED: 'Cancelado', EXPIRED: 'Vencido', REVOKED: 'Revocado',
  FULFILLED: 'Cumplido', BREACHED: 'Incumplido', ACTIVE: 'Activo', INACTIVE: 'Inactivo', ARCHIVED: 'Archivado', PAID: 'Pagado',
  DEFAULTED: 'En incumplimiento', REJECTED: 'Rechazado', CANCELED: 'Cancelado',
  PENDING: 'Pendiente', PARTIAL: 'Pago parcial', READY_TO_APPLY: 'Listo para aplicar',
  APPLIED: 'Aplicado', OPEN: 'Abierta', KEPT: 'Cumplida', BROKEN: 'Incumplida',
  CONFIRMED: 'Confirmado', POSTED: 'Registrado', VOIDED: 'Anulado', REVERSED: 'Reversado',
  SUSPENDED: 'Suspendida', CLOSED: 'Cerrada', ORIGINAL: 'Original', CORRECTION: 'Corrección',
  PENDING_REVIEW: 'Por revisar', UNDER_REVIEW: 'En revisión', RESOLVED: 'Resuelto',
  ACCEPTED: 'Aceptado', FALSE_POSITIVE: 'Falso positivo', DORMANT: 'Inactiva', RESTRICTED: 'Con restricción',
  REQUESTED: 'Solicitud registrada', APPROVED: 'Aprobado',
  MONTHLY: 'Mensual', QUARTERLY: 'Trimestral', ANNUAL: 'Anual'
};

/**
 * Qué filtra «Estado» en cada reporte, tal como lo aplica su consulta en
 * `reports.repository.ts` (`$5`): el estado del préstamo, de la cuota, de la
 * promesa, del cliente, del desembolso, de la caja o del movimiento. Los
 * valores son los que admite esa columna, acotados a los que el reporte puede
 * devolver. Un reporte sin entrada no ofrece filtro de estado.
 */
const observationFrequency = { label: 'Periodicidad', values: ['MONTHLY', 'QUARTERLY', 'ANNUAL'], defaultValue: 'MONTHLY' };

const STATUS_FILTERS: Partial<Record<ReportCode, ReportStatusFilter>> = {
  ECONOMIC_GROUP_EXPOSURE: {
    label: 'Agrupar por', values: ['GROUP', 'BORROWER', 'SECTOR', 'PRODUCT', 'CURRENCY', 'BRANCH'], defaultValue: 'GROUP'
  },
  LOANS: { label: 'Estado', values: LOAN_STATUSES },
  PORTFOLIO: { label: 'Estado', values: LIVE_STATUSES },
  OVERDUE_LOANS: { label: 'Estado', values: LIVE_STATUSES },
  ENDING_SOON: { label: 'Estado', values: LIVE_STATUSES },
  INSTALLMENTS: { label: 'Estado de la cuota', values: INSTALLMENT_STATUSES },
  COLLECTION_PROJECTION: { label: 'Estado de la cuota', values: INSTALLMENT_STATUSES },
  LOAN_WORKOUTS: {
    label: 'Estado',
    values: ['PENDING_APPROVAL', 'APPROVED_PENDING_DOCUMENTS', 'READY_TO_APPLY', 'APPLIED', 'REJECTED', 'CANCELED']
  },
  COLLECTIONS_PERIOD: { label: 'Estado del préstamo', values: DISBURSED_LOAN_STATUSES },
  PAYMENTS_RECEIVED: { label: 'Estado del préstamo', values: DISBURSED_LOAN_STATUSES },
  PAYMENT_AGREEMENTS: { label: 'Estado', values: ['ACTIVE', 'FULFILLED', 'BREACHED', 'CANCELED'] },
  PAYMENT_PROMISES: { label: 'Estado', values: ['OPEN', 'KEPT', 'BROKEN', 'CANCELED'] },
  CLIENTS: { label: 'Estado', values: CLIENT_STATUSES },
  DELINQUENT_CLIENTS: { label: 'Estado', values: CLIENT_STATUSES },
  DISBURSEMENTS: { label: 'Estado', values: ['CONFIRMED', 'REVERSED'] },
  CASH_REGISTERS: { label: 'Estado de la caja', values: ['ACTIVE', 'INACTIVE', 'ARCHIVED'] },
  CASH_MOVEMENTS: { label: 'Estado', values: ['CONFIRMED', 'POSTED', 'VOIDED', 'REVERSED'] },
  ACCOUNT_BALANCES: { label: 'Estado o condición de la cuenta', values: ['PENDING_APPROVAL', 'ACTIVE', 'SUSPENDED', 'CLOSED', 'REJECTED', 'DORMANT', 'RESTRICTED'] },
  ACCOUNT_LIFECYCLE: { label: 'Evento', values: ['REQUESTED', 'APPROVED', 'REJECTED', 'CLOSED'] },
  ACCOUNT_MOVEMENTS: { label: 'Estado del movimiento', values: ['ORIGINAL', 'REVERSED', 'CORRECTION'] },
  PORTFOLIO_OBSERVATION_SERIES: observationFrequency,
  COLLECTION_COHORT_EFFECTIVENESS: observationFrequency,
  PORTFOLIO_LEDGER_OBSERVATIONS: observationFrequency,
  PAYMENT_RECONCILIATION: { label: 'Estado de revisión', values: ['PENDING_REVIEW', 'UNDER_REVIEW', 'RESOLVED', 'ACCEPTED', 'FALSE_POSITIVE'] }
};

export const DETAILED_REPORT_FORMATS = ['pdf', 'xlsx', 'csv'] as const;
export type DetailedReportFormat = typeof DETAILED_REPORT_FORMATS[number];

export type ReportColumnType = 'text' | 'integer' | 'number' | 'money' | 'date' | 'status' | 'percent';

export interface ReportColumn {
  key: string;
  label: string;
  type: ReportColumnType;
  sortable?: boolean;
  /**
   * Dato personal: en un archivo exportado sale enmascarado sin
   * `sensitive.export`, igual que en el catálogo de exportaciones. La pantalla
   * lo muestra según los permisos de consulta de siempre.
   */
  sensitive?: boolean;
}

export const LOAN_REPORT_SORT = {
  loanNumber: 'loan.loan_number',
  clientName: clientNameSql('client'),
  status: 'loan.status::text',
  endDate: 'schedule.end_date',
  completedDate: 'paid.completed_date'
} as const;

export const INSTALLMENT_REPORT_SORT = {
  loanNumber: 'loan.loan_number',
  clientName: LOAN_REPORT_SORT.clientName,
  dueDate: 'installment.due_date',
  installmentNumber: 'installment.installment_number',
  status: 'installment.status::text'
} as const;

export function reportSortExpressions(code: ReportCode): Readonly<Record<string, string>> {
  switch (code) {
    case 'LOANS': case 'PORTFOLIO': case 'OVERDUE_LOANS': case 'ENDING_SOON': case 'COMPLETED_LOANS':
      return LOAN_REPORT_SORT;
    case 'INSTALLMENTS': case 'COLLECTION_PROJECTION':
      return INSTALLMENT_REPORT_SORT;
    default:
      return {};
  }
}

export interface ReportDefinition {
  code: ReportCode;
  category: 'LOANS' | 'COLLECTIONS' | 'PAYMENTS' | 'CLIENTS' |
    'OPERATIONS' | 'CASH' | 'PAYROLL' | 'SAVINGS' | 'RECONCILIATION';
  title: string;
  description: string;
  icon: string;
  columns: ReportColumn[];
  supportsDateRange: boolean;
  supportsBranch: boolean;
  supportsProduct: boolean;
  supportsStatus: boolean;
  supportsUser: boolean;
  supportsClient?: boolean;
  supportsPartyType?: boolean;
  supportsSearch?: boolean;
  exportFormats: DetailedReportFormat[];
  /**
   * El filtro de estado que la consulta aplica de verdad: su rótulo y los
   * valores válidos. Solo existe donde la consulta filtra por estado; el resto
   * de los reportes no lo ofrece (antes lo declaraban y lo ignoraban).
   */
  statusFilter?: ReportStatusFilter;
  requiredPermission?: string;
  additionalReadPermission?: string;
  excludesAssignedPortfolio?: boolean;
  requiredExportPermission?: string;
  requiresCashModule?: boolean;
}

const loanColumns: ReportColumn[] = [
  { key: 'loanNumber', label: 'Préstamo', type: 'text' },
  { key: 'clientName', label: 'Cliente', type: 'text' },
  { key: 'status', label: 'Estado', type: 'status' },
  { key: 'balance', label: 'Saldo', type: 'money' },
  { key: 'overdue', label: 'Vencido', type: 'money' }
];
const installmentColumns: ReportColumn[] = [
  { key: 'dueDate', label: 'Vencimiento', type: 'date' },
  { key: 'clientName', label: 'Cliente', type: 'text' },
  { key: 'loanNumber', label: 'Préstamo', type: 'text' },
  { key: 'installmentNumber', label: 'Cuota', type: 'integer' },
  { key: 'outstanding', label: 'Pendiente', type: 'money' },
  { key: 'status', label: 'Estado', type: 'status' }
];
const paymentColumns: ReportColumn[] = [
  { key: 'operationalDate', label: 'Fecha', type: 'date' },
  { key: 'receiptNumber', label: 'Recibo', type: 'text' },
  { key: 'clientName', label: 'Cliente', type: 'text' },
  { key: 'loanNumber', label: 'Préstamo', type: 'text' },
  { key: 'method', label: 'Método', type: 'text' },
  { key: 'amount', label: 'Monto', type: 'money' }
];
const paymentDistributionColumns: ReportColumn[] = [
  ...paymentColumns,
  { key: 'paidPrincipal', label: 'Capital aplicado', type: 'money' },
  { key: 'paidInterest', label: 'Interés aplicado', type: 'money' },
  { key: 'paidCharges', label: 'Cargos aplicados', type: 'money' },
  { key: 'paidLateFee', label: 'Mora aplicada', type: 'money' }
];
const clientColumns: ReportColumn[] = [
  { key: 'clientName', label: 'Cliente', type: 'text' },
  { key: 'partyTypeLabel', label: 'Tipo de cliente', type: 'text' },
  { key: 'documentNumber', label: 'Identificación', type: 'text', sensitive: true },
  { key: 'phone', label: 'Teléfono', type: 'text', sensitive: true },
  { key: 'status', label: 'Estado', type: 'status' },
  { key: 'activeLoans', label: 'Préstamos activos', type: 'integer' },
  { key: 'balance', label: 'Saldo', type: 'money' }
];
const creditAccountingColumns: ReportColumn[] = [
  { key: 'operationalDate', label: 'Fecha operativa', type: 'date' },
  { key: 'loanNumber', label: 'Préstamo', type: 'text' },
  { key: 'component', label: 'Concepto contable', type: 'text' },
  { key: 'entryClass', label: 'Tipo de asiento', type: 'text' },
  { key: 'direction', label: 'Lado contable', type: 'text' },
  { key: 'currency', label: 'Moneda', type: 'text' },
  { key: 'amount', label: 'Importe registrado', type: 'money' }
];

function definition(
  value: Omit<ReportDefinition, 'supportsDateRange' | 'supportsBranch' |
    'supportsProduct' | 'supportsStatus' | 'supportsUser' | 'exportFormats'> &
    Partial<Pick<ReportDefinition, 'supportsDateRange' | 'supportsBranch' |
      'supportsProduct' | 'supportsStatus' | 'supportsUser' | 'exportFormats'>>
): ReportDefinition {
  return {
    supportsDateRange: true,
    supportsBranch: true,
    supportsProduct: true,
    supportsStatus: true,
    supportsUser: true,
    exportFormats: [...DETAILED_REPORT_FORMATS],
    ...value,
    columns: value.columns.map(column => Object.hasOwn(reportSortExpressions(value.code), column.key)
      ? { ...column, sortable: true } : column)
  };
}

const employeeColumns: ReportColumn[] = [
  { key: 'employeeCode', label: 'Código', type: 'text' },
  { key: 'employeeName', label: 'Empleado', type: 'text' },
  { key: 'position', label: 'Cargo', type: 'text' },
  { key: 'department', label: 'Departamento', type: 'text' },
  { key: 'branchName', label: 'Sucursal', type: 'text' },
  { key: 'hiredOn', label: 'Ingreso', type: 'date' },
  { key: 'status', label: 'Estado', type: 'status' }
];

const payrollColumns: ReportColumn[] = [
  { key: 'periodName', label: 'Nómina', type: 'text' },
  { key: 'payDate', label: 'Pago', type: 'date' },
  { key: 'employeeCode', label: 'Código', type: 'text' },
  { key: 'employeeName', label: 'Empleado', type: 'text' },
  { key: 'position', label: 'Cargo', type: 'text' },
  { key: 'grossAmount', label: 'Bruto', type: 'money' },
  { key: 'deductionsAmount', label: 'Deducciones', type: 'money' },
  { key: 'netAmount', label: 'Neto', type: 'money' }
];

const CATALOG_DEFINITIONS: ReportDefinition[] = [
  definition({ code: 'LOANS', category: 'LOANS', title: 'Reporte de préstamos', description: 'Préstamos, clientes, estado, saldo y mora.', icon: 'landmark', columns: loanColumns }),
  definition({ code: 'INSTALLMENTS', category: 'LOANS', title: 'Cuotas', description: 'Cronograma, vencimientos y saldos pendientes.', icon: 'calendar-check', columns: installmentColumns }),
  definition({ code: 'PORTFOLIO', category: 'LOANS', title: 'Cartera', description: 'Cartera activa y saldos vigentes.', icon: 'wallet-cards', columns: loanColumns, supportsDateRange: false }),
  definition({
    code: 'AGING_BALANCE', category: 'LOANS', title: 'Balance por antigüedad',
    description: 'Saldo agrupado por días de atraso.', icon: 'chart-column',
    columns: [
      { key: 'bucketName', label: 'Antigüedad', type: 'text' },
      { key: 'loans', label: 'Préstamos', type: 'integer' },
      { key: 'clients', label: 'Clientes', type: 'integer' },
      { key: 'amount', label: 'Saldo', type: 'money' }
    ], supportsStatus: false, supportsDateRange: false
  }),
  definition({ code: 'OVERDUE_LOANS', category: 'LOANS', title: 'Préstamos vencidos', description: 'Préstamos con cuotas vencidas y saldo exigible.', icon: 'triangle-alert', columns: loanColumns, supportsDateRange: false }),
  definition({ code: 'ENDING_SOON', category: 'LOANS', title: 'Próximos a finalizar', description: 'Préstamos cuya última cuota está próxima.', icon: 'calendar-clock', columns: [...loanColumns, { key: 'endDate', label: 'Finaliza', type: 'date' }] }),
  definition({ code: 'COMPLETED_LOANS', category: 'LOANS', title: 'Préstamos terminados', description: 'Préstamos pagados y cerrados dentro del período.', icon: 'badge-check', columns: [...loanColumns, { key: 'completedDate', label: 'Terminación', type: 'date' }], supportsStatus: false }),
  definition({
    code: 'PRINCIPAL_PREPAYMENTS', category: 'LOANS', title: 'Adelantos y abonos a capital',
    description: 'Pagos confirmados aplicados directamente a capital.', icon: 'circle-dollar-sign',
    columns: [...paymentColumns, { key: 'strategy', label: 'Estrategia', type: 'text' }],
    supportsStatus: false, requiredPermission: 'payments.view'
  }),
  definition({
    code: 'LOAN_WORKOUTS', category: 'LOANS', title: 'Reestructuraciones y refinanciamientos',
    description: 'Reestructuraciones y refinanciamientos con préstamo de origen y resultado.', icon: 'repeat-2',
    columns: [
      { key: 'requestedDate', label: 'Solicitud', type: 'date' },
      { key: 'workoutType', label: 'Tipo', type: 'text' },
      { key: 'sourceLoanNumber', label: 'Préstamo origen', type: 'text' },
      { key: 'resultingLoanNumber', label: 'Préstamo resultado', type: 'text' },
      { key: 'clientName', label: 'Cliente', type: 'text' },
      { key: 'status', label: 'Estado', type: 'status' }
    ], requiredPermission: 'workouts.view'
  }),
  definition({ code: 'COLLECTION_PROJECTION', category: 'LOANS', title: 'Proyección de cobros', description: 'Cuotas pendientes esperadas en el período.', icon: 'chart-no-axes-combined', columns: installmentColumns }),

  definition({ code: 'COLLECTIONS_PERIOD', category: 'COLLECTIONS', title: 'Cobros por período', description: 'Cobros confirmados y distribución registrada dentro del rango seleccionado.', icon: 'hand-coins', columns: paymentDistributionColumns }),
  definition({
    code: 'COLLECTIONS_MONTHLY', category: 'COLLECTIONS', title: 'Cobranza mensual',
    description: 'Totales cobrados agrupados por mes.', icon: 'calendar-range',
    columns: [
      { key: 'month', label: 'Mes', type: 'text' },
      { key: 'payments', label: 'Pagos', type: 'integer' },
      { key: 'amount', label: 'Cobrado', type: 'money' }
    ], supportsStatus: false
  }),
  definition({
    code: 'PORTFOLIO_BY_COLLECTOR', category: 'COLLECTIONS', title: 'Cartera por cobrador',
    description: 'Asignación, cobros y mora por responsable.', icon: 'users',
    columns: [
      { key: 'collectorName', label: 'Cobrador', type: 'text' },
      { key: 'assignedLoans', label: 'Préstamos', type: 'integer' },
      { key: 'assignedClients', label: 'Clientes', type: 'integer' },
      { key: 'collected', label: 'Cobrado', type: 'money' },
      { key: 'overdue', label: 'Vencido', type: 'money' }
    ], supportsStatus: false
  }),
  definition({
    code: 'PAYMENT_PROMISES', category: 'COLLECTIONS', title: 'Promesas de pago',
    description: 'Promesas abiertas, cumplidas, incumplidas y canceladas.', icon: 'clipboard-clock',
    columns: [
      { key: 'promisedDate', label: 'Fecha prometida', type: 'date' },
      { key: 'clientName', label: 'Cliente', type: 'text' },
      { key: 'loanNumber', label: 'Préstamo', type: 'text' },
      { key: 'status', label: 'Estado', type: 'status' },
      { key: 'amount', label: 'Monto', type: 'money' }
    ], supportsProduct: false
  }),
  definition({ code: 'PAYMENTS_RECEIVED', category: 'PAYMENTS', title: 'Reporte de pagos', description: 'Pagos confirmados, recibos y distribución registrada del importe.', icon: 'receipt-text', columns: paymentDistributionColumns, requiredPermission: 'payments.view' }),

  definition({ code: 'CLIENTS', category: 'CLIENTS', title: 'Maestro de clientes', description: 'Directorio de personas naturales y empresas con su cartera visible.', icon: 'users-round', columns: clientColumns, supportsProduct: false, supportsDateRange: false, supportsPartyType: true, requiredPermission: 'clients.view' }),
  definition({ code: 'ACTIVE_CLIENTS', category: 'CLIENTS', title: 'Clientes activos', description: 'Clientes activos con sus préstamos y saldos.', icon: 'user-check', columns: clientColumns, supportsProduct: false, supportsDateRange: false, requiredPermission: 'clients.view' }),
  definition({ code: 'DELINQUENT_CLIENTS', category: 'CLIENTS', title: 'Clientes en mora', description: 'Clientes con cartera vencida.', icon: 'user-round-x', columns: [...clientColumns, { key: 'overdue', label: 'Vencido', type: 'money' }], supportsProduct: false, supportsDateRange: false, requiredPermission: 'clients.view' }),

  definition({
    code: 'DAILY_CASH_FLOW', category: 'OPERATIONS', title: 'Flujo general del día',
    description: 'Entradas, salidas y resultado por fecha.', icon: 'arrow-left-right',
    columns: [
      { key: 'date', label: 'Fecha', type: 'date' },
      { key: 'inflow', label: 'Entradas', type: 'money' },
      { key: 'outflow', label: 'Salidas', type: 'money' },
      { key: 'net', label: 'Neto', type: 'money' }
    ], supportsStatus: false, supportsUser: false
  }),
  definition({
    code: 'DISBURSEMENTS', category: 'OPERATIONS', title: 'Desembolsos',
    description: 'Desembolsos confirmados y reversados, externos y de reestructuración interna. '
      + 'Resumen por moneda: bruto externo, reversos externos, neto externo e interno aparte.',
    icon: 'banknote-arrow-down',
    columns: [
      { key: 'operationalDate', label: 'Fecha', type: 'date' },
      { key: 'loanNumber', label: 'Préstamo', type: 'text' },
      { key: 'clientName', label: 'Cliente', type: 'text' },
      { key: 'originLabel', label: 'Origen', type: 'text' },
      { key: 'methodLabel', label: 'Método', type: 'text' },
      { key: 'status', label: 'Estado', type: 'status' },
      { key: 'amount', label: 'Monto', type: 'money' }
    ]
  }),
  definition({
    code: 'OPERATIONAL_SUMMARY', category: 'OPERATIONS', title: 'Resumen de operaciones',
    description: 'Cartera, cobros, captaciones, bóveda y resultados según permisos y cobertura. Los saldos históricos se presentan por fecha y fuente.', icon: 'layout-dashboard',
    columns: [
      { key: 'metric', label: 'Indicador', type: 'text' },
      { key: 'measuredAt', label: 'Corte o período', type: 'text' },
      { key: 'currency', label: 'Moneda', type: 'text' },
      { key: 'amount', label: 'Valor', type: 'money' }
    ], supportsStatus: false, supportsUser: false
  }),
  definition({
    /*
     * Es un balance de comprobación (débitos, créditos y saldo por cuenta del
     * rango), no un balance general: el plan de cuentas no clasifica activo
     * corriente/no corriente ni patrimonio con el detalle que un estado de
     * situación exige. El código `GENERAL_BALANCE` se conserva por
     * compatibilidad con la API y las entitlements; el nombre visible dice lo
     * que es. Reversos y originales reversados cuentan ambos: son asientos.
     */
    code: 'GENERAL_BALANCE', category: 'OPERATIONS', title: 'Balance de comprobación',
    description: 'Débitos, créditos y saldo por cuenta a partir de todos los asientos del rango (originales y reversos).', icon: 'scale',
    columns: [
      { key: 'accountCode', label: 'Cuenta', type: 'text' },
      { key: 'accountName', label: 'Nombre', type: 'text' },
      { key: 'accountType', label: 'Tipo', type: 'text' },
      { key: 'debits', label: 'Débitos', type: 'money' },
      { key: 'credits', label: 'Créditos', type: 'money' },
      { key: 'balance', label: 'Balance', type: 'money' }
    ], supportsProduct: false, supportsStatus: false, supportsUser: false,
    requiredPermission: 'accounting.view', requiredExportPermission: 'accounting.export'
  }),
  definition({
    code: 'MOVEMENTS', category: 'OPERATIONS', title: 'Movimientos',
    description: 'Pagos, desembolsos y reversos en una cronología.', icon: 'list-tree',
    columns: [
      { key: 'operationalDate', label: 'Fecha', type: 'date' },
      { key: 'movementType', label: 'Tipo', type: 'text' },
      { key: 'reference', label: 'Referencia', type: 'text' },
      { key: 'clientName', label: 'Cliente', type: 'text' },
      { key: 'amount', label: 'Monto', type: 'money' }
    ], supportsStatus: false
  }),
  definition({
    code: 'CASH_REGISTERS', category: 'CASH', title: 'Cajas registradoras',
    description: 'Jornadas, entradas, salidas y saldo por caja.', icon: 'archive',
    columns: [
      { key: 'registerName', label: 'Caja', type: 'text' },
      { key: 'branchName', label: 'Sucursal', type: 'text' },
      { key: 'status', label: 'Estado', type: 'status' },
      { key: 'sessions', label: 'Jornadas', type: 'integer' },
      { key: 'inflows', label: 'Entradas', type: 'money' },
      { key: 'outflows', label: 'Salidas', type: 'money' },
      { key: 'balance', label: 'Balance', type: 'money' }
    ], supportsProduct: false, supportsUser: false,
    requiredPermission: 'cash.reports.view', requiresCashModule: true
  }),
  definition({
    code: 'CASH_MOVEMENTS', category: 'CASH', title: 'Movimientos y totales por caja',
    description: 'Libro histórico de eventos de Caja del período: un reverso no borra el original y entra en su propia fecha.',
    icon: 'arrow-right-left',
    columns: [
      { key: 'operationalDate', label: 'Fecha', type: 'date' },
      { key: 'registerName', label: 'Caja', type: 'text' },
      { key: 'movementType', label: 'Movimiento', type: 'text' },
      { key: 'eventLabel', label: 'Evento', type: 'text' },
      { key: 'direction', label: 'Dirección', type: 'text' },
      { key: 'status', label: 'Estado', type: 'status' },
      { key: 'amount', label: 'Monto', type: 'money' }
    ], supportsProduct: false,
    requiredPermission: 'cash.reports.view', requiresCashModule: true
  }),
  /*
   * Personal y nómina.
   *
   * Los que llevan importes exigen `employees.salary.view` además de
   * `payroll.view`: quien lleva el expediente laboral puede listar la
   * plantilla y los contratos por vencer, pero no ver cuánto gana cada uno.
   */
  definition({
    code: 'EMPLOYEES', category: 'PAYROLL', title: 'Empleados',
    description: 'Plantilla con cargo, sucursal, contrato y estado.',
    icon: 'users-round', columns: employeeColumns,
    requiredPermission: 'employees.view',
    supportsDateRange: false, supportsProduct: false, supportsStatus: false
  }),
  definition({
    code: 'EMPLOYEE_CONTRACTS_EXPIRING', category: 'PAYROLL',
    title: 'Contratos por vencer',
    description: 'Contratos a plazo que terminan dentro de los próximos 90 días.',
    icon: 'calendar-clock',
    columns: [
      ...employeeColumns,
      { key: 'contractEndsOn', label: 'Vence', type: 'date' },
      { key: 'daysRemaining', label: 'Días', type: 'integer' }
    ],
    requiredPermission: 'employees.view',
    supportsDateRange: false, supportsProduct: false, supportsStatus: false
  }),
  definition({
    code: 'EMPLOYEE_SALARIES', category: 'PAYROLL', title: 'Salarios vigentes',
    description: 'Salario base y frecuencia de pago de cada empleado activo.',
    icon: 'banknote',
    columns: [
      ...employeeColumns,
      { key: 'baseSalary', label: 'Salario base', type: 'money' },
      { key: 'payFrequency', label: 'Frecuencia', type: 'text' }
    ],
    requiredPermission: 'employees.salary.view',
    supportsDateRange: false, supportsProduct: false, supportsStatus: false
  }),
  definition({
    code: 'EMPLOYEE_ADVANCES', category: 'PAYROLL',
    title: 'Adelantos al personal',
    description: 'Adelantos concedidos y saldo pendiente de descontar.',
    icon: 'hand-coins',
    columns: [
      { key: 'employeeCode', label: 'Código', type: 'text' },
      { key: 'employeeName', label: 'Empleado', type: 'text' },
      { key: 'grantedOn', label: 'Concedido', type: 'date' },
      { key: 'amount', label: 'Importe', type: 'money' },
      { key: 'installments', label: 'Cuotas', type: 'integer' },
      { key: 'outstanding', label: 'Pendiente', type: 'money' },
      { key: 'status', label: 'Estado', type: 'status' }
    ],
    requiredPermission: 'employees.advances.manage',
    supportsProduct: false, supportsStatus: false
  }),
  definition({
    code: 'PAYROLL_BY_PERIOD', category: 'PAYROLL', title: 'Nómina por período',
    description: 'Renglones de cada nómina con bruto, deducciones y neto.',
    icon: 'receipt-text', columns: payrollColumns,
    requiredPermission: 'payroll.view',
    supportsProduct: false, supportsStatus: false
  }),
  definition({
    code: 'PAYROLL_COST', category: 'PAYROLL', title: 'Masa salarial',
    description: 'Coste total por sucursal y departamento en el período.',
    icon: 'chart-no-axes-combined',
    columns: [
      { key: 'branchName', label: 'Sucursal', type: 'text' },
      { key: 'department', label: 'Departamento', type: 'text' },
      { key: 'employeeCount', label: 'Empleados', type: 'integer' },
      { key: 'grossAmount', label: 'Bruto', type: 'money' },
      { key: 'deductionsAmount', label: 'Deducciones', type: 'money' },
      { key: 'netAmount', label: 'Neto', type: 'money' }
    ],
    requiredPermission: 'payroll.view',
    supportsProduct: false, supportsStatus: false
  }),
  definition({
    code: 'PAYROLL_EARNINGS_DEDUCTIONS', category: 'PAYROLL',
    title: 'Ingresos y deducciones',
    description: 'Detalle por concepto aplicado en las nóminas del período.',
    icon: 'list-checks',
    columns: [
      { key: 'periodName', label: 'Nómina', type: 'text' },
      { key: 'kind', label: 'Tipo', type: 'text' },
      { key: 'label', label: 'Concepto', type: 'text' },
      { key: 'employeeCount', label: 'Empleados', type: 'integer' },
      { key: 'amount', label: 'Importe', type: 'money' }
    ],
    requiredPermission: 'payroll.view',
    supportsProduct: false, supportsStatus: false
  }),
  definition({
    code: 'EMPLOYEE_PAYROLL_HISTORY', category: 'PAYROLL',
    title: 'Historial de nómina por empleado',
    description: 'Todo lo cobrado por cada persona, período a período.',
    icon: 'history', columns: payrollColumns,
    requiredPermission: 'payroll.view',
    supportsProduct: false, supportsStatus: false
  }),
  definition({ code: 'LOAN_LOSS_PROVISIONS', category: 'LOANS', title: 'Provisiones y deterioro de cartera',
    description: 'Componentes de provisión y reversos asentados, con la política registrada cuando existe.',
    icon: 'scale', columns: [...creditAccountingColumns,
      { key: 'policyVersion', label: 'Versión de política', type: 'integer' },
      { key: 'exposureBase', label: 'Base de exposición registrada', type: 'text' }
    ], requiredPermission: 'accounting.view', requiredExportPermission: 'accounting.export',
    supportsUser: false, supportsClient: false
  }),
  definition({ code: 'LOAN_CHARGE_OFF_RECOVERIES', category: 'LOANS', title: 'Cartera castigada y recuperaciones',
    description: 'Componentes contabilizados de castigo y recuperación, con los reversos en su propia fecha.',
    icon: 'scale', columns: creditAccountingColumns, requiredPermission: 'accounting.view', requiredExportPermission: 'accounting.export',
    supportsUser: false, supportsClient: false
  }),
  definition({ code: 'ACCOUNT_BALANCES', category: 'SAVINGS', title: 'Cartera consolidada de ahorros',
    description: 'Saldos actuales por cuenta, moneda y sucursal, con estado, restricciones e inactividad.', icon: 'wallet',
    requiredPermission: 'accounts.view', supportsDateRange: false, supportsProduct: false, supportsUser: false, supportsSearch: false,
    columns: [
      { key: 'accountNumber', label: 'Cuenta', type: 'text' }, { key: 'holder', label: 'Titular', type: 'text' },
      { key: 'product', label: 'Producto', type: 'text' }, { key: 'branch', label: 'Sucursal', type: 'text' },
      { key: 'status', label: 'Estado', type: 'text' }, { key: 'restriction', label: 'Restricción', type: 'text' },
      { key: 'activity', label: 'Actividad', type: 'text' }, { key: 'currency', label: 'Moneda', type: 'text' },
      { key: 'ledgerBalance', label: 'Saldo contable', type: 'money' }, { key: 'heldBalance', label: 'Retenido', type: 'money' },
      { key: 'activatedAt', label: 'Activada (UTC)', type: 'text' }, { key: 'closedAt', label: 'Cerrada (UTC)', type: 'text' }
    ]
  }),
  definition({ code: 'ACCOUNT_MOVEMENTS', category: 'SAVINGS', title: 'Movimientos de cuentas de ahorro',
    description: 'Eventos del submayor y saldo posterior por cuenta. Los reversos se presentan en su propia fecha.', icon: 'list-tree',
    requiredPermission: 'accounts.view', supportsProduct: false, supportsUser: false, supportsClient: false, supportsSearch: false,
    columns: [
      { key: 'operationalDate', label: 'Fecha operativa', type: 'date' }, { key: 'accountNumber', label: 'Cuenta', type: 'text' },
      { key: 'holderName', label: 'Titular', type: 'text' }, { key: 'branch', label: 'Sucursal', type: 'text' },
      { key: 'concept', label: 'Concepto', type: 'text' }, { key: 'state', label: 'Estado', type: 'text' },
      { key: 'direction', label: 'Dirección', type: 'text' }, { key: 'currency', label: 'Moneda', type: 'text' },
      { key: 'amount', label: 'Importe', type: 'money' }, { key: 'balanceAfter', label: 'Saldo posterior', type: 'money' }
    ]
  }),
  definition({ code: 'CASH_AUDITS', category: 'CASH', title: 'Arqueos y diferencias de efectivo',
    description: 'Conteos registrados y diferencias de efectivo en el alcance de supervisión.', icon: 'clipboard-check',
    requiredPermission: 'cash.view', additionalReadPermission: 'cash.audits.resolve', requiresCashModule: true,
    supportsProduct: false, supportsUser: false, supportsClient: false, supportsSearch: false,
    columns: [
      { key: 'operationalDate', label: 'Fecha', type: 'date' }, { key: 'auditCode', label: 'Arqueo', type: 'text' },
      { key: 'branchName', label: 'Sucursal', type: 'text' }, { key: 'auditType', label: 'Ámbito', type: 'text' },
      { key: 'status', label: 'Estado', type: 'status' }, { key: 'currency', label: 'Moneda', type: 'text' },
      { key: 'expectedAmount', label: 'Esperado', type: 'money' }, { key: 'declaredAmount', label: 'Declarado', type: 'money' },
      { key: 'differenceAmount', label: 'Diferencia registrada', type: 'money' }
    ]
  }),
  definition({ code: 'PAYMENT_RECONCILIATION', category: 'RECONCILIATION', title: 'Hallazgos de conciliación de pagos',
    description: 'Hallazgos del control financiero, con estado de revisión e importes registrados en moneda identificada.', icon: 'list-checks',
    requiredPermission: 'reconciliation.view', supportsDateRange: false, supportsProduct: false, supportsUser: false, supportsClient: false,
    columns: [
      { key: 'operationalDate', label: 'Fecha operativa', type: 'date' }, { key: 'findingType', label: 'Hallazgo', type: 'text' },
      { key: 'severity', label: 'Severidad', type: 'status' }, { key: 'reviewStatus', label: 'Estado de revisión', type: 'status' },
      { key: 'loanNumber', label: 'Préstamo', type: 'text' }, { key: 'currency', label: 'Moneda', type: 'text' },
      { key: 'expectedAmount', label: 'Esperado', type: 'money' }, { key: 'foundAmount', label: 'Encontrado', type: 'money' },
      { key: 'differenceAmount', label: 'Diferencia registrada', type: 'money' }
    ]
  }),
  definition({ code: 'BRANCH_INSTITUTIONAL_GOALS', category: 'OPERATIONS', title: 'Metas institucionales por sucursal',
    description: 'Objetivos aprobados y resultados del período según las fuentes y los permisos de cada indicador.',
    icon: 'target',requiredPermission: 'branches.reports.view',excludesAssignedPortfolio: true,
    supportsProduct:false,supportsUser:false,supportsClient:false,supportsSearch:false,
    columns: [
      { key: 'branch', label: 'Sucursal', type: 'text' },
      { key: 'owner', label: 'Responsable', type: 'text', sensitive:true },
      { key: 'metric', label: 'Indicador', type: 'text' },
      { key: 'formula', label: 'Fórmula', type: 'text' },
      { key: 'direction', label: 'Objetivo de dirección', type: 'text' },
      { key: 'starts', label: 'Inicio', type: 'date' },
      { key: 'ends', label: 'Final del período', type: 'date' },
      { key: 'effectiveOn', label: 'Vigente desde', type: 'date' },
      { key: 'cutoff', label: 'Corte evaluado', type: 'date' },
      { key: 'currency', label: 'Moneda', type: 'text' },
      { key: 'target', label: 'Objetivo', type: 'number' },
      { key: 'actual', label: 'Resultado', type: 'number' },
      { key: 'compliance', label: 'Cumplimiento (%)', type: 'percent' },
      { key: 'deviation', label: 'Desviación favorable', type: 'number' },
      { key: 'weight', label: 'Ponderación (%)', type: 'percent' },
      { key: 'weighted', label: 'Aporte ponderado', type: 'number' },
      { key: 'previousEnd', label: 'Corte comparado', type: 'date' },
      { key: 'previous', label: 'Resultado anterior', type: 'number' },
      { key: 'comparison', label: 'Variación vs anterior', type: 'number' },
    ]
  }),
  definition({ code: 'BRANCH_PERFORMANCE', category: 'OPERATIONS', title: 'Desempeño por sucursal',
    description: 'Clientes, préstamos y préstamos activos por sucursal, conforme a los indicadores vigentes de Sucursales.',
    icon: 'chart-column', requiredPermission: 'branches.reports.view', excludesAssignedPortfolio: true,
    supportsDateRange: false, supportsProduct: false, supportsUser: false, supportsSearch: false, supportsClient: false,
    columns: [
      { key: 'code', label: 'Código', type: 'text' }, { key: 'name', label: 'Sucursal', type: 'text' },
      { key: 'clientCount', label: 'Clientes', type: 'integer' }, { key: 'loanCount', label: 'Préstamos', type: 'integer' },
      { key: 'activeLoanCount', label: 'Préstamos activos', type: 'integer' }
    ]
  }),
  definition({ code: 'VAULT_MOVEMENTS', category: 'CASH', title: 'Movimientos y existencias de Bóveda',
    description: 'Movimientos del período y existencia monetaria vigente por moneda, conforme al libro de la Bóveda.',
    icon: 'archive', requiredPermission: 'cash.view', requiresCashModule: true,
    supportsProduct: false, supportsUser: false, supportsSearch: false, supportsClient: false,
    columns: [
      { key: 'operationalDate', label: 'Fecha operativa', type: 'date' }, { key: 'branchName', label: 'Sucursal', type: 'text' },
      { key: 'movementType', label: 'Tipo', type: 'text' }, { key: 'direction', label: 'Dirección', type: 'text' },
      { key: 'status', label: 'Estado', type: 'status' }, { key: 'currency', label: 'Moneda', type: 'text' },
      { key: 'amount', label: 'Importe', type: 'money' }
    ]
  }),
  definition({ code: 'ACCOUNT_LIFECYCLE', category: 'SAVINGS', title: 'Aperturas y cierres de cuentas',
    description: 'Solicitudes, aprobaciones, rechazos y cierres en el historial de la cuenta.', icon: 'calendar-check',
    requiredPermission: 'accounts.view', supportsProduct: false, supportsUser: false, supportsSearch: false, supportsClient: false,
    columns: [
      { key: 'eventDate', label: 'Fecha local', type: 'date' }, { key: 'accountNumber', label: 'Cuenta', type: 'text' },
      { key: 'branch', label: 'Sucursal', type: 'text' }, { key: 'eventType', label: 'Evento', type: 'status' },
      { key: 'status', label: 'Estado resultante', type: 'status' }
    ]
  }),
  definition({ code: 'CASH_SESSION_RECONCILIATION', category: 'CASH', title: 'Aperturas, cierres y cuadre de Caja',
    description: 'Jornadas con importe de apertura y última revisión de cuadre registrada.', icon: 'clipboard-clock',
    requiredPermission: 'cash.view', additionalReadPermission: 'cash.sessions.review', requiresCashModule: true,
    supportsProduct: false, supportsUser: false, supportsSearch: false, supportsClient: false,
    columns: [
      { key: 'operationalDate', label: 'Fecha operativa', type: 'date' }, { key: 'sessionCode', label: 'Jornada', type: 'text' },
      { key: 'branchName', label: 'Sucursal', type: 'text' }, { key: 'cashRegisterName', label: 'Caja', type: 'text' },
      { key: 'status', label: 'Estado de jornada', type: 'status' }, { key: 'currency', label: 'Moneda', type: 'text' },
      { key: 'openingAmount', label: 'Apertura', type: 'money' }, { key: 'closureStatus', label: 'Estado de cuadre', type: 'status' },
      { key: 'expectedTotal', label: 'Esperado', type: 'money' }, { key: 'declaredTotal', label: 'Declarado', type: 'money' },
      { key: 'differenceTotal', label: 'Diferencia registrada', type: 'money' }
    ]
  }),
  definition({ code: 'PORTFOLIO_AT_RISK', category: 'LOANS', title: 'Cartera en riesgo (PAR30, PAR60 y PAR90)',
    description: 'Capital total expuesto de los préstamos con principal vencido hace más de 30, 60 o 90 días. Corte vigente.',
    icon: 'triangle-alert', requiredPermission: 'loans.view',
    supportsDateRange: false, supportsClient: false, supportsSearch: false,
    columns: [
      { key: 'currency', label: 'Moneda', type: 'text' }, { key: 'exposedCapital', label: 'Capital bruto expuesto', type: 'money' },
      { key: 'capital30', label: 'Capital >30 días', type: 'money' }, { key: 'par30', label: 'PAR30 (%)', type: 'percent' },
      { key: 'capital60', label: 'Capital >60 días', type: 'money' }, { key: 'par60', label: 'PAR60 (%)', type: 'percent' },
      { key: 'capital90', label: 'Capital >90 días', type: 'money' }, { key: 'par90', label: 'PAR90 (%)', type: 'percent' }
    ]
  }),
  definition({ code: 'CREDIT_CONCENTRATION', category: 'LOANS', title: 'Concentración de crédito por deudor',
    description: 'Capital expuesto de cada deudor como proporción de la cartera autorizada de la misma moneda.',
    icon: 'chart-column', requiredPermission: 'loans.view', additionalReadPermission: 'clients.view',
    supportsDateRange: false, supportsClient: false, supportsSearch: false,
    columns: [
      { key: 'clientName', label: 'Deudor', type: 'text', sensitive: true }, { key: 'currency', label: 'Moneda', type: 'text' },
      { key: 'exposedCapital', label: 'Capital expuesto', type: 'money' }, { key: 'share', label: 'Participación (%)', type: 'percent' }
    ]
  }),
  definition({ code: 'INSTITUTIONAL_PROFITABILITY', category: 'OPERATIONS', title: 'Rentabilidad institucional',
    description: 'ROA y ROE sobre el mayor contable en moneda base, en el período seleccionado y su comparativo. Razones sin anualizar.',
    icon: 'chart-column', requiredPermission: 'accounting.view', additionalReadPermission: 'branches.view-all',
    requiredExportPermission: 'accounting.export', excludesAssignedPortfolio: true,
    supportsBranch: false, supportsProduct: false, supportsUser: false, supportsClient: false, supportsSearch: false,
    columns: [
      { key: 'from', label: 'Desde', type: 'date' }, { key: 'to', label: 'Hasta', type: 'date' },
      { key: 'coverageFrom', label: 'Inicio de cobertura', type: 'date' },
      { key: 'openingDate', label: 'Fecha de apertura evaluada', type: 'date' },
      { key: 'currency', label: 'Moneda base', type: 'text' }, { key: 'netResult', label: 'Resultado neto', type: 'money' },
      { key: 'averageAssets', label: 'Activo promedio', type: 'money' }, { key: 'averageEquity', label: 'Patrimonio promedio', type: 'money' },
      { key: 'roa', label: 'ROA (%)', type: 'percent' }, { key: 'roe', label: 'ROE (%)', type: 'percent' },
      { key: 'methodologyVersion', label: 'Versión de metodología', type: 'integer' },
      { key: 'netInterest', label: 'Interés neto', type: 'money' }, { key: 'grossIncome', label: 'Ingreso bruto', type: 'money' },
      { key: 'operatingExpense', label: 'Gastos operativos', type: 'money' },
      { key: 'margin', label: 'Margen financiero (%)', type: 'percent' },
      { key: 'efficiency', label: 'Eficiencia operativa (%)', type: 'percent' }, { key: 'status', label: 'Cobertura', type: 'text' }
    ]
  }),
  definition({ code: 'BANK_RECONCILIATION', category: 'RECONCILIATION', title: 'Conciliación bancaria',
    description: 'Cortes bancarios, partidas del mayor y extractos. Incluye el historial de propuestas y decisiones registradas hasta la fecha final.',
    icon: 'scale', requiredPermission: 'accounting.view', requiredExportPermission: 'accounting.export', excludesAssignedPortfolio: true,
    supportsProduct: false, supportsUser: false, supportsClient: false,
    columns: [
      { key: 'date', label: 'Fecha', type: 'date' }, { key: 'bankName', label: 'Banco', type: 'text' },
      { key: 'source', label: 'Origen', type: 'text' }, { key: 'status', label: 'Estado', type: 'text' },
      { key: 'reference', label: 'Referencia', type: 'text', sensitive: true }, { key: 'imports', label: 'Importaciones', type: 'integer' },
      { key: 'currency', label: 'Moneda', type: 'text' }, { key: 'amount', label: 'Importe', type: 'money' },
      { key: 'statementBalance', label: 'Saldo extracto', type: 'money' }, { key: 'ledgerBalance', label: 'Saldo libros', type: 'money' },
      { key: 'difference', label: 'Diferencia al corte', type: 'money' },
      { key: 'openingBalance', label: 'Saldo inicial', type: 'money' },
      { key: 'debit', label: 'Débito del banco', type: 'money' }, { key: 'credit', label: 'Crédito del banco', type: 'money' },
      { key: 'runningBalance', label: 'Saldo de la partida', type: 'money' },
      { key: 'transactionId', label: 'ID de la transacción', type: 'text', sensitive: true },
      { key: 'daysSinceMovement', label: 'Días al corte', type: 'integer' },
      { key: 'matchId', label: 'ID del vínculo', type: 'text' }
    ]
  }),
  definition({ code: 'PAYMENT_AGREEMENTS', category: 'COLLECTIONS', title: 'Acuerdos de pago',
    description: 'Acuerdos registrados y su estado vigente, con acceso al préstamo de origen.',
    icon: 'calendar-check', requiredPermission: 'collections.view', supportsClient: false,
    columns: [
      { key: 'createdDate', label: 'Fecha de registro', type: 'date' }, { key: 'loanNumber', label: 'Préstamo', type: 'text' },
      { key: 'status', label: 'Estado', type: 'status' }, { key: 'endedDate', label: 'Fecha de término', type: 'date' }
    ]
  }),
  definition({ code: 'CREDIT_APPLICATIONS_ASSESSMENTS', category: 'LOANS', title: 'Solicitudes y evaluaciones crediticias',
    description: 'Solicitudes registradas y versiones de evaluación guardadas en su expediente. Los documentos se consultan en el préstamo.',
    icon: 'clipboard-list', requiredPermission: 'loans.view', supportsClient: false,
    columns: [
      { key: 'registeredDate', label: 'Fecha de solicitud', type: 'date' },
      { key: 'loanNumber', label: 'Préstamo', type: 'text' }, { key: 'status', label: 'Estado actual', type: 'status' },
      { key: 'currency', label: 'Moneda solicitud', type: 'text' }, { key: 'principal', label: 'Capital solicitado vigente', type: 'money' },
      { key: 'version', label: 'Versión de evaluación', type: 'integer' }, { key: 'recordedDate', label: 'Fecha de evaluación', type: 'date' },
      { key: 'termsRevision', label: 'Revisión de términos evaluada', type: 'integer' }
    ]
  }),
  definition({ code: 'SAVINGS_CONCENTRATION', category: 'SAVINGS', title: 'Concentración de captaciones',
    description: 'Saldo contable positivo atribuido por titular o cotitular aprobado, con participación por moneda al cierre de la fecha final.',
    icon: 'chart-column', requiredPermission: 'accounts.view', additionalReadPermission: 'clients.view',
    supportsProduct: false, supportsUser: false, supportsClient: false, supportsSearch: false,
    columns: [
      { key: 'holder', label: 'Titular o cotitular', type: 'text', sensitive: true },
      { key: 'currency', label: 'Moneda', type: 'text' }, { key: 'accounts', label: 'Cuentas con saldo', type: 'integer' },
      { key: 'balance', label: 'Saldo contable', type: 'money' }, { key: 'share', label: 'Participación (%)', type: 'percent' }
    ]
  }),
  definition({ code: 'AUTO_DEBIT_MANDATES', category: 'COLLECTIONS', title: 'Cobros automáticos y mandatos',
    description: 'Mandatos por fecha de registro y ejecuciones por fecha de obligación, con su estado e intentos registrados.',
    icon: 'calendar-check', requiredPermission: 'accounts.view', additionalReadPermission: 'loans.view', supportsClient: false,
    columns: [
      { key: 'day', label: 'Fecha', type: 'date' }, { key: 'source', label: 'Registro', type: 'text' },
      { key: 'loanNumber', label: 'Préstamo', type: 'text' }, { key: 'mandateType', label: 'Modalidad', type: 'text' },
      { key: 'status', label: 'Estado', type: 'status' }, { key: 'currency', label: 'Moneda', type: 'text' },
      { key: 'startsOn', label: 'Vigente desde', type: 'date' }, { key: 'endsOn', label: 'Vigente hasta', type: 'date' },
      { key: 'maxAmount', label: 'Límite del mandato', type: 'money' }, { key: 'amount', label: 'Importe registrado', type: 'money' },
      { key: 'attempts', label: 'Intentos', type: 'integer' }
    ]
  }),
  definition({ code: 'CREDIT_GUARANTEES', category: 'LOANS', title: 'Garantías vinculadas a créditos',
    description: 'Vínculos, validación y requisitos de garantías y garantes. La valoración detallada se consulta en el expediente.',
    icon: 'shield-check', requiredPermission: 'guarantees.view', additionalReadPermission: 'loans.view', supportsClient: false,
    columns: [
      { key: 'loanNumber', label: 'Préstamo', type: 'text' }, { key: 'date', label: 'Vinculada desde', type: 'date' },
      { key: 'kind', label: 'Clase', type: 'text' }, { key: 'assetType', label: 'Tipo de bien', type: 'text' },
      { key: 'status', label: 'Estado del vínculo', type: 'text' }, { key: 'validation', label: 'Validación', type: 'status' },
      { key: 'required', label: 'Requerida por el producto', type: 'text' }
    ]
  }),
  definition({ code: 'COLLECTION_GOAL_ATTAINMENT', category: 'COLLECTIONS', title: 'Cumplimiento de metas de cobranza',
    description: 'Avances guardados y cierres sobre las metas registradas. Cada resultado usa la unidad y el objetivo de su meta.',
    icon: 'target', requiredPermission: 'collection-goals.view', additionalReadPermission: 'branches.view-all',
    excludesAssignedPortfolio: true, supportsBranch: false, supportsClient: false,
    columns: [
      { key: 'name', label: 'Meta', type: 'text' }, { key: 'date', label: 'Fecha de corte', type: 'date' },
      { key: 'scopeType', label: 'Alcance', type: 'text' }, { key: 'scopeBranches', label: 'Sucursales configuradas', type: 'text' },
      { key: 'scopeUser', label: 'Usuario de la meta', type: 'text' }, { key: 'measuredAt', label: 'Calculado (UTC)', type: 'text' },
      { key: 'metric', label: 'Indicador', type: 'text' }, { key: 'currency', label: 'Moneda de la meta', type: 'text' },
      { key: 'target', label: 'Objetivo', type: 'number' }, { key: 'actual', label: 'Resultado', type: 'number' },
      { key: 'baselineOverdue', label: 'Vencido al fijar la meta', type: 'money' },
      { key: 'percentage', label: 'Cumplimiento (%)', type: 'percent' }, { key: 'status', label: 'Estado', type: 'text' },
      { key: 'crossLoanRecovery', label: 'Capital imputado entre préstamos (incluido en recibos)', type: 'money' }
    ]
  }),
  definition({ code: 'PORTFOLIO_HISTORY_COMPARISON', category: 'OPERATIONS', title: 'Evolución histórica de cartera por sucursal',
    description: 'Capital y prestatarios en dos cortes exactos guardados. Las sucursales se conservan según el corte; no sumes prestatarios de distintas sucursales.',
    icon: 'chart-column', requiredPermission: 'loans.view', additionalReadPermission: 'branches.reports.view',
    supportsClient: false, supportsSearch: false,
    columns: [
      { key: 'branch', label: 'Sucursal', type: 'text' }, { key: 'currency', label: 'Moneda', type: 'text' },
      { key: 'openingCapital', label: 'Capital inicial', type: 'money' }, { key: 'closingCapital', label: 'Capital final', type: 'money' },
      { key: 'capitalChange', label: 'Variación de capital', type: 'money' }, { key: 'growth', label: 'Crecimiento (%)', type: 'percent' },
      { key: 'openingBorrowers', label: 'Prestatarios al inicio', type: 'integer' },
      { key: 'closingBorrowers', label: 'Prestatarios al final', type: 'integer' }
    ]
  }),
  definition({ code: 'PORTFOLIO_ARREARS_MIGRATION', category: 'COLLECTIONS', title: 'Migración de mora entre cortes',
    description: 'Compara ambos cortes guardados por moneda e incluye préstamos observados en uno solo. Una transición describe la cartera y no acredita un cobro.',
    icon: 'chart-column', requiredPermission: 'loans.view', supportsClient: false, supportsSearch: false,
    columns: [
      { key: 'currency', label: 'Moneda', type: 'text' }, { key: 'fromBucket', label: 'Estado inicial', type: 'text' },
      { key: 'toBucket', label: 'Estado final', type: 'text' }, { key: 'loans', label: 'Préstamos', type: 'integer' },
      { key: 'openingCapital', label: 'Capital inicial', type: 'money' }, { key: 'closingCapital', label: 'Capital final', type: 'money' },
      { key: 'capitalChange', label: 'Variación de capital', type: 'money' }
    ]
  }),
  definition({ code: 'SAVINGS_INTEREST_ACTIVITY', category: 'SAVINGS', title: 'Devengo y acreditación de intereses de ahorro',
    description: 'Devengo, acreditación, pagos externos, retenciones y restituciones por mes y moneda. Incluye el pendiente y las reservas al corte.',
    icon: 'chart-column', requiredPermission: 'accounts.view', additionalReadPermission: 'accounting.view',
    supportsClient: false, supportsProduct: false, supportsUser: false, supportsSearch: false,
    columns: [
      { key: 'month', label: 'Mes del evento', type: 'date' }, { key: 'currency', label: 'Moneda', type: 'text' },
      { key: 'accrued', label: 'Devengo contabilizado', type: 'money' },
      { key: 'reversedAccrual', label: 'Devengo revertido', type: 'money' }, { key: 'netAccrued', label: 'Devengo neto', type: 'money' },
      { key: 'credited', label: 'Acreditado', type: 'money' },
      { key: 'reversed', label: 'Acreditación revertida', type: 'money' },
      { key: 'netCredited', label: 'Acreditación neta', type: 'money' },
      { key: 'cashGross', label: 'Bruto en efectivo', type: 'money' }, { key: 'bankGross', label: 'Bruto por banco simulado', type: 'money' },
      { key: 'taxWithheld', label: 'Retención externa', type: 'money' }, { key: 'externalNet', label: 'Neto externo pagado', type: 'money' },
      { key: 'externalReturned', label: 'Bruto externo restituido', type: 'money' }, { key: 'taxReturned', label: 'Retención restituida', type: 'money' }
    ]
  }),
  definition({ code: 'RECORDED_COLLECTION_ATTRIBUTION', category: 'COLLECTIONS', title: 'Cobros por atribución registrada',
    description: 'Pagos por responsable registrado y fecha del recibo. Compara cobros vigentes, anticipos y recibos anulados. La vista de reversiones conserva la fecha de anulación.',
    icon: 'chart-column', requiredPermission: 'collections.view', additionalReadPermission: 'payments.view',
    supportsClient: false, supportsSearch: false,
    columns: [
      { key: 'collector', label: 'Responsable registrado', type: 'text' }, { key: 'currency', label: 'Moneda', type: 'text' },
      { key: 'payments', label: 'Pagos confirmados', type: 'integer' },
      { key: 'regular', label: 'Cuotas regulares', type: 'money' }, { key: 'advance', label: 'Capital anticipado y liquidaciones', type: 'money' },
      { key: 'other', label: 'Otras aplicaciones', type: 'money' },
      { key: 'voided', label: 'Recibos del período anulados', type: 'money' },
      { key: 'currentConfirmed', label: 'Cobros confirmados vigentes', type: 'money' },
      { key: 'crossLoanRecovery', label: 'Capital imputado entre préstamos (incluido en recibos)', type: 'money' }
    ]
  }),
  definition({ code: 'PORTFOLIO_OBSERVATION_SERIES', category: 'LOANS', title: 'Histórico observado de cartera y PAR',
    description: 'Última observación disponible en cada período seleccionado, por moneda. La fecha de captura indica el dato observado durante la jornada.',
    icon: 'chart-column', requiredPermission: 'loans.view', supportsClient: false, supportsSearch: false,
    columns: [
      { key: 'period', label: 'Inicio del período', type: 'date' },
      { key: 'observedOn', label: 'Fecha observada', type: 'date' },
      { key: 'observedAt', label: 'Hora de captura', type: 'text' },
      { key: 'methodologyVersion', label: 'Versión', type: 'integer' },
      { key: 'currency', label: 'Moneda', type: 'text' },
      { key: 'loans', label: 'Préstamos', type: 'integer' },
      { key: 'exposedCapital', label: 'Capital bruto', type: 'money' },
      { key: 'delinquentCapital', label: 'Capital con atraso', type: 'money' },
      { key: 'capital30', label: 'Capital >30 días', type: 'money' }, { key: 'par30', label: 'PAR30 (%)', type: 'percent' },
      { key: 'capital60', label: 'Capital >60 días', type: 'money' }, { key: 'par60', label: 'PAR60 (%)', type: 'percent' },
      { key: 'capital90', label: 'Capital >90 días', type: 'money' }, { key: 'par90', label: 'PAR90 (%)', type: 'percent' }
    ]
  }),
  definition({ code: 'PORTFOLIO_LEDGER_OBSERVATIONS', category: 'LOANS', title: 'Histórico contabilizado de provisiones, castigos y recuperaciones',
    description: 'Componentes de préstamo acumulados al momento de cada observación. Incluye reversos contabilizados. Los acumulados de provisión no equivalen al saldo del mayor.',
    icon: 'chart-column', requiredPermission: 'loans.view', additionalReadPermission: 'accounting.view',
    requiredExportPermission: 'accounting.export', supportsClient: false, supportsSearch: false,
    columns: [
      { key: 'period', label: 'Inicio del período', type: 'date' },
      { key: 'observedOn', label: 'Fecha observada', type: 'date' },
      { key: 'observedAt', label: 'Hora de captura', type: 'text' },
      { key: 'methodologyVersion', label: 'Versión', type: 'integer' },
      { key: 'currency', label: 'Moneda', type: 'text' },
      { key: 'provisionMovements', label: 'Movimientos netos de provisión', type: 'money' },
      { key: 'allowanceConsumed', label: 'Provisión aplicada a castigos', type: 'money' },
      { key: 'principalChargedOff', label: 'Capital castigado neto', type: 'money' },
      { key: 'recoveries', label: 'Recuperaciones netas', type: 'money' }
    ]
  }),
  definition({ code: 'ECONOMIC_GROUP_EXPOSURE', category: 'LOANS', title: 'Exposición y concentración crediticia',
    description: 'Capital vigente por grupo confirmado o dimensión seleccionada. La participación usa la cartera autorizada de la misma moneda.',
    icon: 'chart-column', requiredPermission: 'loans.view', additionalReadPermission: 'clients.compliance.view',
    excludesAssignedPortfolio: true, supportsDateRange: false, supportsClient: false,
    columns: [
      { key: 'label', label: 'Segmento', type: 'text', sensitive: true },
      { key: 'groupName', label: 'Grupo del deudor', type: 'text', sensitive: true },
      { key: 'currency', label: 'Moneda', type: 'text' }, { key: 'loanCount', label: 'Créditos', type: 'integer' },
      { key: 'exposedCapital', label: 'Capital expuesto', type: 'money' },
      { key: 'portfolioCapital', label: 'Capital de referencia', type: 'money' },
      { key: 'share', label: 'Participación (%)', type: 'percent' }
    ]
  }),
  definition({ code: 'COLLATERAL_COVERAGE', category: 'LOANS', title: 'Cobertura de garantías reales',
    description: 'Principal vigente de créditos con garantía real y cobertura efectiva en la misma moneda.',
    icon: 'shield-check', requiredPermission: 'guarantees.view', additionalReadPermission: 'branches.view-all',
    excludesAssignedPortfolio: true, supportsDateRange: false, supportsClient: false,
    columns: [
      { key: 'loanNumber', label: 'Préstamo', type: 'text' }, { key: 'currency', label: 'Moneda', type: 'text' },
      { key: 'principal', label: 'Principal vigente', type: 'money' }, { key: 'assigned', label: 'Valor asignado', type: 'money' },
      { key: 'covered', label: 'Cobertura efectiva', type: 'money' }, { key: 'uncovered', label: 'Principal sin cubrir', type: 'money' },
      { key: 'share', label: 'Cobertura (%)', type: 'percent' }, { key: 'coverageStatus', label: 'Estado de cobertura', type: 'text' },
      { key: 'pending', label: 'Sin valorar', type: 'integer' },
      { key: 'expired', label: 'Vencidas', type: 'integer' }, { key: 'renewal', label: 'Por revalorar', type: 'integer' },
      { key: 'restricted', label: 'Restringidas o distinta moneda', type: 'integer' }
    ]
  }),
  definition({ code: 'COLLECTION_COHORT_EFFECTIVENESS', category: 'COLLECTIONS', title: 'Efectividad de cobranza por cohorte',
    description: 'Capital pendiente al abrir el período y recuperación comprobada al cierre. El filtro de usuario corresponde al gestor de la apertura.',
    icon: 'chart-column', requiredPermission: 'collections.view', additionalReadPermission: 'payments.view',
    supportsClient: false, supportsSearch: false,
    columns: [
      { key: 'opensOn', label: 'Inicio', type: 'date' }, { key: 'endsOn', label: 'Fin', type: 'date' },
      { key: 'methodVersion', label: 'Versión', type: 'integer' }, { key: 'currency', label: 'Moneda', type: 'text' },
      { key: 'openingObservedAt', label: 'Captura inicial (UTC)', type: 'text' },
      { key: 'closingObservedAt', label: 'Captura final (UTC)', type: 'text' },
      { key: 'obligations', label: 'Cuotas de la cohorte', type: 'integer' },
      { key: 'openingOverdue', label: 'Capital vencido inicial', type: 'money' },
      { key: 'newDue', label: 'Capital que venció en el período', type: 'money' },
      { key: 'overdueRecovered', label: 'Recuperado del vencido inicial', type: 'money' },
      { key: 'dueRecovered', label: 'Recuperado de los nuevos vencimientos', type: 'money' },
      { key: 'advance', label: 'Capital anticipado', type: 'money' }, { key: 'reversed', label: 'Capital reversado', type: 'money' },
      { key: 'workouts', label: 'Cuotas de créditos modificados', type: 'integer' },
      { key: 'chargedOff', label: 'Cuotas de créditos castigados', type: 'integer' },
      { key: 'incomplete', label: 'Cuotas con evidencia incompleta', type: 'integer' },
      { key: 'evidenceCoverage', label: 'Capital con evidencia completa (%)', type: 'percent' },
      { key: 'recoveryRate', label: 'Recuperación del vencido inicial (%)', type: 'percent' },
      { key: 'effectiveness', label: 'Efectividad (%)', type: 'percent' },
      { key: 'crossLoanRecovery', label: 'Capital imputado entre préstamos (incluido en recibos)', type: 'money' }
    ]
  }),
  definition({ code: 'COLLECTION_COHORT_RECONCILIATION', category: 'COLLECTIONS', title: 'Conciliación de movimientos de cobranza',
    description: 'Hechos del desembolso y del mayor por componente, con fecha original, registro y relación con el corte observado. Los importes de conceptos distintos se leen por separado.',
    icon: 'scale', requiredPermission: 'collections.view', additionalReadPermission: 'accounting.view',
    requiredExportPermission: 'accounting.export', supportsClient: false, supportsSearch: false, supportsUser: false,
    columns: [
      { key: 'effectiveOn', label: 'Fecha operativa', type: 'date' }, { key: 'originalOn', label: 'Fecha original', type: 'date' },
      { key: 'recordedAt', label: 'Registro UTC', type: 'text' }, { key: 'loanNumber', label: 'Préstamo', type: 'text' },
      { key: 'kind', label: 'Movimiento', type: 'text' }, { key: 'component', label: 'Componente', type: 'text' },
      { key: 'direction', label: 'Lado', type: 'text' }, { key: 'sourceStatus', label: 'Estado de origen', type: 'status' },
      { key: 'timing', label: 'Respecto al corte', type: 'text' }, { key: 'relation', label: 'Período del recibo', type: 'text' },
      { key: 'methodVersion', label: 'Versión del corte', type: 'integer' }, { key: 'currency', label: 'Moneda', type: 'text' },
      { key: 'amount', label: 'Importe del componente', type: 'money' }, { key: 'reference', label: 'Referencia de origen', type: 'text' }
    ]
  }),
  definition({ code: 'COLLECTION_APPROVED_REVISIONS', category: 'COLLECTIONS', title: 'Revisiones aprobadas de cobranza',
    description: 'Cada revisión conserva las cifras aprobadas y la fecha de conocimiento. El corte original continúa disponible por separado.',
    icon: 'clipboard-clock', requiredPermission: 'collections.view', additionalReadPermission: 'payments.view',
    excludesAssignedPortfolio: true, supportsBranch: false, supportsClient: false, supportsSearch: false,
    supportsUser: false, supportsProduct: false,
    columns: [
      { key: 'opensOn', label: 'Inicio', type: 'date' }, { key: 'endsOn', label: 'Fin', type: 'date' },
      { key: 'version', label: 'Revisión', type: 'integer' }, { key: 'methodVersion', label: 'Metodología', type: 'integer' },
      { key: 'recordedThrough', label: 'Evidencia hasta', type: 'text' }, { key: 'currency', label: 'Moneda', type: 'text' },
      { key: 'openingOverdue', label: 'Vencido inicial', type: 'money' }, { key: 'periodDue', label: 'Exigible del calendario inicial', type: 'money' },
      { key: 'originatedDue', label: 'Exigible de nuevas originaciones', type: 'money' },
      { key: 'recovered', label: 'Principal recuperado', type: 'money' }, { key: 'priorReversals', label: 'Reversos de recibos anteriores', type: 'money' },
      { key: 'effectiveness', label: 'Efectividad (%)', type: 'percent' }, { key: 'reference', label: 'Referencia', type: 'text' }
    ]
  }),
  definition({ code: 'COLLECTION_ACTIONS_ACTIVITY', category: 'COLLECTIONS', title: 'Gestiones de cobranza registradas',
    description: 'Gestiones por mes operativo, autor, sucursal registrada y tipo. La cantidad de préstamos distintos corresponde a cada fila.',
    icon: 'list-checks', requiredPermission: 'collections.view', supportsClient: false, supportsSearch: false,
    columns: [
      { key: 'period', label: 'Mes operativo', type: 'date' },
      { key: 'collector', label: 'Autor registrado', type: 'text' }, { key: 'branch', label: 'Sucursal registrada', type: 'text' },
      { key: 'actionType', label: 'Tipo de gestión', type: 'text' }, { key: 'actions', label: 'Gestiones', type: 'integer' },
      { key: 'loans', label: 'Préstamos distintos', type: 'integer' }
    ]
  }),
  definition({ code: 'SAVINGS_BALANCE_HISTORY', category: 'SAVINGS', title: 'Crecimiento de captaciones por sucursal',
    description: 'Saldo del submayor en ambas fechas. La variación porcentual exige un saldo inicial positivo.',
    icon: 'wallet', requiredPermission: 'accounts.view', excludesAssignedPortfolio: true,
    supportsProduct: false, supportsUser: false, supportsClient: false, supportsSearch: false,
    columns: [
      { key: 'branch', label: 'Sucursal', type: 'text' }, { key: 'currency', label: 'Moneda', type: 'text' },
      { key: 'firstDay', label: 'Primer movimiento', type: 'date' },
      { key: 'initialBalance', label: 'Saldo corte inicial', type: 'money' }, { key: 'finalBalance', label: 'Saldo corte final', type: 'money' },
      { key: 'change', label: 'Variación', type: 'money' }, { key: 'growth', label: 'Variación %', type: 'percent' }
    ]
  }),
  definition({ code: 'PROVISION_ALLOWANCE_BALANCE', category: 'LOANS', title: 'Saldos de provisión en el mayor',
    description: 'Apertura, actividad y cierre de las cuentas con rol contable de provisión, incluidos asientos manuales y reversos.',
    icon: 'scale', requiredPermission: 'accounting.view', requiredExportPermission: 'accounting.export',
    excludesAssignedPortfolio: true, supportsBranch: false, supportsProduct: false, supportsUser: false, supportsClient: false, supportsSearch: false,
    columns: [
      { key: 'account', label: 'Cuenta', type: 'text' }, { key: 'name', label: 'Nombre', type: 'text' },
      { key: 'currency', label: 'Moneda', type: 'text' }, { key: 'coverageStart', label: 'Inicio de cobertura', type: 'date' },
      { key: 'opening', label: 'Apertura', type: 'money' }, { key: 'activity', label: 'Movimiento neto asentado', type: 'money' },
      { key: 'linkedActivity', label: 'Neto con hecho vinculado', type: 'money' },
      { key: 'unlinked', label: 'Neto sin hecho vinculado', type: 'money' },
      { key: 'unlinkedLines', label: 'Líneas sin vínculo', type: 'integer' },
      { key: 'closing', label: 'Cierre', type: 'money' }, { key: 'status', label: 'Cobertura', type: 'text' }
    ]
  }),
  definition({ code: 'CLIENT_REGISTRATION_HISTORY', category: 'OPERATIONS', title: 'Crecimiento de clientes registrados',
    description: 'Crecimiento y altas por sucursal histórica, dentro de la población visible al consultar.',
    icon: 'users-round', requiredPermission: 'clients.view', additionalReadPermission: 'branches.reports.view',
    supportsProduct: false, supportsUser: false, supportsClient: false, supportsSearch: false,
    columns: [
      { key: 'branch', label: 'Sucursal histórica', type: 'text' },
      { key: 'opening', label: 'Registrados antes del período', type: 'integer' },
      { key: 'registrations', label: 'Altas en el período', type: 'integer' },
      { key: 'closing', label: 'Registrados al cierre', type: 'integer' },
      { key: 'growth', label: 'Crecimiento (%)', type: 'percent' }
    ]
  }),
  definition({ code: 'COLLECTION_ACTION_RECOVERY', category: 'COLLECTIONS', title: 'Cobros vinculados a gestiones',
    description: 'Recibos confirmados y anulados vinculados a una gestión registrada, por mes, autor, sucursal y moneda.',
    icon: 'hand-coins', requiredPermission: 'collections.view', additionalReadPermission: 'payments.view',
    supportsClient: false, supportsSearch: false,
    columns: [
      { key: 'period', label: 'Mes del recibo', type: 'date' }, { key: 'branch', label: 'Sucursal', type: 'text' },
      { key: 'collector', label: 'Autor de la gestión', type: 'text' }, { key: 'currency', label: 'Moneda', type: 'text' },
      { key: 'actions', label: 'Gestiones vinculadas', type: 'integer' }, { key: 'receipts', label: 'Recibos confirmados', type: 'integer' },
      { key: 'confirmed', label: 'Importe confirmado', type: 'money' }, { key: 'voided', label: 'Importe anulado', type: 'money' },
      { key: 'crossLoanRecovery', label: 'Capital imputado entre préstamos (incluido en recibos)', type: 'money' }
    ]
  }),
  definition({ code: 'SAVINGS_GROUP_CONCENTRATION', category: 'SAVINGS', title: 'Concentración de captaciones por grupo',
    description: 'Saldos atribuidos por grupo económico aprobado al cierre de la fecha final. Los titulares sin grupo conservan su propio segmento.',
    icon: 'chart-column', requiredPermission: 'accounts.view', additionalReadPermission: 'clients.compliance.view',
    excludesAssignedPortfolio: true, supportsProduct: false, supportsUser: false,
    supportsClient: false, supportsSearch: false,
    columns: [
      { key: 'holder', label: 'Grupo o titular', type: 'text', sensitive: true }, { key: 'currency', label: 'Moneda', type: 'text' },
      { key: 'accounts', label: 'Cuentas', type: 'integer' }, { key: 'balance', label: 'Saldo positivo visible', type: 'money' },
      { key: 'share', label: 'Participación (%)', type: 'percent' }
    ]
  }),
  definition({ code: 'SAVINGS_INSURED_COVERAGE', category: 'SAVINGS', title: 'Cobertura asegurada de captaciones',
    description: 'Cobertura interna según la política aprobada por moneda y vigente al cierre de la fecha final.',
    icon: 'shield-check', requiredPermission: 'accounts.view', additionalReadPermission: 'accounting.view',
    excludesAssignedPortfolio: true, supportsBranch: false, supportsClient: false, supportsProduct: false, supportsUser: false, supportsSearch: false,
    columns: [
      { key: 'holder', label: 'Titular o cotitular', type: 'text', sensitive: true },
      { key: 'currency', label: 'Moneda', type: 'text' }, { key: 'accounts', label: 'Cuentas', type: 'integer' },
      { key: 'balance', label: 'Saldo positivo atribuido', type: 'money' },
      { key: 'insured', label: 'Importe asegurado', type: 'money' },
      { key: 'uninsured', label: 'Importe no asegurado', type: 'money' },
      { key: 'coverage', label: 'Cobertura interna', type: 'text' }
    ]
  }),
  definition({ code: 'CROSS_LOAN_RECOVERY', category: 'COLLECTIONS', title: 'Recuperaciones entre préstamos',
    description: 'Imputaciones documentadas por recibo y obligación de origen. El período incluye la fecha original del recibo y los reversos de imputación.',
    icon: 'hand-coins', requiredPermission: 'collections.view', additionalReadPermission: 'payments.view', supportsClient: false,
    columns: [
      { key: 'receiptDate', label: 'Fecha del recibo', type: 'date' },
      { key: 'receipt', label: 'Recibo', type: 'text', sensitive: true },
      { key: 'payingLoan', label: 'Préstamo del recibo', type: 'text', sensitive: true },
      { key: 'originLoan', label: 'Préstamo de origen', type: 'text', sensitive: true },
      { key: 'installment', label: 'Cuota de origen', type: 'integer' },
      { key: 'relation', label: 'Relación acreditada', type: 'text' },
      { key: 'effectiveOn', label: 'Fecha de imputación', type: 'date' },
      { key: 'currency', label: 'Moneda', type: 'text' },
      { key: 'amount', label: 'Capital asignado', type: 'money' },
      { key: 'attributed', label: 'Capital imputado vigente', type: 'money' },
      { key: 'status', label: 'Estado', type: 'text' },
      { key: 'reversedOn', label: 'Reverso de imputación', type: 'date' }
    ]
  })
];

/** El catálogo publicado: `supportsStatus` solo donde la consulta interpreta ese selector. */
export const REPORT_CATALOG: ReportDefinition[] = CATALOG_DEFINITIONS.map((report) => {
  const statusFilter = STATUS_FILTERS[report.code];
  return statusFilter
    ? { ...report, supportsStatus: true, statusFilter }
    : { ...report, supportsStatus: false };
});

export const REPORT_BY_CODE = new Map(
  REPORT_CATALOG.map((report) => [report.code, report])
);
