import { z } from 'zod';

/**
 * Paginación de servidor, escrita una sola vez.
 *
 * Los tres listados grandes —clientes, préstamos y pagos— traían la lista
 * entera o un tope fijo sin desplazamiento. Un tope sin desplazamiento no es
 * una optimización a medias: es una pérdida de datos en pantalla. Con 20 000
 * clientes y `LIMIT 200`, los 19 800 más antiguos no existían para quien
 * miraba la lista, y el listado de préstamos ni siquiera tenía tope: pedía
 * las 30 000 filas de la empresa y las 120 000 de sus pagos en cada carga.
 *
 * `limit` tiene techo a propósito. Sin él, `?limit=1000000` devuelve el
 * mismo problema por la puerta de atrás. Un valor fuera de rango cae al
 * tamaño por defecto en lugar de romper la petición: es la misma convención
 * que ya usan el resto de listados del proyecto, y una página con un número
 * raro en la barra de direcciones no debería dejar la pantalla en un error.
 */
export const paginationQuerySchema = z.object({
  page: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1).max(100_000).catch(1),
  limit: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(5).max(100).catch(25)
});

export type PaginationQuery = z.infer<typeof paginationQuerySchema>;

export interface Pagination {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
}

export interface Page<T> {
  items: T[];
  pagination: Pagination;
}

/** Filas que hay que saltar para llegar a la página pedida. */
export function offsetOf(query: PaginationQuery): number {
  return (query.page - 1) * query.limit;
}

/**
 * Arma la respuesta con su descripción de página.
 *
 * `totalPages` nunca baja de 1: una lista vacía sigue siendo «página 1 de 1»,
 * y devolver 0 obliga a cada pantalla a tratar ese caso aparte.
 */
export function pageOf<T>(
  items: T[],
  total: number,
  query: PaginationQuery
): Page<T> {
  return {
    items,
    pagination: {
      page: query.page,
      limit: query.limit,
      total,
      totalPages: Math.max(1, Math.ceil(total / query.limit))
    }
  };
}
