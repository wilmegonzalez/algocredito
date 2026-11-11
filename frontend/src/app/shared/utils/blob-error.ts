/**
 * Cuerpo de un error HTTP pedido como archivo (`responseType: 'blob'`): el servidor responde JSON, pero llega como
 * Blob y hay que leerlo para mostrar su código y mensaje.
 */
export async function blobErrorBody(error: unknown): Promise<{ code?: string; message?: string } | null> {
  const body = (error as { error?: unknown } | null)?.error;
  if (!(body instanceof Blob)) {
    return body && typeof body === 'object' ? body as { code?: string; message?: string } : null;
  }
  try {
    return JSON.parse(await body.text()) as { code?: string; message?: string };
  } catch {
    return null;
  }
}
