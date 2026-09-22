import type { CurrencyAmount } from '../models/common.models';
import { money } from '../format/number-format';

/**
 * Importe con moneda, tal como se ve en pantalla.
 *
 * Delega en la convención única de `shared/format/number-format`. Antes
 * formateaba aquí con `maximumFractionDigits = 0`, así que `9,025.83` salía
 * como `RD$9,026`: no era un redondeo del cálculo, pero quien comparaba la
 * pantalla con el recibo veía dos cifras distintas del mismo pago.
 *
 * El tercer parámetro se conserva porque nueve pantallas lo pasaban en duro
 * para recuperar los decimales que el valor por defecto quitaba. Ya no hace
 * falta y se ignora; se mantiene para no romper esas llamadas y poder
 * limpiarlas sin prisa.
 */
export function formatMoney(
  value: number,
  currency: string,
  _maximumFractionDigits?: number
): string {
  return money(value, currency);
}

export function formatMoneyBreakdown(
  values: CurrencyAmount[] | null | undefined,
  emptyCurrency = 'DOP'
): string {
  if (!values?.length) return formatMoney(0, emptyCurrency);
  return values
    .map((item) => formatMoney(item.amount, item.currency))
    .join(' · ');
}
