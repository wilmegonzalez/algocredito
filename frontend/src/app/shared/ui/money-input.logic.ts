/*
 * Cómo se escribe un importe mientras se teclea.
 *
 * Un campo numérico del navegador enseña `9455.96`: hay que contar las cifras
 * para saber si son nueve mil o noventa y cuatro mil, y en un cobro esa duda
 * se paga con dinero. La aplicación ya escribe los importes con coma de miles
 * en todas partes —recibo impreso y móvil incluidos—; el único sitio donde no
 * se hacía era justo donde se escribe la cantidad.
 *
 * Nada de esto cambia el valor: separa lo que se ve de lo que se envía. Lo que
 * viaja al servidor sigue siendo un número, sin comas.
 */

/** Solo dígitos, un punto decimal y como mucho dos decimales. */
export function sanitizeMoneyText(text: string): string {
  const limpio = text.replace(/[^\d.]/g, '');
  const partes = limpio.split('.');
  const entero = partes.shift() ?? '';
  if (!partes.length) return entero;
  // Varios puntos pegados se resuelven con el primero; los demás se ignoran
  // en vez de rechazar la tecla y dejar a la persona sin saber por qué.
  const decimales = partes.join('').slice(0, 2);
  return `${entero}.${decimales}`;
}

/**
 * El texto que se enseña: miles con coma, decimales tal como se escriben.
 *
 * No se fuerzan los dos decimales mientras se teclea. Escribir `9000` y ver
 * `9,000.00` al momento impide seguir escribiendo los centavos.
 */
export function formatMoneyInput(text: string): string {
  const limpio = sanitizeMoneyText(text);
  if (!limpio) return '';
  const [entero, decimales] = limpio.split('.');
  const agrupado = entero
    ? Number(entero).toLocaleString('en-US', { maximumFractionDigits: 0 })
    : '';
  if (decimales === undefined) return agrupado;
  return `${agrupado || '0'}.${decimales}`;
}

/** El número que se envía, o `null` si todavía no hay ninguno. */
export function parseMoneyInput(text: string): number | null {
  const limpio = sanitizeMoneyText(text);
  if (!limpio || limpio === '.') return null;
  const valor = Number(limpio);
  return Number.isFinite(valor) ? valor : null;
}

/**
 * Cómo se enseña un valor ya cerrado: el que llega del servidor, el de un
 * borrador y el que queda al salir del campo. Siempre con los dos decimales.
 *
 * Mientras se teclea no se fuerzan —`formatMoneyInput` los respeta— porque ver
 * `9,000.00` nada más escribir `9000` impide seguir con los centavos. Al
 * salir sí: una columna donde unos importes los llevan y otros no obliga a
 * mirar dos veces para compararlos.
 */
export function displayMoneyValue(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) {
    return '';
  }
  return Number(value).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  });
}

/**
 * Dónde queda el cursor después de reescribir el texto con comas.
 *
 * Se cuenta por dígitos, no por posiciones: al insertar una coma delante, la
 * posición se corre una casilla y el cursor saltaría al sitio equivocado. Sin
 * esto, teclear «9000» deja el cursor detrás de la coma y la siguiente cifra
 * acaba en medio del número.
 */
export function caretAfterFormat(
  formatted: string, digitsBeforeCaret: number
): number {
  if (digitsBeforeCaret <= 0) return 0;
  let vistos = 0;
  for (let indice = 0; indice < formatted.length; indice += 1) {
    if (formatted[indice] !== ',') vistos += 1;
    if (vistos === digitsBeforeCaret) return indice + 1;
  }
  return formatted.length;
}

/** Cuántos dígitos hay antes del cursor, ignorando las comas. */
export function digitsBefore(text: string, caret: number): number {
  return text.slice(0, caret).replace(/,/g, '').length;
}
