import { roundMoney } from '../../../shared/format/number-format';
import type { DelinquencyItem } from '../models/collections.models';

/*
 * Decisiones de la pantalla de mora y cobranza, fuera del componente.
 *
 * La misma mecánica de la cartera de préstamos, Roles y Usuarios: tres vistas,
 * la elegida se recuerda, y lo que se puede comprobar sin navegador vive aquí.
 *
 * Lo que NO vive aquí es el filtrado. La lista se pagina en el servidor: se
 * busca y se filtra en PostgreSQL, sobre la cartera entera. Filtrar en el
 * navegador lo ya descargado escondería al moroso buscado en cuanto cayera en
 * la página dos.
 */

/** Formas de ver la cartera en seguimiento. */
export type CollectionListView = 'CARDS' | 'TABLE' | 'COMPACT';

export const COLLECTION_LIST_VIEWS: readonly {
  value: CollectionListView; label: string; hint: string;
}[] = [
  { value: 'CARDS', label: 'Fichas', hint: 'Ver la cartera en fichas' },
  { value: 'TABLE', label: 'Tabla', hint: 'Ver la cartera en tabla comparable' },
  { value: 'COMPACT', label: 'Lista', hint: 'Ver la cartera en lista compacta' }
];

export const COLLECTION_LIST_VIEW_STORAGE_KEY = 'algocredito.collections.view';

/**
 * Interpreta la vista guardada.
 *
 * Lo que hay en el navegador lo puede editar cualquiera: un valor que no sea
 * de la lista vuelve a la tabla en vez de dejar la pantalla sin dibujar nada.
 * La tabla es la de partida porque cobranza se mira para comparar atrasos y
 * saldos entre préstamos, y eso se compara en columnas.
 */
export function readCollectionListView(
  raw: string | null | undefined
): CollectionListView {
  return COLLECTION_LIST_VIEWS.some((view) => view.value === raw)
    ? raw as CollectionListView
    : 'TABLE';
}

/** Cuántos préstamos trae cada página. Lo acepta el backend (10 a 100). */
export const COLLECTION_PAGE_SIZES: readonly number[] = [25, 50, 100];

export function readCollectionPageSize(raw: string | null | undefined): number {
  const valor = Number(raw);
  return COLLECTION_PAGE_SIZES.includes(valor) ? valor : 25;
}

export const COLLECTION_PAGE_SIZE_STORAGE_KEY = 'algocredito.collections.pageSize';

export type RiskLevel = DelinquencyItem['riskLevel'];

/** Cómo se llama cada nivel de riesgo en pantalla. */
export const RISK_LABELS: Record<RiskLevel, string> = {
  CURRENT: 'Al día',
  LOW: 'Bajo',
  MEDIUM: 'Medio',
  HIGH: 'Alto',
  CRITICAL: 'Crítico'
};

export function riskLabel(value: string): string {
  return RISK_LABELS[value as RiskLevel] ?? value;
}

/**
 * Qué significa cada nivel, dicho con los días que lo producen.
 *
 * El nivel solo no explica nada: «Medio» no dice si eso es una semana o tres
 * meses. Los tramos son los mismos que calcula la consulta —1, 31, 61, 91—,
 * escritos aquí para poder enseñarlos al pasar el ratón.
 */
export const RISK_HINTS: Record<RiskLevel, string> = {
  CURRENT: 'Sin cuotas vencidas a la fecha operativa',
  LOW: 'Entre 1 y 30 días de atraso',
  MEDIUM: 'Entre 31 y 60 días de atraso',
  HIGH: 'Entre 61 y 90 días de atraso',
  CRITICAL: 'Más de 90 días de atraso'
};

export function riskHint(value: string): string {
  return RISK_HINTS[value as RiskLevel] ?? '';
}

/**
 * El atraso, en palabras.
 *
 * «0 días» obligaba a leer el número para descubrir que no había atraso, en
 * una columna donde lo único que se busca es quién está mal.
 */
export function overdueLabel(days: number): string {
  if (days <= 0) return 'Sin atraso';
  return days === 1 ? '1 día' : `${days} días`;
}

/**
 * Todo lo que se debe hoy: capital, interés, mora y cargos del contrato.
 *
 * Es la cifra por la que se llama a alguien, y estaba repartida en tres
 * columnas que había que sumar de cabeza.
 */
export function totalDueNow(item: DelinquencyItem): number {
  return roundMoney(item.principalOverdue
    + item.interestOverdue
    + item.contractualChargesOverdue
    + item.lateCharges);
}

/** Mora más cargos contractuales, que en pantalla van juntos. */
export function chargesTotal(item: DelinquencyItem): number {
  return roundMoney(item.lateCharges + item.contractualChargesOverdue);
}

/**
 * Si la próxima fecha ya pasó respecto de la fecha operativa del servidor.
 *
 * Nunca contra el reloj del navegador: la fecha operativa la fija la empresa
 * y es la que decide la mora. Un equipo con la hora corrida marcaría en rojo
 * cuotas que el sistema considera al día.
 */
export function isPastDue(item: DelinquencyItem): boolean {
  if (!item.nextDueDate || !item.operationalDate) return false;
  return item.nextDueDate < item.operationalDate;
}
