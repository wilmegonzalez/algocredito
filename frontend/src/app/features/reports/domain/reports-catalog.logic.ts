import type {
  ReportCatalog,
  ReportCategory,
  ReportDefinition
} from '../models/reports.models';

/** Qué subconjunto del catálogo se está mirando. */
export type CatalogTab = 'ALL' | 'FAVORITES' | 'RECENT';

export interface CatalogGroup {
  category: ReportCategory;
  reports: ReportDefinition[];
}

/**
 * Normaliza para comparar: sin mayúsculas y sin tildes.
 *
 * Quien busca «prestamos» espera encontrar «préstamos». Sin esto, la mitad
 * de los reportes del catálogo son inalcanzables desde el teclado de alguien
 * con prisa, que es justo cuando se usa un buscador.
 */
export function normalizeForSearch(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .trim();
}

/**
 * Si un reporte responde a lo escrito.
 *
 * Busca en título, descripción y nombre de categoría, que son las tres cosas
 * que alguien recuerda de un reporte. El código interno (`AGING_BALANCE`) no
 * se busca a propósito: no es vocabulario de quien usa la aplicación.
 */
export function reportMatches(
  report: ReportDefinition,
  categoryName: string,
  search: string
): boolean {
  const term = normalizeForSearch(search);
  if (!term) return true;
  const haystack = normalizeForSearch(
    `${report.title} ${report.description} ${categoryName}`
  );
  // Cada palabra por separado: «cartera cobrador» encuentra «Cartera por
  // cobrador» aunque el orden no coincida.
  return term.split(/\s+/).every((word) => haystack.includes(word));
}

/**
 * Agrupa el catálogo por categoría, respetando el orden del servidor.
 *
 * Las categorías vacías no se pintan: una sección con encabezado y nada
 * debajo hace creer que algo falló.
 */
export function groupByCategory(
  catalog: ReportCatalog,
  reports: readonly ReportDefinition[]
): CatalogGroup[] {
  return catalog.categories
    .map((category) => ({
      category,
      reports: reports.filter((report) => report.category === category.code)
    }))
    .filter((group) => group.reports.length > 0);
}

/** Nombre legible de una categoría; si el servidor añade una nueva sin
 * nombrarla, se enseña su código antes que un hueco. */
export function categoryName(
  catalog: ReportCatalog,
  code: string
): string {
  return catalog.categories.find((item) => item.code === code)?.name ?? code;
}

/**
 * El catálogo que toca enseñar según pestaña y búsqueda.
 *
 * `favoriteCodes` y `recentCodes` llegan de fuera —viven en el navegador,
 * por empresa y usuario— y aquí solo se usan para filtrar y ordenar. En
 * `RECENT` se respeta el orden de uso, no el alfabético: lo último abierto
 * es lo que más probablemente se vuelve a abrir.
 */
export function visibleReports(
  catalog: ReportCatalog,
  tab: CatalogTab,
  search: string,
  favoriteCodes: readonly string[],
  recentCodes: readonly string[]
): ReportDefinition[] {
  const matching = catalog.reports.filter((report) => reportMatches(
    report, categoryName(catalog, report.category), search
  ));
  if (tab === 'FAVORITES') {
    const favorites = new Set(favoriteCodes);
    return matching.filter((report) => favorites.has(report.code));
  }
  if (tab === 'RECENT') {
    const byCode = new Map(matching.map((report) => [report.code, report]));
    return recentCodes
      .map((code) => byCode.get(code))
      .filter((report): report is ReportDefinition => report !== undefined);
  }
  return matching;
}

/**
 * Qué filtros tiene sentido enseñar para un reporte.
 *
 * Cada reporte declara lo que admite. Pintar los seis siempre obliga a
 * adivinar cuáles hacen algo, y los que no hacen nada el servidor los ignora
 * en silencio: la persona cree haber filtrado y no filtró.
 */
export function activeFilterFields(report: ReportDefinition): string[] {
  const fields: string[] = [];
  if (report.supportsDateRange) fields.push('dates');
  if (report.supportsBranch) fields.push('branch');
  if (report.supportsProduct) fields.push('product');
  if (report.supportsStatus) fields.push('status');
  if (report.supportsUser) fields.push('user');
  if (report.supportsClient !== false) fields.push('client');
  if (report.supportsPartyType) fields.push('partyType');
  if (report.supportsSearch !== false) fields.push('search');
  return fields;
}

/** Cuántos filtros distintos del reporte están puestos ahora mismo. */
export function appliedFilterCount(
  report: ReportDefinition,
  filters: Record<string, unknown>
): number {
  const fields = new Set(activeFilterFields(report));
  const checks: [string, unknown][] = [
    ['dates', filters['from'] || filters['to']],
    ['branch', filters['branchId']],
    ['product', filters['productId']],
    ['status', filters['status']],
    ['partyType', filters['partyType']],
    ['user', filters['userId']],
    ['client', filters['clientId']],
    ['search', filters['search']]
  ];
  return checks.filter(([field, value]) => fields.has(field) && !!value).length;
}

/**
 * Código del reporte tal como aparece en la barra de direcciones.
 *
 * `AGING_BALANCE` se convierte en `aging-balance`. La dirección se comparte y
 * se guarda en marcadores, así que conviene que se lea; el código interno con
 * mayúsculas y guiones bajos no es vocabulario de nadie.
 */
export function reportSlug(code: string): string {
  return code.toLowerCase().replace(/_/g, '-');
}

/**
 * El camino de vuelta, resuelto **contra el catálogo**.
 *
 * No se reconstruye el código a la inversa: se busca cuál de los reportes
 * publicados produce ese fragmento. Así una dirección inventada a mano
 * devuelve `null` y la pantalla enseña «no existe» en lugar de pedirle al
 * servidor un código que no reconoce.
 */
export function reportFromSlug(
  reports: readonly ReportDefinition[],
  slug: string
): ReportDefinition | null {
  const wanted = slug.toLowerCase();
  return reports.find((report) => reportSlug(report.code) === wanted) ?? null;
}
