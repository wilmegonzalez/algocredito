import {
  activeFilterFields,
  appliedFilterCount,
  categoryName,
  groupByCategory,
  normalizeForSearch,
  reportFromSlug,
  reportMatches,
  reportSlug,
  visibleReports
} from './reports-catalog.logic';
import type {
  ReportCatalog,
  ReportDefinition
} from '../models/reports.models';

function report(overrides: Partial<ReportDefinition> = {}): ReportDefinition {
  return {
    code: 'LOANS',
    category: 'LOANS',
    title: 'Reporte de préstamos',
    description: 'Préstamos, clientes, estado, saldo y mora.',
    icon: 'landmark',
    columns: [],
    supportsDateRange: true,
    supportsBranch: true,
    supportsProduct: true,
    supportsStatus: true,
    supportsUser: true,
    exportFormats: ['pdf', 'xlsx'],
    canExport: true,
    ...overrides
  };
}

const catalog: ReportCatalog = {
  categories: [
    { code: 'LOANS', name: 'Préstamos' },
    { code: 'COLLECTIONS', name: 'Cobranza' },
    { code: 'CASH', name: 'Cajas' }
  ],
  reports: [
    report(),
    report({
      code: 'AGING_BALANCE', title: 'Balance por antigüedad',
      description: 'Cartera repartida por tramos de atraso.'
    }),
    report({
      code: 'PORTFOLIO_BY_COLLECTOR', category: 'COLLECTIONS',
      title: 'Cartera por cobrador', description: 'Cartera asignada a cada cobrador.'
    })
  ]
};

describe('catálogo de reportes', () => {
  it('busca sin tildes y sin distinguir mayúsculas', () => {
    // Quien escribe «prestamos» con prisa espera encontrar «préstamos».
    expect(normalizeForSearch('  PRÉSTAMOS  ')).toBe('prestamos');
    expect(normalizeForSearch('Antigüedad')).toBe('antiguedad');
    expect(reportMatches(catalog.reports[0], 'Préstamos', 'prestamos')).toBeTrue();
    expect(reportMatches(catalog.reports[1], 'Préstamos', 'ANTIGUEDAD')).toBeTrue();
  });

  it('encuentra por palabras sueltas en cualquier orden', () => {
    const collector = catalog.reports[2];
    expect(reportMatches(collector, 'Cobranza', 'cartera cobrador')).toBeTrue();
    expect(reportMatches(collector, 'Cobranza', 'cobrador cartera')).toBeTrue();
    expect(reportMatches(collector, 'Cobranza', 'cartera caja')).toBeFalse();
  });

  it('busca también por nombre de categoría y por descripción', () => {
    expect(reportMatches(catalog.reports[2], 'Cobranza', 'cobranza')).toBeTrue();
    expect(reportMatches(catalog.reports[0], 'Préstamos', 'mora')).toBeTrue();
    // El código interno no es vocabulario de quien usa la aplicación.
    expect(reportMatches(catalog.reports[1], 'Préstamos', 'AGING_BALANCE')).toBeFalse();
  });

  it('sin búsqueda muestra todo', () => {
    expect(reportMatches(catalog.reports[0], 'Préstamos', '   ')).toBeTrue();
  });

  it('agrupa por categoría y omite las vacías', () => {
    const groups = groupByCategory(catalog, catalog.reports);
    expect(groups.map((group) => group.category.code)).toEqual(['LOANS', 'COLLECTIONS']);
    expect(groups[0].reports.length).toBe(2);
    // «Cajas» no tiene reportes visibles: una sección vacía hace creer que algo falló.
    expect(groups.some((group) => group.category.code === 'CASH')).toBeFalse();
  });

  it('respeta el orden de categorías que fija el servidor', () => {
    const groups = groupByCategory(catalog, catalog.reports);
    expect(groups[0].category.name).toBe('Préstamos');
    expect(groups[1].category.name).toBe('Cobranza');
  });

  it('nombra la categoría y no deja huecos si el servidor añade una nueva', () => {
    expect(categoryName(catalog, 'COLLECTIONS')).toBe('Cobranza');
    expect(categoryName(catalog, 'NUEVA')).toBe('NUEVA');
  });

  it('la pestaña de favoritos deja solo los marcados', () => {
    const visible = visibleReports(catalog, 'FAVORITES', '', ['AGING_BALANCE'], []);
    expect(visible.map((item) => item.code)).toEqual(['AGING_BALANCE']);
  });

  it('los recientes conservan el orden de uso, no el alfabético', () => {
    // Lo último abierto es lo que más probablemente se vuelve a abrir.
    const visible = visibleReports(
      catalog, 'RECENT', '', [], ['PORTFOLIO_BY_COLLECTOR', 'LOANS']
    );
    expect(visible.map((item) => item.code))
      .toEqual(['PORTFOLIO_BY_COLLECTOR', 'LOANS']);
  });

  it('un reciente que ya no existe en el catálogo no rompe la lista', () => {
    // Se puede perder el permiso de un reporte que se usó ayer.
    const visible = visibleReports(catalog, 'RECENT', '', [], ['BORRADO', 'LOANS']);
    expect(visible.map((item) => item.code)).toEqual(['LOANS']);
  });

  it('la búsqueda se aplica también dentro de favoritos y recientes', () => {
    const favorites = visibleReports(
      catalog, 'FAVORITES', 'antiguedad', ['LOANS', 'AGING_BALANCE'], []
    );
    expect(favorites.map((item) => item.code)).toEqual(['AGING_BALANCE']);
  });

  it('solo ofrece los filtros que el reporte admite', () => {
    // Pintar los seis siempre obliga a adivinar cuáles hacen algo, y el
    // servidor ignora en silencio los que no: se cree haber filtrado.
    const simple = report({
      supportsDateRange: false, supportsBranch: false,
      supportsProduct: false, supportsStatus: false, supportsUser: false,
      supportsClient: false, supportsSearch: false
    });
    expect(activeFilterFields(simple)).toEqual([]);
    expect(activeFilterFields(report())).toContain('dates');
    expect(activeFilterFields(report())).toContain('status');
  });

  it('cuenta solo los filtros puestos que el reporte respeta', () => {
    const noStatus = report({ supportsStatus: false });
    expect(appliedFilterCount(noStatus, { from: '2026-01-01', status: 'ACTIVE' }))
      .toBe(1);
    expect(appliedFilterCount(report(), { from: '2026-01-01', status: 'ACTIVE' }))
      .toBe(2);
    expect(appliedFilterCount(report(), {})).toBe(0);
  });
});

describe('direcciones de los reportes', () => {
  it('convierte el código en un fragmento legible', () => {
    expect(reportSlug('AGING_BALANCE')).toBe('aging-balance');
    expect(reportSlug('LOANS')).toBe('loans');
    expect(reportSlug('PORTFOLIO_BY_COLLECTOR')).toBe('portfolio-by-collector');
  });

  it('resuelve el reporte contra el catálogo, no invirtiendo el texto', () => {
    // Una dirección inventada a mano no puede convertirse en una petición
    // con un código que el servidor no reconoce.
    expect(reportFromSlug(catalog.reports, 'aging-balance')?.code)
      .toBe('AGING_BALANCE');
    expect(reportFromSlug(catalog.reports, 'AGING-BALANCE')?.code)
      .toBe('AGING_BALANCE');
    expect(reportFromSlug(catalog.reports, 'no-existe')).toBeNull();
  });
});
