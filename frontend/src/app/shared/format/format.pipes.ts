import { formatDate } from '@angular/common';
import { LOCALE_ID, Pipe, inject, type PipeTransform } from '@angular/core';
import { CALENDAR_ZONE, DATE } from './date-format';
import {
  currencyLabel,
  money,
  moneyAmount,
  percent,
  quantity
} from './number-format';
import {
  codeLabel,
  documentKindLabel,
  documentSignatureLabel,
  frequencyLabel,
  paymentTypeLabel,
  statusLabel
} from '../utils/ui-language';
import { ClientNamePipe } from './client-name';

/**
 * Presentación de datos en plantillas.
 *
 * Son pipes y no funciones del componente por dos razones. La primera es que
 * así se escriben una vez y se usan en cualquier plantilla, sin que cada
 * pantalla invente su propio `money()`. La segunda es que los pipes puros solo
 * se recalculan cuando cambia la entrada, mientras que un método del
 * componente se ejecuta en cada ciclo de detección de cambios: en una tabla de
 * doscientas filas eso es la diferencia entre formatear doscientas veces y
 * hacerlo miles.
 */

/** `{{ amount | money:currency }}` → `RD$ 1,250,325.75` */
@Pipe({ name: 'money', standalone: true, pure: true })
export class MoneyPipe implements PipeTransform {
  transform(value: number | null | undefined, currency: string | null = 'DOP'): string {
    return money(value, currency);
  }
}

/** `{{ amount | moneyAmount }}` → `1,250,325.75`, sin moneda. */
@Pipe({ name: 'moneyAmount', standalone: true, pure: true })
export class MoneyAmountPipe implements PipeTransform {
  transform(value: number | null | undefined): string {
    return moneyAmount(value);
  }
}

/** `{{ count | quantity }}` → `1,250`. Sin decimales forzados. */
@Pipe({ name: 'quantity', standalone: true, pure: true })
export class QuantityPipe implements PipeTransform {
  transform(value: number | null | undefined, maximumFractionDigits = 0): string {
    return quantity(value, maximumFractionDigits);
  }
}

/** `{{ rate | percent2 }}` → `18.50%`. El valor ya viene en porcentaje. */
@Pipe({ name: 'percent2', standalone: true, pure: true })
export class PercentPipe implements PipeTransform {
  transform(value: number | null | undefined, fractionDigits = 2): string {
    return percent(value, fractionDigits);
  }
}

/**
 * `{{ value | label }}` → nombre humano de un código interno.
 *
 * Una sola entrada para todos los diccionarios. La plantilla no tiene por qué
 * saber si `PENDING_APPROVAL` vive en el diccionario de estados o en el de
 * frecuencias; solo que no debe enseñarse tal cual.
 *
 * En modo `auto` se usa `codeLabel`, que ya recorre todos los diccionarios y
 * termina en `humanizeTechnicalCode`. Así `PENDING_APPROVAL` sale como
 * `Pendiente de aprobación` aunque nadie lo haya escrito en un diccionario:
 * una traducción aproximada es mejor que un código en pantalla, que siempre
 * parece un error de la aplicación.
 */
@Pipe({ name: 'label', standalone: true, pure: true })
export class LabelPipe implements PipeTransform {
  transform(
    value: string | null | undefined,
    kind: 'auto' | 'status' | 'frequency' | 'paymentType'
      | 'documentKind' | 'signature' = 'auto',
    fallback = '—'
  ): string {
    const code = (value ?? '').trim();
    if (!code) return fallback;
    switch (kind) {
      case 'status': return statusLabel(code);
      case 'frequency': return frequencyLabel(code);
      case 'paymentType': return paymentTypeLabel(code);
      case 'documentKind': return documentKindLabel(code);
      case 'signature': return documentSignatureLabel(code);
      default: return codeLabel(code);
    }
  }
}

/**
 * `{{ value | appDate:'short' }}` → `26/08/2026`.
 *
 * Envuelve el pipe de Angular para que la plantilla elija un formato **por
 * nombre** en vez de escribir el patrón. Antes había quince patrones distintos
 * repartidos, incluido `short`, que en es-DO escribe `26/8/26`: año de dos
 * cifras y sin ceros, junto a tablas que ponían `26/08/2026`.
 *
 * `calendar` marca las fechas que son un día y no un instante —vencimientos,
 * fechas de corte—. Llegan como `2026-08-26` y el navegador las sitúa a
 * medianoche UTC, que en Santo Domingo es la tarde del día anterior: una cuota
 * que vence el 26 se mostraba como el 25.
 */
@Pipe({ name: 'appDate', standalone: true, pure: true })
export class AppDatePipe implements PipeTransform {
  // Se usa `formatDate` y no el `DatePipe` de Angular a propósito. Inyectar
  // `DatePipe` obliga a proveerlo allí donde se monte el componente, y una
  // prueba que no lo provea no falla con un mensaje claro: el bloque entero
  // deja de pintarse en silencio. `LOCALE_ID` siempre tiene valor.
  private readonly locale = inject(LOCALE_ID);

  transform(
    value: string | number | Date | null | undefined,
    format: keyof typeof DATE = 'short',
    calendar = false
  ): string {
    if (value === null || value === undefined || value === '') return '—';
    try {
      return formatDate(
        value, DATE[format], this.locale, calendar ? CALENDAR_ZONE : undefined
      );
    } catch {
      // Una fecha inválida no puede tumbar la pantalla que la contiene.
      return '—';
    }
  }
}

/** `{{ 'DOP' | currencyName }}` → `Peso dominicano (RD$)`. */
@Pipe({ name: 'currencyName', standalone: true, pure: true })
export class CurrencyNamePipe implements PipeTransform {
  transform(value: string | null | undefined): string {
    return currencyLabel(value);
  }
}

/** Todos los pipes de presentación, para importarlos de una vez. */
export const FORMAT_PIPES = [
  MoneyPipe, MoneyAmountPipe, QuantityPipe, PercentPipe, LabelPipe, AppDatePipe,
  CurrencyNamePipe, ClientNamePipe
] as const;
