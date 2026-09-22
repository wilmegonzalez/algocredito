/*
 * El puerto y el cifrado tienen que encajar.
 *
 * El 465 habla TLS desde el primer byte; el 587 y el 25 empiezan en claro y se
 * aseguran con STARTTLS. Cruzarlos falla de una forma especialmente
 * desconcertante: el servidor manda su saludo en texto, el cliente lo lee como
 * un registro TLS roto y todo termina en dos décimas de segundo con un «no se
 * pudo conectar» que señala al host y al puerto, que estaban bien.
 *
 * El servidor rechaza la combinación al probar el correo; esto lo dice antes,
 * mientras se escribe, para no llegar siquiera a esa prueba.
 */

const TLS_DIRECTO = 465;
const STARTTLS = [587, 25, 2525];

export function smtpPortWarning(
  port: number | null | undefined,
  secure: boolean
): string {
  if (!port) return '';
  if (port === TLS_DIRECTO && !secure) {
    return 'El puerto 465 va cifrado desde el inicio: marca la casilla o usa '
      + 'el puerto 587.';
  }
  if (STARTTLS.includes(port) && secure) {
    return `El puerto ${port} empieza sin cifrar y se asegura con STARTTLS: `
      + 'desmarca la casilla o usa el puerto 465.';
  }
  return '';
}
