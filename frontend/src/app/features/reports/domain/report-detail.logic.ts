import { percent, quantity } from '../../../shared/format/number-format';
import { formatMoney } from '../../../shared/utils/currency';
import { statusLabel } from '../../../shared/utils/ui-language';
import { pickListState } from '../../../shared/services/list-state.service';
import {
  type DetailedReportFilters,
  type ReportDefinition,
  type ReportFilterOptions,
  emptyDetailedReportFilters
} from '../models/reports.models';
import { activeFilterFields } from './reports-catalog.logic';

/**
 * Presentación del visor de reportes: formato de celdas, filtros recordados y
 * filtros activos. Funciones puras: no calculan importes, solo los escriben.
 */

/** Tamaños de página que admite el servidor (10–100). */
export const REPORT_PAGE_SIZES = [10, 25, 50, 100] as const;

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const STATUS = /^[A-Z][A-Z0-9_]{0,39}$/;

/**
 * Tipos que se alinean a la derecha. El servidor envía `integer` (cuotas,
 * préstamos activos) además de `money`; antes solo se reconocían `number` y
 * `money`, y las cantidades salían a la izquierda y sin separador de miles.
 */
export function isNumericType(type: string): boolean {
  return type === 'money' || type === 'number' || type === 'integer' || type === 'percent';
}

const reportStatusLabels: Record<string, string> = {
  GROUP: 'Grupo económico', BORROWER: 'Deudor', SECTOR: 'Sector económico',
  PRODUCT: 'Producto', CURRENCY: 'Moneda', BRANCH: 'Sucursal',
  DORMANT: 'Inactiva', RESTRICTED: 'Con restricción', REQUESTED: 'Solicitud registrada',
  ORIGINAL: 'Original', CORRECTION: 'Corrección', PENDING_REVIEW: 'Por revisar',
  FALSE_POSITIVE: 'Falso positivo', CANCELLED: 'Cancelado',
  MONTHLY: 'Mensual', QUARTERLY: 'Trimestral', ANNUAL: 'Anual'
};

export function reportStatusLabel(value: string): string {
  return reportStatusLabels[value] ?? statusLabel(value);
}

/** `2026-08-26` → `26/08/2026` (DATE.short). Sin zona: es un día, no un instante. */
export function calendarDate(value: string): string {
  if (!ISO_DATE.test(value)) return value;
  const [year, month, day] = value.split('-');
  return `${day}/${month}/${year}`;
}

/** Escribe un valor según el tipo que declara el servidor; nunca lo recalcula. */
export function formatReportValue(value: unknown, type: string, currency: string): string {
  if (value === null || value === undefined || value === '') return '—';
  switch (type) {
    case 'money': return formatMoney(Number(value), currency);
    case 'percent': return percent(Number(value));
    case 'integer': return quantity(Number(value));
    case 'number': return quantity(Number(value), 2);
    case 'date': return calendarDate(String(value));
    case 'status': return reportStatusLabel(String(value));
    default: return String(value);
  }
}

/** La fecha final antes de la inicial: el servidor respondería 400. */
export function dateRangeError(from: string, to: string): string {
  return from && to && from > to
    ? 'La fecha final debe ser igual o posterior a la inicial.'
    : '';
}

/**
 * Filtros recordados de un reporte, validados campo a campo.
 *
 * Solo se aceptan fechas ISO, identificadores UUID, estados con forma de
 * código y tamaños de página que admite el servidor. Un valor raro vuelve al
 * de omisión en lugar de llegar a la consulta.
 */
export function restoreReportFilters(saved: Partial<DetailedReportFilters> | null): DetailedReportFilters {
  const value = pickListState(emptyDetailedReportFilters(), saved);
  const date = (text: string) => (ISO_DATE.test(text) ? text : '');
  const id = (text: string) => (UUID.test(text) ? text : '');
  const restored: DetailedReportFilters = {
    from: date(value.from),
    to: date(value.to),
    productId: id(value.productId),
    userId: id(value.userId),
    clientId: id(value.clientId),
    branchId: id(value.branchId),
    status: STATUS.test(value.status) ? value.status : '',
    partyType: value.partyType === 'PERSON' || value.partyType === 'COMPANY' ? value.partyType : '',
    search: value.search.slice(0, 120),
    page: Number.isInteger(value.page) && value.page >= 1 ? value.page : 1,
    pageSize: (REPORT_PAGE_SIZES as readonly number[]).includes(value.pageSize) ? value.pageSize : 25
  };
  if (dateRangeError(restored.from, restored.to)) {
    restored.from = '';
    restored.to = '';
  }
  return restored;
}

/**
 * Descarta filtros que apuntan a opciones fuera del alcance actual: una
 * sucursal o un cobrador recordados que el servidor ya no ofrece (cambió el
 * alcance o el permiso) no se siguen enviando a escondidas.
 */
export function dropUnavailableFilters(
  filters: DetailedReportFilters,
  options: ReportFilterOptions
): { filters: DetailedReportFilters; changed: boolean } {
  const next = { ...filters };
  const check = (key: 'branchId' | 'productId' | 'userId' | 'clientId', list: { id: string }[] | undefined) => {
    if (next[key] && !(list ?? []).some((option) => option.id === next[key])) next[key] = '';
  };
  check('branchId', options.branches);
  check('productId', options.products);
  check('userId', options.users);
  check('clientId', options.clients);
  if (next.status && options.statuses?.length && !options.statuses.includes(next.status)) next.status = '';
  const changed = (['branchId', 'productId', 'userId', 'clientId', 'status'] as const)
    .some((key) => next[key] !== filters[key]);
  return { filters: next, changed };
}

export interface ReportFilterChip {
  field: 'dates' | 'branch' | 'product' | 'status' | 'user' | 'client' | 'search' | 'partyType';
  label: string;
}

/** Los filtros puestos, en palabras, para verlos sin abrir el panel. */
export function reportFilterChips(
  definition: ReportDefinition,
  filters: DetailedReportFilters,
  options: ReportFilterOptions | null
): ReportFilterChip[] {
  const fields = new Set(activeFilterFields(definition));
  const name = (list: { id: string; name: string }[] | undefined, id: string) =>
    list?.find((option) => option.id === id)?.name ?? 'Seleccionado';
  const chips: ReportFilterChip[] = [];
  if (fields.has('dates') && (filters.from || filters.to)) {
    const from = filters.from ? calendarDate(filters.from) : '…';
    const to = filters.to ? calendarDate(filters.to) : '…';
    chips.push({ field: 'dates', label: `${from} – ${to}` });
  }
  if (fields.has('branch') && filters.branchId) {
    chips.push({ field: 'branch', label: `Sucursal: ${name(options?.branches, filters.branchId)}` });
  }
  if (fields.has('product') && filters.productId) {
    chips.push({ field: 'product', label: `Producto: ${name(options?.products, filters.productId)}` });
  }
  if (fields.has('status') && filters.status) {
    chips.push({ field: 'status', label: `${definition.statusFilter?.label ?? 'Estado'}: ${reportStatusLabel(filters.status)}` });
  }
  if (fields.has('partyType') && filters.partyType) {
    chips.push({ field: 'partyType', label: filters.partyType === 'PERSON' ? 'Persona natural' : 'Empresa' });
  }
  if (fields.has('user') && filters.userId) {
    chips.push({ field: 'user', label: `Usuario: ${name(options?.users, filters.userId)}` });
  }
  if (fields.has('client') && filters.clientId) {
    chips.push({ field: 'client', label: `Cliente: ${name(options?.clients, filters.clientId)}` });
  }
  if (fields.has('search') && filters.search) {
    chips.push({ field: 'search', label: `Búsqueda: «${filters.search}»` });
  }
  return chips;
}

/** Quita un filtro activo y devuelve el resto intacto. */
export function withoutFilter(
  filters: DetailedReportFilters,
  field: ReportFilterChip['field']
): DetailedReportFilters {
  const next = { ...filters, page: 1 };
  if (field === 'dates') { next.from = ''; next.to = ''; }
  if (field === 'branch') next.branchId = '';
  if (field === 'product') next.productId = '';
  if (field === 'status') next.status = '';
  if (field === 'partyType') next.partyType = '';
  if (field === 'user') next.userId = '';
  if (field === 'client') next.clientId = '';
  if (field === 'search') next.search = '';
  return next;
}

/**
 * Enlace a la ficha relacionada, solo cuando la fila trae el identificador y
 * quien consulta puede abrir esa ficha. La ficha vuelve a comprobar el acceso:
 * esto solo evita ofrecer un enlace que respondería «no encontrado».
 */
export function relatedRoute(
  row: Record<string, unknown>,
  columnKey: string,
  can: { loans: boolean; clients: boolean; accounts?: boolean }
): string[] | null {
  const id = (key: string) => {
    const value = row[key];
    return typeof value === 'string' && UUID.test(value) ? value : '';
  };
  if (columnKey === 'loanNumber' && can.loans && id('loanId')) return ['/prestamos', id('loanId')];
  if (columnKey === 'clientName' && can.clients && id('clientId')) return ['/clientes', id('clientId')];
  if (columnKey === 'accountNumber' && can.accounts && id('accountId')) return ['/cuentas', id('accountId')];
  return null;
}
