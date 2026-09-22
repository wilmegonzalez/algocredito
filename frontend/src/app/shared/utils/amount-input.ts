/**
 * Cómo se escribe un importe mientras se teclea.
 *
 * Sigue la convención visual de la aplicación —coma para los miles y punto
 * para los decimales, ver `shared/format/number-format`— pero aplicada a un
 * campo que se está editando: no se fuerzan decimales, se agrupan los miles
 * a medida que aparecen y se admiten como mucho dos cifras tras el punto.
 *
 * Nada de esto toca el valor: `parseAmount` devuelve el número que se guarda,
 * `formatAmountInput` la cadena que se ve.
 */

const MAX_DECIMALS = 2;

/** Solo dígitos y, como mucho, un punto decimal; el resto se descarta. */
export function cleanAmountText(raw: string): string {
  const soloValidos = raw.replace(/[^\d.]/g, '');
  const [entero = '', ...resto] = soloValidos.split('.');
  const decimales = resto.join('').slice(0, MAX_DECIMALS);
  const tienePunto = soloValidos.includes('.');
  return tienePunto ? `${entero}.${decimales}` : entero;
}

/** El número detrás de lo escrito, o `null` si todavía no hay ninguno. */
export function parseAmount(raw: string): number | null {
  const limpio = cleanAmountText(raw);
  if (limpio === '' || limpio === '.') return null;
  const numero = Number(limpio);
  return Number.isFinite(numero) ? numero : null;
}

/**
 * Agrupa los miles de lo que se está escribiendo, respetando el punto y los
 * decimales tal como están —incluido un punto al final, que es el momento en
 * que la persona aún va a escribir los centavos—.
 */
export function formatAmountInput(raw: string): string {
  const limpio = cleanAmountText(raw);
  if (limpio === '') return '';
  const [entero, decimales] = limpio.split('.');
  const enteroSinCeros = entero.replace(/^0+(?=\d)/, '');
  const agrupado = enteroSinCeros.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  if (!limpio.includes('.')) return agrupado;
  // «.5» se queda así mientras se teclea; el cero delante lo pone el blur.
  // Añadirlo aquí movería el cursor un sitio antes de lo que se escribió.
  return `${agrupado}.${decimales ?? ''}`;
}

/** Cómo se muestra un valor que llega ya como número, al cargar la pantalla. */
export function formatAmountValue(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '';
  const fijo = Number(value).toFixed(MAX_DECIMALS).replace(/\.?0+$/, '');
  return formatAmountInput(fijo);
}

/**
 * Dónde dejar el cursor tras reformatear: después del mismo número de
 * caracteres significativos —dígitos y punto— que había antes de él. Así
 * escribir el cuarto dígito de «1234» deja el cursor tras el «4» aunque haya
 * aparecido una coma delante.
 */
export function amountCaretPosition(formatted: string, significantBefore: number): number {
  if (significantBefore <= 0) return 0;
  let vistos = 0;
  for (let i = 0; i < formatted.length; i++) {
    if (/[\d.]/.test(formatted[i]!)) {
      vistos++;
      if (vistos === significantBefore) return i + 1;
    }
  }
  return formatted.length;
}

export function significantCount(text: string): number {
  return (text.match(/[\d.]/g) ?? []).length;
}
