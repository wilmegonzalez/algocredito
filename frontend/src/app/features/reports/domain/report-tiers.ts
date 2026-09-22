import type { ReportDefinition } from '../models/reports.models';

/*
 * Reportes básicos y avanzados.
 *
 * La división es de negocio, no técnica, y más adelante decidirá qué entra en
 * cada plan de suscripción. Por eso vive en un solo sitio y se escribe por
 * enumeración: un reporte nuevo no se clasifica solo, y que aparezca sin
 * clasificar es un olvido que hay que ver, no un silencio que se resuelva
 * poniéndolo en el plan más caro —o en el más barato— por descuido.
 *
 * El criterio:
 *
 *   Básico    Lista lo que la empresa ya registró: préstamos, cuotas,
 *             clientes, cobros, desembolsos, cartera al día. Es lo que hace
 *             falta para operar y para responderle a un cliente, y ninguna
 *             empresa debería quedarse sin ello.
 *
 *   Avanzado  Agrega, proyecta o cruza —antigüedad, proyección de cobros,
 *             cartera por cobrador, balance— o pertenece a un módulo
 *             especializado: caja y nómina. Sirve para dirigir, no para
 *             despachar el día.
 */

export type ReportTier = 'BASIC' | 'ADVANCED';

/**
 * Los básicos, uno por uno.
 *
 * Todo lo que no esté aquí es avanzado. Se enumera el conjunto pequeño y
 * estable a propósito: los avanzados crecen con cada módulo nuevo, y una
 * lista que hay que ampliar cada vez acaba desactualizada.
 */
export const BASIC_REPORT_CODES: ReadonlySet<string> = new Set([
  // Préstamos: el estado de lo prestado.
  'LOANS',
  'INSTALLMENTS',
  'PORTFOLIO',
  'OVERDUE_LOANS',
  'ENDING_SOON',
  'COMPLETED_LOANS',
  'PRINCIPAL_PREPAYMENTS',
  // Clientes: el directorio y su situación.
  'CLIENTS',
  'ACTIVE_CLIENTS',
  'DELINQUENT_CLIENTS',
  // Dinero del día: lo cobrado y lo entregado.
  'COLLECTIONS_PERIOD',
  'PAYMENTS_RECEIVED',
  'DISBURSEMENTS',
  'DAILY_CASH_FLOW'
]);

export function reportTier(code: string): ReportTier {
  return BASIC_REPORT_CODES.has(code) ? 'BASIC' : 'ADVANCED';
}

export const REPORT_TIER_LABELS: Record<ReportTier, string> = {
  BASIC: 'Básico',
  ADVANCED: 'Avanzado'
};

/** Qué explica cada nivel cuando alguien pregunta por la insignia. */
export const REPORT_TIER_HINTS: Record<ReportTier, string> = {
  BASIC: 'Lista lo que la empresa ya registró: operar y responder el día a día.',
  ADVANCED: 'Agrega, proyecta o cruza datos, o pertenece a caja y nómina.'
};

export function reportTierLabel(code: string): string {
  return REPORT_TIER_LABELS[reportTier(code)];
}

export function reportTierHint(code: string): string {
  return REPORT_TIER_HINTS[reportTier(code)];
}

/** Por qué nivel se puede filtrar el catálogo. El vacío es «todos». */
export type ReportTierFilter = '' | ReportTier;

export const REPORT_TIER_FILTERS: readonly {
  value: ReportTierFilter; label: string;
}[] = [
  { label: 'Todos', value: '' },
  { label: 'Básicos', value: 'BASIC' },
  { label: 'Avanzados', value: 'ADVANCED' }
];

export function readReportTierFilter(
  raw: string | null | undefined
): ReportTierFilter {
  return REPORT_TIER_FILTERS.some((item) => item.value === raw)
    ? raw as ReportTierFilter
    : '';
}

export function filterByTier<T extends Pick<ReportDefinition, 'code'>>(
  reports: readonly T[],
  tier: ReportTierFilter
): T[] {
  if (!tier) return [...reports];
  return reports.filter((report) => reportTier(report.code) === tier);
}

/** Cuántos hay de cada nivel, para decirlo sin contar a mano. */
export function tierCounts(
  reports: readonly Pick<ReportDefinition, 'code'>[]
): { basic: number; advanced: number } {
  let basic = 0;
  for (const report of reports) if (reportTier(report.code) === 'BASIC') basic += 1;
  return { basic, advanced: reports.length - basic };
}
