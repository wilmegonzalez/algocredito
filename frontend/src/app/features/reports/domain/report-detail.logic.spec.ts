import { emptyDetailedReportFilters, type ReportDefinition } from '../models/reports.models';
import {
  calendarDate,
  dateRangeError,
  dropUnavailableFilters,
  formatReportValue,
  isNumericType,
  relatedRoute,
  reportFilterChips,
  restoreReportFilters,
  withoutFilter
} from './report-detail.logic';

const LOAN_ID = '11111111-1111-4111-8111-111111111111';
const CLIENT_ID = '22222222-2222-4222-8222-222222222222';
const BRANCH_ID = '33333333-3333-4333-8333-333333333333';

const definition = {
  code: 'LOANS', category: 'LOANS', title: 'Préstamos', description: '', icon: 'landmark',
  columns: [], supportsDateRange: true, supportsBranch: true, supportsProduct: true,
  supportsStatus: true, supportsUser: true, exportFormats: ['pdf', 'xlsx'], canExport: true
} as ReportDefinition;

describe('Visor de reportes → lógica de presentación', () => {
  it('reconoce integer como cifra y lo escribe con separador de miles, sin decimales', () => {
    expect(isNumericType('integer')).toBeTrue();
    expect(isNumericType('date')).toBeFalse();
    expect(formatReportValue(12345, 'integer', 'DOP')).toBe('12,345');
    expect(formatReportValue('3', 'integer', 'DOP')).toBe('3');
  });

  it('escribe fechas de calendario como dd/MM/yyyy sin moverlas de día', () => {
    expect(calendarDate('2026-08-01')).toBe('01/08/2026');
    expect(formatReportValue('2026-12-31', 'date', 'DOP')).toBe('31/12/2026');
    expect(formatReportValue('no-es-fecha', 'date', 'DOP')).toBe('no-es-fecha');
  });

  it('respeta la moneda de la fila y el vacío', () => {
    expect(formatReportValue('1500.5', 'money', 'USD')).toContain('1,500.50');
    expect(formatReportValue('', 'money', 'DOP')).toBe('—');
    expect(formatReportValue(null, 'integer', 'DOP')).toBe('—');
  });

  it('detecta un rango de fechas invertido', () => {
    expect(dateRangeError('2026-02-01', '2026-01-01')).not.toBe('');
    expect(dateRangeError('2026-01-01', '2026-01-01')).toBe('');
    expect(dateRangeError('', '2026-01-01')).toBe('');
  });

  it('restaura solo valores válidos y descarta el resto', () => {
    const restored = restoreReportFilters({
      from: '2026-01-01', to: 'mañana', branchId: BRANCH_ID, productId: "1' OR 1=1",
      status: 'ACTIVE', search: 'x'.repeat(200), page: 4, pageSize: 33,
      injected: 'x'
    } as never);
    expect(restored.from).toBe('2026-01-01');
    expect(restored.to).toBe('');
    expect(restored.branchId).toBe(BRANCH_ID);
    expect(restored.productId).toBe('');
    expect(restored.status).toBe('ACTIVE');
    expect(restored.search.length).toBe(120);
    expect(restored.page).toBe(4);
    expect(restored.pageSize).toBe(25);
    expect('injected' in restored).toBeFalse();
    expect(restoreReportFilters({ status: '<script>' } as never).status).toBe('');
    expect(restoreReportFilters({ from: '2026-03-01', to: '2026-01-01' }).from).toBe('');
    expect(restoreReportFilters(null)).toEqual(emptyDetailedReportFilters());
  });

  it('quita sucursales y opciones que el servidor ya no ofrece', () => {
    const filters = { ...emptyDetailedReportFilters(), branchId: BRANCH_ID, userId: LOAN_ID };
    const options = { branches: [], products: [], users: [{ id: LOAN_ID, name: 'Ana' }], clients: [] };
    const result = dropUnavailableFilters(filters, options);
    expect(result.changed).toBeTrue();
    expect(result.filters.branchId).toBe('');
    expect(result.filters.userId).toBe(LOAN_ID);
    expect(dropUnavailableFilters(result.filters, options).changed).toBeFalse();
  });

  it('describe los filtros aplicados y permite quitarlos uno a uno', () => {
    const filters = {
      ...emptyDetailedReportFilters(), from: '2026-01-01', to: '2026-01-31',
      branchId: BRANCH_ID, search: 'Ana', page: 3
    };
    const chips = reportFilterChips(definition, filters, {
      branches: [{ id: BRANCH_ID, name: 'Centro' }], products: [], users: [], clients: []
    });
    expect(chips.map((chip) => chip.label)).toEqual([
      '01/01/2026 – 31/01/2026', 'Sucursal: Centro', 'Búsqueda: «Ana»'
    ]);
    const next = withoutFilter(filters, 'branch');
    expect(next.branchId).toBe('');
    expect(next.from).toBe('2026-01-01');
    expect(next.page).toBe(1);
    expect(reportFilterChips({ ...definition, supportsBranch: false }, filters, null)
      .some((chip) => chip.field === 'branch')).toBeFalse();
  });

  it('enlaza préstamo y cliente solo con identificador válido y permiso', () => {
    const row = { loanId: LOAN_ID, clientId: CLIENT_ID, loanNumber: 'PRE-1', clientName: 'Ana' };
    expect(relatedRoute(row, 'loanNumber', { loans: true, clients: true })).toEqual(['/prestamos', LOAN_ID]);
    expect(relatedRoute(row, 'clientName', { loans: true, clients: true })).toEqual(['/clientes', CLIENT_ID]);
    expect(relatedRoute(row, 'clientName', { loans: true, clients: false })).toBeNull();
    expect(relatedRoute(row, 'loanNumber', { loans: false, clients: true })).toBeNull();
    expect(relatedRoute({ ...row, loanId: '../admin' }, 'loanNumber', { loans: true, clients: true })).toBeNull();
    expect(relatedRoute(row, 'balance', { loans: true, clients: true })).toBeNull();
  });
});
