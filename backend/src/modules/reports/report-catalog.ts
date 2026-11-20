export const REPORT_CODES = [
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
  'EMPLOYEE_PAYROLL_HISTORY'
] as const;

export type ReportCode = typeof REPORT_CODES[number];
export interface ReportStatusFilter {
  label: string;
  values: readonly string[];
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
  DRAFT: 'Borrador', PENDING_APPROVAL: 'Pendiente de aprobación',
  APPROVED_PENDING_DOCUMENTS: 'Aprobado, faltan documentos',
  READY_FOR_DISBURSEMENT: 'Listo para desembolso', DISBURSED: 'Desembolsado',
  ACTIVE: 'Activo', INACTIVE: 'Inactivo', ARCHIVED: 'Archivado', PAID: 'Pagado',
  DEFAULTED: 'En incumplimiento', REJECTED: 'Rechazado', CANCELED: 'Cancelado',
  PENDING: 'Pendiente', PARTIAL: 'Pago parcial', READY_TO_APPLY: 'Listo para aplicar',
  APPLIED: 'Aplicado', OPEN: 'Abierta', KEPT: 'Cumplida', BROKEN: 'Incumplida',
  CONFIRMED: 'Confirmado', POSTED: 'Registrado', VOIDED: 'Anulado', REVERSED: 'Reversado'
};

/**
 * Qué filtra «Estado» en cada reporte, tal como lo aplica su consulta en
 * `reports.repository.ts` (`$5`): el estado del préstamo, de la cuota, de la
 * promesa, del cliente, del desembolso, de la caja o del movimiento. Los
 * valores son los que admite esa columna, acotados a los que el reporte puede
 * devolver. Un reporte sin entrada no ofrece filtro de estado.
 */
const STATUS_FILTERS: Partial<Record<ReportCode, ReportStatusFilter>> = {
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
  PAYMENT_PROMISES: { label: 'Estado', values: ['OPEN', 'KEPT', 'BROKEN', 'CANCELED'] },
  CLIENTS: { label: 'Estado', values: CLIENT_STATUSES },
  DELINQUENT_CLIENTS: { label: 'Estado', values: CLIENT_STATUSES },
  DISBURSEMENTS: { label: 'Estado', values: ['CONFIRMED', 'REVERSED'] },
  CASH_REGISTERS: { label: 'Estado de la caja', values: ['ACTIVE', 'INACTIVE', 'ARCHIVED'] },
  CASH_MOVEMENTS: { label: 'Estado', values: ['CONFIRMED', 'POSTED', 'VOIDED', 'REVERSED'] }
};

export type ReportColumnType = 'text' | 'integer' | 'money' | 'date' | 'status';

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
  clientName: 'btrim(client.first_name || \' \' || client.last_name)',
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
    'OPERATIONS' | 'CASH' | 'PAYROLL';
  title: string;
  description: string;
  icon: string;
  columns: ReportColumn[];
  supportsDateRange: boolean;
  supportsBranch: boolean;
  supportsProduct: boolean;
  supportsStatus: boolean;
  supportsUser: boolean;
  exportFormats: Array<'pdf' | 'xlsx'>;
  /**
   * El filtro de estado que la consulta aplica de verdad: su rótulo y los
   * valores válidos. Solo existe donde la consulta filtra por estado; el resto
   * de los reportes no lo ofrece (antes lo declaraban y lo ignoraban).
   */
  statusFilter?: ReportStatusFilter;
  requiredPermission?: string;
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
const clientColumns: ReportColumn[] = [
  { key: 'clientName', label: 'Cliente', type: 'text' },
  { key: 'documentNumber', label: 'Identificación', type: 'text', sensitive: true },
  { key: 'phone', label: 'Teléfono', type: 'text', sensitive: true },
  { key: 'status', label: 'Estado', type: 'status' },
  { key: 'activeLoans', label: 'Préstamos activos', type: 'integer' },
  { key: 'balance', label: 'Saldo', type: 'money' }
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
    exportFormats: ['pdf', 'xlsx'],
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

  definition({ code: 'COLLECTIONS_PERIOD', category: 'COLLECTIONS', title: 'Cobros por período', description: 'Cobros confirmados dentro del rango seleccionado.', icon: 'hand-coins', columns: paymentColumns }),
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
  definition({ code: 'PAYMENTS_RECEIVED', category: 'PAYMENTS', title: 'Reporte de pagos', description: 'Detalle de pagos confirmados y sus recibos.', icon: 'receipt-text', columns: paymentColumns, requiredPermission: 'payments.view' }),

  definition({ code: 'CLIENTS', category: 'CLIENTS', title: 'Clientes', description: 'Directorio de clientes con cartera relacionada.', icon: 'users-round', columns: clientColumns, supportsProduct: false, supportsDateRange: false, requiredPermission: 'clients.view' }),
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
    description: 'Indicadores oficiales de cartera, cobros y mora.', icon: 'layout-dashboard',
    columns: [
      { key: 'metric', label: 'Indicador', type: 'text' },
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
  })
];

/** El catálogo publicado: `supportsStatus` solo donde la consulta filtra por estado. */
export const REPORT_CATALOG: ReportDefinition[] = CATALOG_DEFINITIONS.map((report) => {
  const statusFilter = STATUS_FILTERS[report.code];
  return statusFilter
    ? { ...report, supportsStatus: true, statusFilter }
    : { ...report, supportsStatus: false };
});

export const REPORT_BY_CODE = new Map(
  REPORT_CATALOG.map((report) => [report.code, report])
);
