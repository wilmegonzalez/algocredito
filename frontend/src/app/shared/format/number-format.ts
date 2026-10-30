/**
 * Convención numérica visual de la aplicación.
 *
 * Coma para los miles y punto para los decimales: `9,025.83`. No es una
 * elección de esta pantalla ni de este archivo. Es la que ya usan el recibo
 * que imprime el backend (`receipt-document.ts`) y la aplicación móvil
 * (`app_number_formatter.dart`), y verlas distintas hace dudar de si el número
 * es el mismo. Aquí se centraliza para la web, que era la que se salía.
 *
 * Nada de esto toca el valor: solo cómo se escribe.
 */

/**
 * Símbolo con el que se conoce cada moneda en República Dominicana.
 *
 * Se resuelve a mano y no con `Intl` porque `Intl` pega el símbolo al número
 * —`RD$1,000.00`— mientras el recibo y el móvil lo separan. Un mismo importe
 * escrito de dos formas en el recibo y en pantalla parece un error de la
 * aplicación aunque no lo sea.
 */
const CURRENCY_SYMBOLS: Record<string, string> = {
  DOP: 'RD$',
  USD: 'US$',
  EUR: '€'
};

/**
 * Nombre de la moneda tal como se dice, no su código ISO.
 *
 * En un desplegable, `DOP` y `USD` obligan a saberse los códigos. El símbolo
 * va entre paréntesis porque es lo que se ve luego en los importes, y así se
 * relacionan sin tener que adivinarlo.
 */
const CURRENCY_NAMES: Record<string, string> = {
  DOP: 'Peso dominicano',
  USD: 'Dólar estadounidense',
  EUR: 'Euro'
};

export function currencyLabel(currency: string | null | undefined): string {
  const code = (currency ?? '').trim().toUpperCase();
  if (!code) return '';
  const nombre = CURRENCY_NAMES[code];
  return nombre ? `${nombre} (${currencySymbol(code)})` : code;
}

export function currencySymbol(currency: string | null | undefined): string {
  const code = (currency ?? '').trim().toUpperCase();
  if (!code) return CURRENCY_SYMBOLS['DOP']!;
  return CURRENCY_SYMBOLS[code] ?? code;
}

/**
 * Agrupa los miles y fija los decimales.
 *
 * El locale es `en-US` a propósito, no el del navegador: `es-DO` da el mismo
 * resultado, pero un navegador configurado en español de España escribiría
 * `9.025,83` y cambiaría el significado del número a ojos de quien lo lee.
 * La convención la fija el producto, no el equipo de quien mira la pantalla.
 */
// Only immutable presentation options are retained, never values, balances or
// identity. Bound the cache even when callers supply many custom precisions.
const formatters = new Map<string, Intl.NumberFormat>();
const MAX_FORMATTERS = 16;

function group(
  value: number,
  minimumFractionDigits: number,
  maximumFractionDigits: number
): string {
  const numero = Number(value);
  const seguro = Number.isFinite(numero) ? numero : 0;
  const key = `${minimumFractionDigits}:${maximumFractionDigits}`;
  let formatter = formatters.get(key);
  if (!formatter) {
    formatter = new Intl.NumberFormat('en-US', { minimumFractionDigits, maximumFractionDigits });
    if (formatters.size >= MAX_FORMATTERS) formatters.delete(formatters.keys().next().value!);
    formatters.set(key, formatter);
  }
  return formatter.format(seguro);
}

/**
 * Importe con moneda: `RD$ 1,250,325.75`.
 *
 * Siempre dos decimales, también cuando son cero. Un importe sin centavos
 * escrito `RD$ 1,000` y otro con ellos escrito `RD$ 1,000.50` no alinean en
 * una columna y obligan a mirar dos veces para comparar.
 *
 * Antes se mostraba con cero decimales, así que `9,025.83` salía en pantalla
 * como `9,026`: la diferencia con el recibo era de verdad, no de formato.
 */
export function money(
  value: number | null | undefined,
  currency: string | null | undefined = 'DOP'
): string {
  return `${currencySymbol(currency)} ${group(Number(value ?? 0), 2, 2)}`;
}

/**
 * Importe sin la moneda, para cuando la columna o la tarjeta ya la dice.
 */
export function moneyAmount(value: number | null | undefined): string {
  return group(Number(value ?? 0), 2, 2);
}

/**
 * Cantidad que no es dinero: clientes, cuotas, días, documentos.
 *
 * Sin decimales forzados. «3 cuotas» no es «3.00 cuotas», y añadir centavos a
 * algo que se cuenta de uno en uno lo hace parecer un importe.
 */
export function quantity(
  value: number | null | undefined,
  maximumFractionDigits = 0
): string {
  return group(Number(value ?? 0), 0, maximumFractionDigits);
}

/**
 * Porcentaje ya expresado en unidades de porcentaje.
 *
 * `18.5` se escribe `18.50%`. **No** se multiplica por cien: en esta aplicación las
 * tasas se guardan y viajan como porcentaje —`annual_interest_rate = 18.5`—,
 * así que multiplicar aquí convertiría un 18.5% en un 1,850%. Si algún día
 * llega un valor entre cero y uno, se convierte donde se lea, no aquí.
 */
export function percent(
  value: number | null | undefined,
  fractionDigits = 2
): string {
  return `${group(Number(value ?? 0), fractionDigits, fractionDigits)}%`;
}

/**
 * Cifra abreviada para ejes de gráficos, donde no cabe el número entero.
 *
 * No se usa `notation: 'compact'` de `Intl`: en español escribe `1,3 M`, con
 * coma decimal, y en la misma pantalla conviven importes escritos `1,250.75`.
 * Dos separadores decimales distintos a la vez es peor que no abreviar.
 *
 * Solo para etiquetas de apoyo. Ningún importe que alguien vaya a comparar,
 * cuadrar o cobrar se escribe abreviado.
 */
export function compactAmount(value: number | null | undefined): string {
  const numero = Number(value ?? 0);
  const seguro = Number.isFinite(numero) ? numero : 0;
  const absoluto = Math.abs(seguro);
  const signo = seguro < 0 ? '-' : '';
  if (absoluto >= 1_000_000) return `${signo}${group(absoluto / 1_000_000, 0, 1)} M`;
  if (absoluto >= 1_000) return `${signo}${group(absoluto / 1_000, 0, 1)} mil`;
  return `${signo}${group(absoluto, 0, 0)}`;
}

/**
 * Deja un importe en dos decimales exactos.
 *
 * No es formato: devuelve un número. El punto flotante de JavaScript no
 * representa los céntimos con exactitud, así que `3 × 0.10` da
 * `0.30000000000000004` y contar billetes daba `2002.2099999999998`. Restar
 * dos importes de dos decimales daba `0.05000000000006821`.
 *
 * Se redondea **una sola vez, al final** de cada cálculo. Redondear en cada
 * paso intermedio acumula error: es lo que produjo trece discrepancias de un
 * céntimo entre el cálculo de mora en SQL y en TypeScript.
 *
 * Esto no convierte al navegador en la autoridad de nada. Los importes que se
 * cobran, se guardan o se contabilizan los calcula y los confirma el backend,
 * que trabaja en céntimos enteros. Aquí solo se evita enseñar una cifra con
 * quince decimales en pantalla y enviarla así en un conteo.
 */
export function roundMoney(value: number | null | undefined): number {
  const numero = Number(value ?? 0);
  if (!Number.isFinite(numero)) return 0;
  // Se redondea exactamente igual que el backend, que hace
  // `BigInt(Math.round(value * 100))` en `moneyToMinor`. No es indiferente:
  // `toFixed(2)` y `Math.round(v * 100)` discrepan en valores como `2.675`
  // —2.67 frente a 2.68— y basta esa diferencia para que un conteo de caja
  // declarado desde el navegador no cuadre con el que recalcula el servidor.
  return Math.round(numero * 100) / 100;
}
