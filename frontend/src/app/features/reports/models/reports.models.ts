export type DetailedReportFormat = 'pdf' | 'xlsx' | 'csv';

export interface ReportExportJob {
  id: string;
  status: 'PENDING' | 'RUNNING' | 'SUCCEEDED' | 'FAILED' | 'CANCELED';
  expiresAt: string;
  message: string | null;
}

/**
 * Un renglón del resumen operativo, agrupado por moneda.
 *
 * Las métricas concretas dependen del bloque —cartera, cobros, reversiones—
 * y por eso el índice es abierto: cada bloque aporta las suyas y la pantalla
 * las lee por nombre.
 */
export interface ReportCurrencySummary {
  currency: string;
  [metric: string]: string | number;
}

/** Un día del flujo de caja: lo que entró, lo que salió y la diferencia. */
export interface ReportCashFlowRow {
  date: string;
  currency: string;
  inflow: number;
  outflow: number;
  net: number;
}

/** Anulaciones y reversiones del período, por tipo y moneda. */
export interface ReportReversalRow {
  type: string;
  currency: string;
  count: number;
  amount: number;
}

/** Préstamos agrupados por estado, con su importe por moneda. */
export interface ReportLoansByStatusRow {
  status: string;
  currency: string;
  count: number;
  amount: number;
}

/** Carga de trabajo de cada cobrador dentro del período. */
export interface ReportCollectorRow {
  id: string;
  name: string;
  currency: string;
  assignedClients: number;
  assignedLoans: number;
  payments: number;
  collected: number;
  overdue: number;
}

/** Cliente en mora, con lo vencido y cuánto lleva atrasado. */
export interface ReportDelinquentRow {
  name: string;
  loanId: string;
  loanNumber: string;
  currency: string;
  overdue: number;
  daysOverdue: number;
}

/** Cuota o compromiso que vence dentro del período consultado. */
export interface ReportUpcomingRow {
  id: string;
  type: string;
  clientName: string;
  installmentNumber: number;
  dueDate: string;
  currency: string;
  amount: number;
}

export interface OperationalReport {
  organization: { name: string; currency: string; timezone: string };
  period: { from: string; to: string; operationalDate: string };
  dateBasis: { metric: string; basis: string }[];
  portfolio: ReportCurrencySummary[];
  collections: ReportCurrencySummary[];
  cashFlow: ReportCashFlowRow[];
  reversals: ReportReversalRow[];
  loansByStatus: ReportLoansByStatusRow[];
  collectors: ReportCollectorRow[];
  delinquentClients: ReportDelinquentRow[];
  upcoming: ReportUpcomingRow[];
  /* Catálogos para los desplegables de filtro; el servidor los envía ya
     recortados al alcance de quien consulta. */
  options: ReportFilterOptions;
}

/** Cómo se pinta y se alinea una columna del reporte. */
export type ReportColumnType =
  | 'text' | 'money' | 'number' | 'integer' | 'date' | 'percent' | 'status';

export interface ReportColumn {
  key: string;
  label: string;
  type: ReportColumnType;
  sortable?: boolean;
}

export interface ReportCategory {
  code: string;
  name: string;
}

/**
 * Metadatos de un reporte, no sus datos.
 *
 * El backend publica este catálogo aparte de la ejecución, así que la
 * pantalla sabe qué reportes existen, qué filtros admite cada uno y si esta
 * persona puede exportarlo **sin ejecutar ninguno**. Es lo que permite pintar
 * el catálogo entero de golpe y barato.
 */
export interface ReportDefinition {
  code: string;
  category: string;
  title: string;
  description: string;
  /** Nombre del icono de Lucide, en kebab-case. */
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
  /** Rótulo y valores del filtro de estado que la consulta aplica de verdad. */
  statusFilter?: { label: string; values: string[]; defaultValue?: string };
  exportFormats: DetailedReportFormat[];
  canExport: boolean;
  canExportAsync?: boolean;
}

export interface ModuleReportLink {
  id: string;
  title: string;
  module: string;
  route: string;
  query: Record<string, string>;
}

export interface ReportCatalog {
  moduleReports?: ModuleReportLink[];
  categories: ReportCategory[];
  reports: ReportDefinition[];
}

export interface ReportSummaryValue {
  label: string;
  value: string | number | null;
  type: ReportColumnType;
  currency?: string;
  /**
   * Concepto estable del backend (p. ej. EXTERNAL_NET en desembolsos). La
   * pantalla solo presenta: nunca recalcula importes con la página visible.
   */
  metric?: string;
}

export interface ReportPagination {
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}

export interface ReportOption {
  id: string;
  name: string;
}

export interface ReportFilterOptions {
  branches: ReportOption[];
  products: ReportOption[];
  users: ReportOption[];
  clients: ReportOption[];
  statuses?: string[];
}

export interface DetailedReport {
  report: ReportDefinition;
  organization: { name: string; currency: string; timezone: string };
  period: { from: string; to: string; operationalDate: string };
  summary: ReportSummaryValue[];
  rows: Record<string, unknown>[];
  pagination: ReportPagination;
  options: ReportFilterOptions;
}

/** Lo que la pantalla envía; el servidor ignora lo que el reporte no admite. */
export interface DetailedReportFilters {
  from: string;
  to: string;
  productId: string;
  status: string;
  userId: string;
  clientId: string;
  branchId: string;
  search: string;
  page: number;
  pageSize: number;
  partyType?: 'PERSON' | 'COMPANY' | '';
  sortBy?: string;
  sortDirection?: 'asc' | 'desc';
}

export function emptyDetailedReportFilters(): DetailedReportFilters {
  return {
    from: '', to: '', productId: '', status: '', userId: '', clientId: '',
    branchId: '', search: '', page: 1, pageSize: 25, partyType: ''
  };
}

export interface ProfitabilityMethodology {
  id: string;
  version: number;
  effectiveOn: string;
  basis: string;
  classifications: Record<string, string>;
  status: 'PROPOSED' | 'APPROVED' | 'REJECTED';
  preparedBy: string;
  decisionReason: string | null;
}

export type CollectionMethodology = Omit<ProfitabilityMethodology, 'id' | 'classifications'>;

export interface CollectionRevision {
  id: string;
  version: number;
  opensOn: string;
  closesOn: string;
  methodVersion: number;
  reason: string;
  proposedBy: string;
  status: 'PROPOSED' | 'APPROVED' | 'REJECTED';
  evidenceComplete: boolean;
  decisionReason: string | null;
  amounts: Array<{ currency: string; openingOverdue: string; periodDue: string;
    originatedDue: string; recovered: string; priorReversals: string }>;
}
