/*
 * Cómo se lista el directorio de clientes: vistas, filtros y tamaño de página.
 *
 * La misma mecánica de Préstamos, Roles, Usuarios y Cobranza. Lo que no se hace
 * aquí es filtrar: el directorio se pagina en el servidor, así que la búsqueda
 * y el estado de aprobación viajan en la petición. Filtrar en el navegador lo
 * ya descargado escondería al cliente que cayó en la página dos.
 */

/** Formas de ver el directorio. */
export type ClientListView = 'CARDS' | 'TABLE' | 'COMPACT';

export const CLIENT_LIST_VIEWS: readonly {
  value: ClientListView; label: string; hint: string;
}[] = [
  { value: 'CARDS', label: 'Fichas', hint: 'Ver los clientes en fichas' },
  { value: 'TABLE', label: 'Tabla', hint: 'Ver los clientes en tabla comparable' },
  { value: 'COMPACT', label: 'Lista', hint: 'Ver los clientes en lista compacta' }
];

export const CLIENT_LIST_VIEW_STORAGE_KEY = 'algocredito.clients.view';

/**
 * Interpreta la vista guardada.
 *
 * Lo que hay en el navegador lo puede editar cualquiera: un valor que no sea
 * de la lista vuelve a la tabla en vez de dejar la pantalla sin dibujar nada.
 * La tabla es la de partida porque el directorio se mira para comparar crédito
 * activo, préstamos y estado entre clientes, y eso se compara en columnas.
 */
export function readClientListView(
  raw: string | null | undefined
): ClientListView {
  return CLIENT_LIST_VIEWS.some((view) => view.value === raw)
    ? raw as ClientListView
    : 'TABLE';
}

/**
 * Estado de aprobación por el que se filtra.
 *
 * Son los mismos valores que entiende el backend; el vacío significa «todos».
 * «Por revisar» junta pendientes y devueltos porque es una sola cola de
 * trabajo: las dos esperan que alguien haga algo.
 */
export type ClientApprovalFilter =
  '' | 'PENDING_APPROVAL' | 'RETURNED_FOR_CORRECTION' | 'APPROVED' | 'REJECTED';

export const CLIENT_APPROVAL_FILTERS: readonly {
  value: ClientApprovalFilter; label: string;
}[] = [
  { label: 'Todos', value: '' },
  { label: 'Por aprobar', value: 'PENDING_APPROVAL' },
  { label: 'Devueltos', value: 'RETURNED_FOR_CORRECTION' },
  { label: 'Aprobados', value: 'APPROVED' },
  { label: 'Rechazados', value: 'REJECTED' }
];

export function readClientApprovalFilter(
  raw: string | null | undefined
): ClientApprovalFilter {
  return CLIENT_APPROVAL_FILTERS.some((item) => item.value === raw)
    ? raw as ClientApprovalFilter
    : '';
}

/** Cuántos clientes trae cada página. Lo acepta el backend (10 a 100). */
export const CLIENT_PAGE_SIZES: readonly number[] = [25, 50, 100];

export const CLIENT_PAGE_SIZE_STORAGE_KEY = 'algocredito.clients.pageSize';

export function readClientPageSize(raw: string | null | undefined): number {
  const valor = Number(raw);
  return CLIENT_PAGE_SIZES.includes(valor) ? valor : 25;
}
