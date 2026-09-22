/**
 * Validaciones de identificación y contacto de República Dominicana.
 *
 * El producto opera exclusivamente en RD en esta fase, así que estas reglas
 * son autoritativas: se aplican en el backend y se repiten en PostgreSQL
 * para que ningún camino las esquive.
 */

/** Deja solo los dígitos: la cédula y el RNC se escriben con guiones. */
function digitsOf(value: string): string {
  return value.replace(/\D/g, '');
}

/**
 * Cédula dominicana: 11 dígitos con dígito verificador Luhn.
 *
 * La JCE emite el número como `000-0000000-0`. El último dígito se calcula
 * duplicando las posiciones alternas de izquierda a derecha y sumando los
 * dígitos de cada producto.
 */
export function isValidDominicanCedula(value: string): boolean {
  const digits = digitsOf(value);
  if (digits.length !== 11) return false;
  // Una cédula con todos los dígitos iguales pasa el checksum pero no existe.
  if (/^(\d)\1{10}$/.test(digits)) return false;

  let sum = 0;
  for (let index = 0; index < 10; index += 1) {
    const digit = Number(digits[index]);
    const weight = index % 2 === 0 ? 1 : 2;
    const product = digit * weight;
    sum += product > 9 ? product - 9 : product;
  }
  const checkDigit = (10 - (sum % 10)) % 10;
  return checkDigit === Number(digits[10]);
}

/**
 * RNC dominicano: 9 dígitos con dígito verificador por pesos fijos de la
 * DGII. Las cédulas de 11 dígitos también se aceptan como identificación
 * fiscal de una persona física; eso lo decide `isValidDominicanTaxId`.
 */
export function isValidDominicanRnc(value: string): boolean {
  const digits = digitsOf(value);
  if (digits.length !== 9) return false;
  if (/^(\d)\1{8}$/.test(digits)) return false;

  const weights = [7, 9, 8, 6, 5, 4, 3, 2];
  let sum = 0;
  for (let index = 0; index < 8; index += 1) {
    sum += Number(digits[index]) * (weights[index] as number);
  }
  const remainder = sum % 11;
  const checkDigit = remainder === 0 ? 2 : remainder === 1 ? 1 : 11 - remainder;
  return checkDigit === Number(digits[8]);
}

export type DominicanTaxIdType = 'RNC' | 'CEDULA';

/**
 * Identificación fiscal de la empresa: RNC para persona jurídica, cédula
 * para persona física. El tipo lo declara la empresa; aquí solo se verifica
 * que el número corresponda al tipo declarado.
 */
export function isValidDominicanTaxId(
  value: string,
  type: DominicanTaxIdType
): boolean {
  return type === 'RNC'
    ? isValidDominicanRnc(value)
    : isValidDominicanCedula(value);
}

/**
 * Teléfono dominicano: 10 dígitos con código de área 809, 829 o 849, o el
 * mismo número con el prefijo internacional 1. No se aceptan números de
 * otros países mientras el producto opere solo en RD.
 */
export function isValidDominicanPhone(value: string): boolean {
  let digits = digitsOf(value);
  if (digits.length === 11 && digits.startsWith('1')) {
    digits = digits.slice(1);
  }
  if (digits.length !== 10) return false;
  if (!['809', '829', '849'].includes(digits.slice(0, 3))) return false;
  // El primer dígito del intercambio nunca es 0 ni 1 en el plan NANP.
  return !['0', '1'].includes(digits[3] as string);
}

/** Formato de presentación `000-0000000-0`; devuelve el original si no aplica. */
export function formatDominicanCedula(value: string): string {
  const digits = digitsOf(value);
  if (digits.length !== 11) return value;
  return `${digits.slice(0, 3)}-${digits.slice(3, 10)}-${digits.slice(10)}`;
}

/** Formato de presentación `000-00000-0`; devuelve el original si no aplica. */
export function formatDominicanRnc(value: string): string {
  const digits = digitsOf(value);
  if (digits.length !== 9) return value;
  return `${digits.slice(0, 3)}-${digits.slice(3, 8)}-${digits.slice(8)}`;
}

/** Formato de presentación `(809) 000-0000`; devuelve el original si no aplica. */
export function formatDominicanPhone(value: string): string {
  let digits = digitsOf(value);
  if (digits.length === 11 && digits.startsWith('1')) digits = digits.slice(1);
  if (digits.length !== 10) return value;
  return `(${digits.slice(0, 3)}) ${digits.slice(3, 6)}-${digits.slice(6)}`;
}

/**
 * Las 32 provincias de RD, más el Distrito Nacional. Sirven para validar el
 * campo `province` sin depender de un catálogo externo.
 */
export const DOMINICAN_PROVINCES = [
  'Azua',
  'Bahoruco',
  'Barahona',
  'Dajabón',
  'Distrito Nacional',
  'Duarte',
  'El Seibo',
  'Elías Piña',
  'Espaillat',
  'Hato Mayor',
  'Hermanas Mirabal',
  'Independencia',
  'La Altagracia',
  'La Romana',
  'La Vega',
  'María Trinidad Sánchez',
  'Monseñor Nouel',
  'Monte Cristi',
  'Monte Plata',
  'Pedernales',
  'Peravia',
  'Puerto Plata',
  'Samaná',
  'San Cristóbal',
  'San José de Ocoa',
  'San Juan',
  'San Pedro de Macorís',
  'Sánchez Ramírez',
  'Santiago',
  'Santiago Rodríguez',
  'Santo Domingo',
  'Valverde'
] as const;

export function isValidDominicanProvince(value: string): boolean {
  return DOMINICAN_PROVINCES.includes(value.trim() as never);
}
