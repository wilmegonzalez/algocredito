export interface CardEntryRules {
  numberLengths: readonly number[];
  cvcLengths: readonly number[];
  groups: readonly number[];
}

const standardGroups = [4, 4, 4, 4, 3];
const generic: CardEntryRules = {
  numberLengths: [12, 13, 14, 15, 16, 17, 18, 19], cvcLengths: [3, 4], groups: standardGroups
};

export const cardDigits = (value: string): string => value.replace(/[^0-9]/g, '');

export function cardEntryRules(number: string): CardEntryRules {
  const digits = cardDigits(number);
  if (/^3[47]/.test(digits)) {
    return { numberLengths: [15], cvcLengths: [4], groups: [4, 6, 5] };
  }
  const prefix = Number(digits.slice(0, 4));
  if (/^5[1-5]/.test(digits) || (digits.length >= 4 && prefix >= 2221 && prefix <= 2720)) {
    return { numberLengths: [16], cvcLengths: [3], groups: standardGroups };
  }
  if (digits.startsWith('4')) {
    // Conserva también la longitud histórica de 13, admitida por el formulario previo.
    return { numberLengths: [13, 16, 18, 19], cvcLengths: [3], groups: standardGroups };
  }
  // Para prefijos sin una regla inequívoca, se conserva el rango de AlgoCrédito.
  // AlgoBack sigue identificando y validando la tarjeta.
  return generic;
}

export function formatCardNumber(value: string): string {
  const digits = cardDigits(value);
  const { groups, numberLengths } = cardEntryRules(digits);
  const limited = digits.slice(0, Math.max(...numberLengths));
  let start = 0;
  return groups.map(length => {
    const part = limited.slice(start, start + length);
    start += length;
    return part;
  }).filter(Boolean).join(' ');
}

export function formatCardExpiration(value: string): string {
  // Los autocompletadores también pueden entregar MM/YYYY.
  const fullYear = /^\s*(\d{2})\s*\/\s*20(\d{2})\s*$/.exec(value);
  const short = fullYear ? fullYear[1] + fullYear[2] : cardDigits(value).slice(0, 4);
  return short.length > 2 ? short.slice(0, 2) + '/' + short.slice(2) : short;
}

export function cardExpirationError(value: string, now = new Date()): string {
  if (!/^\d{2}\/\d{2}$/.test(value)) return 'Escribe la fecha en formato MM/AA.';
  const [month, year] = value.split('/').map(Number);
  if (month < 1 || month > 12) return 'El mes debe estar entre 01 y 12.';
  if (2000 + year < now.getFullYear()
    || (2000 + year === now.getFullYear() && month < now.getMonth() + 1)) {
    return 'La tarjeta está vencida.';
  }
  return '';
}

/** Restores the caret by digit position and lets deletion cross visual separators. */
export function editCardInput(
  previous: string, value: string, position: number, inputType: string,
  format: (value: string) => string
): { value: string; position: number } {
  let count = cardDigits(value.slice(0, position)).length;
  const deletedSeparator = previous.length === value.length + 1
    && /[ /]/.test(previous.charAt(position))
    && previous.slice(0, position) + previous.slice(position + 1) === value;
  if (deletedSeparator && (inputType === 'deleteContentBackward' || inputType === 'deleteContentForward')) {
    const digits = cardDigits(value);
    const index = inputType === 'deleteContentBackward' ? count - 1 : count;
    if (index >= 0) {
      value = digits.slice(0, index) + digits.slice(index + 1);
      count = index;
    }
  }
  const formatted = format(value);
  let caret = 0;
  while (caret < formatted.length && count > 0) {
    if (/\d/.test(formatted.charAt(caret))) count--;
    caret++;
  }
  return { value: formatted, position: caret };
}
