import { Component, Input } from '@angular/core';
import { statusLabel } from '../utils/ui-language';

/**
 * Estado de una entidad, con un solo aspecto en toda la aplicación.
 *
 * Dos usos, ambos con el mismo sistema visual:
 *
 *   * **Estado real** — se pasa el código (`ACTIVE`, `PENDING_APPROVAL`,
 *     `PAID`…) y la etiqueta la resuelve `statusLabel`. Nunca se escribe el
 *     texto a mano: si el mismo estado se tradujera en dos sitios, acabarían
 *     diciendo cosas distintas.
 *   * **Indicador derivado** — algo que no es un estado guardado, como
 *     «5 clientes» o «cajero activo». Ahí se pasa `label` y `tone`, para
 *     que comparta colores sin fingir un código que no existe.
 */
export type StatusTone =
  | 'NEUTRAL'
  | 'POSITIVE'
  | 'WARNING'
  | 'NEGATIVE'
  | 'INFO';

@Component({
  selector: 'app-status-badge',
  standalone: true,
  template: `
    <span class="status {{ cssClass }}" [attr.aria-label]="ariaLabel">
      {{ text }}
    </span>
  `
})
export class StatusBadgeComponent {
  /** Código del estado. Vacío cuando es un indicador derivado. */
  @Input() value = '';
  /**
   * Texto propio. Con un indicador derivado es el texto entero; con un
   * estado real solo se usa cuando ese módulo tiene una traducción más
   * precisa que la general («Vigente» en vez de «Activo» para una política).
   * Por defecto se deja vacío para que la traducción venga de un único sitio.
   */
  @Input() label = '';
  /** Color del indicador derivado. Con un estado real se ignora. */
  @Input() tone: StatusTone | null = null;

  get cssClass(): string {
    if (this.value) {
      // `CANCELLED` y `CANCELED` conviven en el histórico; se pintan igual.
      return this.value === 'CANCELLED' ? 'CANCELED' : this.value;
    }
    return TONE_CLASS[this.tone ?? 'NEUTRAL'];
  }

  get text(): string {
    if (this.label) return this.label;
    return this.value ? statusLabel(this.value) : '';
  }

  get ariaLabel(): string {
    return this.value ? `Estado: ${this.text}` : this.text;
  }
}

/**
 * Los tonos son clases propias de la hoja global (`.status.tone-*`), que
 * comparten colores con las familias de estados del dominio. Así un
 * indicador derivado se ve igual que el estado guardado del mismo sentido.
 */
const TONE_CLASS: Record<StatusTone, string> = {
  NEUTRAL: 'tone-neutral',
  POSITIVE: 'tone-positive',
  WARNING: 'tone-warning',
  NEGATIVE: 'tone-negative',
  INFO: 'tone-info'
};
