/*
 * Guiones puestos por la aplicación, no por quien escribe.
 *
 * Un teléfono dominicano se lee `809-555-0101` y un RNC `130-12345-6`. Cuando
 * el campo acepta cualquier cosa, cada quien lo escribe a su manera —con
 * paréntesis, con espacios, sin nada— y lo que queda guardado es un revoltijo
 * que después no se puede comparar ni buscar. Peor: el campo aceptaba letras,
 * así que «asdfasd» entraba como teléfono y solo se quejaba al guardar.
 *
 * Aquí se limita a dígitos y se colocan los guiones mientras se teclea. Lo que
 * se ve es lo que se guarda: no hay un valor oculto distinto del de pantalla.
 */

export type MaskKind = 'PHONE' | 'RNC' | 'CEDULA';

/** Cuántos dígitos admite cada formato. De más, se ignoran. */
const MASK_LENGTHS: Record<MaskKind, number> = {
  PHONE: 10,
  RNC: 9,
  CEDULA: 11
};

/** Dónde va cada guion, contando dígitos desde la izquierda. */
const MASK_GROUPS: Record<MaskKind, number[]> = {
  PHONE: [3, 3, 4],
  RNC: [3, 5, 1],
  CEDULA: [3, 7, 1]
};

export function maskPlaceholder(kind: MaskKind): string {
  return MASK_GROUPS[kind]
    .map((size) => '0'.repeat(size))
    .join('-');
}

export function digitsOf(value: string): string {
  return (value ?? '').replace(/\D/g, '');
}

/**
 * Aplica el formato a lo que haya escrito.
 *
 * No exige que esté completo: mientras se teclea, `8095` vale `809-5`. Exigir
 * el número entero para poner el primer guion obligaría a escribirlo a ciegas.
 */
export function applyMask(value: string, kind: MaskKind): string {
  const digitos = digitsOf(value).slice(0, MASK_LENGTHS[kind]);
  if (!digitos) return '';
  const partes: string[] = [];
  let indice = 0;
  for (const tamano of MASK_GROUPS[kind]) {
    if (indice >= digitos.length) break;
    partes.push(digitos.slice(indice, indice + tamano));
    indice += tamano;
  }
  return partes.join('-');
}

/** Si el valor tiene todos los dígitos que el formato pide. */
export function isMaskComplete(value: string, kind: MaskKind): boolean {
  return digitsOf(value).length === MASK_LENGTHS[kind];
}

/** Presentación de documentos existentes: nunca recorta un pasaporte ni un dato inesperado. */
export function formatIdentityDocument(value: string | null | undefined, kind: string): string {
  const raw = value?.trim() ?? '';
  if ((kind === 'CEDULA' || kind === 'RNC') && /^[\d\s-]+$/.test(raw)
    && isMaskComplete(raw, kind)) return applyMask(raw, kind);
  return raw;
}

/**
 * Dónde dejar el cursor después de reformatear.
 *
 * Sin esto, escribir en medio de un número ya formateado manda el cursor al
 * final en cada tecla y el número sale del revés. Se cuenta por dígitos —no
 * por caracteres— porque los guiones se mueven solos.
 */
export function maskCaretPosition(
  masked: string,
  digitsBeforeCaret: number
): number {
  if (digitsBeforeCaret <= 0) return 0;
  let vistos = 0;
  for (let posicion = 0; posicion < masked.length; posicion += 1) {
    if (/\d/.test(masked[posicion] as string)) {
      vistos += 1;
      if (vistos === digitsBeforeCaret) return posicion + 1;
    }
  }
  return masked.length;
}
