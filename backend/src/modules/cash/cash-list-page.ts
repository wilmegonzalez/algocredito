/**
 * Paginación opcional de los censos de arqueos y diferencias.
 *
 * Sin `page` la respuesta es la lista completa de siempre (la usan el flujo
 * del cuadre y otras pantallas); con `page` es una página con su total, para
 * que el historial no crezca sin límite en el navegador.
 */
export type ListPageInput = { page?: number; pageSize?: number };
type Window = { limit?: number; offset?: number };

export async function listPage<T extends { totalCount?: number }, R>(
  input: ListPageInput,
  fetch: (window: Window) => Promise<T[]>,
  present: (row: Omit<T, 'totalCount'>) => R = (row) => row as R
) {
  const strip = (rows: T[]) => rows.map(({ totalCount: _totalCount, ...row }) => present(row));
  if (input.page === undefined) return strip(await fetch({}));
  const pageSize = input.pageSize ?? 25;
  const rows = await fetch({ limit: pageSize, offset: (input.page - 1) * pageSize });
  // Una página más allá del final no trae filas ni el total: se pide aparte
  // para que la pantalla pueda volver a una página que exista.
  const total = rows.length
    ? Number(rows[0]?.totalCount ?? 0)
    : input.page > 1 ? Number((await fetch({ limit: 1, offset: 0 }))[0]?.totalCount ?? 0) : 0;
  return { items: strip(rows), total, page: input.page, pageSize };
}
