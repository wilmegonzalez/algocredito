export type MoneyInput = string | number | bigint;

const DECIMAL = /^(-?)(\d+)(?:\.(\d+))?$/;
const MAX_SAFE_MINOR = BigInt(Number.MAX_SAFE_INTEGER);

/**
 * Convierte un importe a centavos. Las cadenas provenientes de numeric(14,2)
 * se procesan sin pasar por punto flotante.
 */
export function moneyToMinor(value: MoneyInput): bigint {
  if (typeof value === 'bigint') return value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new TypeError('El importe no es finito.');
    return BigInt(Math.round(value * 100));
  }
  const match = DECIMAL.exec(value.trim());
  if (!match) throw new TypeError(`Importe inválido: ${value}`);
  const fraction = match[3] ?? '';
  if (fraction.length > 2 && /[1-9]/.test(fraction.slice(2))) {
    throw new TypeError(`El importe tiene más de dos decimales: ${value}`);
  }
  const cents = BigInt(match[2]!) * 100n
    + BigInt((fraction.slice(0, 2) + '00').slice(0, 2));
  return match[1] === '-' ? -cents : cents;
}

export function minorToMoneyText(minor: bigint): string {
  const sign = minor < 0n ? '-' : '';
  const absolute = minor < 0n ? -minor : minor;
  return `${sign}${absolute / 100n}.${String(absolute % 100n).padStart(2, '0')}`;
}

/**
 * Conversión exclusiva para el borde JSON. El dominio numeric(14,2) cabe de
 * forma segura en centavos dentro de Number.MAX_SAFE_INTEGER.
 */
export function minorToMoneyNumber(minor: bigint): number {
  const absolute = minor < 0n ? -minor : minor;
  if (absolute > MAX_SAFE_MINOR) throw new RangeError('El importe excede el rango seguro.');
  return Number(minor) / 100;
}

export function moneyToNumber(value: MoneyInput): number {
  return minorToMoneyNumber(moneyToMinor(value));
}

export function roundMoney(value: number): number {
  return minorToMoneyNumber(moneyToMinor(value));
}

export function hasAtMostTwoDecimals(value: number): boolean {
  if (!Number.isFinite(value)) return false;
  return Math.abs(value * 100 - Math.round(value * 100)) < 1e-7;
}
