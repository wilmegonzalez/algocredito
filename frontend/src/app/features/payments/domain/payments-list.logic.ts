/*
 * Cómo se lista el historial de pagos.
 *
 * Las mismas tres vistas del resto de la aplicación, y el estado como filtro
 * propio. Lo que no se hace aquí es filtrar: el historial se pagina en el
 * servidor, así que el estado viaja en la petición; recortar lo ya descargado
 * escondería los pagos que están en otra página.
 */

export type PaymentListView = 'CARDS' | 'TABLE' | 'COMPACT';

export const PAYMENT_LIST_VIEWS: readonly {
  value: PaymentListView; label: string; hint: string;
}[] = [
  { value: 'CARDS', label: 'Fichas', hint: 'Ver los pagos en fichas' },
  { value: 'TABLE', label: 'Tabla', hint: 'Ver los pagos en tabla comparable' },
  { value: 'COMPACT', label: 'Lista', hint: 'Ver los pagos en lista compacta' }
];

export const PAYMENT_LIST_VIEW_STORAGE_KEY = 'algocredito.payments.view';

/**
 * Interpreta la vista guardada.
 *
 * La tabla es la de partida: un historial se mira para comparar fechas,
 * importes y estados entre recibos, y eso se compara en columnas.
 */
export function readPaymentListView(
  raw: string | null | undefined
): PaymentListView {
  return PAYMENT_LIST_VIEWS.some((view) => view.value === raw)
    ? raw as PaymentListView
    : 'TABLE';
}

/** Por estado. El vacío es «todos»; son los valores que entiende el servidor. */
export type PaymentStatusFilter = '' | 'CONFIRMED' | 'VOIDED';

export const PAYMENT_STATUS_FILTERS: readonly {
  value: PaymentStatusFilter; label: string;
}[] = [
  { label: 'Todos', value: '' },
  { label: 'Confirmados', value: 'CONFIRMED' },
  { label: 'Anulados', value: 'VOIDED' }
];

export function readPaymentStatusFilter(
  raw: string | null | undefined
): PaymentStatusFilter {
  return PAYMENT_STATUS_FILTERS.some((item) => item.value === raw)
    ? raw as PaymentStatusFilter
    : '';
}

/** Cuántos pagos trae cada página. Lo acepta el backend (10 a 100). */
export const PAYMENT_PAGE_SIZES: readonly number[] = [25, 50, 100];

export const PAYMENT_PAGE_SIZE_STORAGE_KEY = 'algocredito.payments.pageSize';

export function readPaymentPageSize(raw: string | null | undefined): number {
  const valor = Number(raw);
  return PAYMENT_PAGE_SIZES.includes(valor) ? valor : 25;
}
