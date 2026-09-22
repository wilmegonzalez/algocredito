import { Injectable, signal } from '@angular/core';

/**
 * Un motivo pedido dentro de la propia confirmación.
 *
 * Cuando una operación exige justificarse —políticas de la empresa, una
 * anulación, una condonación—, el motivo pertenece al momento de confirmarla,
 * no a un rincón del formulario. Pedirlo aquí lo pone junto al resumen de lo
 * que va a pasar, que es lo único que permite escribirlo con sentido.
 */
export interface ConfirmationReasonField {
  label: string;
  placeholder?: string;
  hint?: string;
  /** Mínimo de caracteres. Por debajo, no se puede confirmar. */
  minLength?: number;
  maxLength?: number;
}

/** Una línea del resumen de impacto: qué cambia y cuánto. */
export interface ConfirmationSummaryRow {
  label: string;
  value: string;
  /** Destaca la línea que más pesa: el importe, la diferencia. */
  emphasis?: boolean;
}

export interface ConfirmationOptions {
  title: string;
  message: string;
  detail?: string;
  /**
   * Resumen preciso de lo que va a pasar, antes de un desembolso, un
   * reverso o un cierre. Sustituye al «¿Estás seguro?» sin contexto.
   */
  summary?: ConfirmationSummaryRow[];
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: 'primary' | 'danger';
  reason?: ConfirmationReasonField;
}

export interface ConfirmationRequest extends ConfirmationOptions {
  confirmLabel: string;
  cancelLabel: string;
  tone: 'primary' | 'danger';
}

export interface ConfirmationOutcome {
  confirmed: boolean;
  /** Vacío cuando la confirmación no pedía motivo o se canceló. */
  reason: string;
}

@Injectable({ providedIn: 'root' })
export class ConfirmationService {
  private readonly state = signal<ConfirmationRequest | null>(null);
  private resolver: ((outcome: ConfirmationOutcome) => void) | null = null;
  readonly request = this.state.asReadonly();

  ask(options: ConfirmationOptions): Promise<boolean> {
    return this.open(options).then((outcome) => outcome.confirmed);
  }

  /**
   * Confirma y recoge el motivo en el mismo paso.
   *
   * Devuelve el motivo ya recortado, o `null` si se canceló: quien llama no
   * tiene que distinguir entre «canceló» y «escribió vacío», porque lo segundo
   * no puede ocurrir —el botón no deja confirmar sin el mínimo.
   */
  askReason(
    options: ConfirmationOptions & { reason: ConfirmationReasonField }
  ): Promise<string | null> {
    return this.open(options).then(
      (outcome) => outcome.confirmed ? outcome.reason : null
    );
  }

  confirm(reason = ''): void {
    this.finish(true, reason);
  }

  cancel(): void {
    this.finish(false);
  }

  private open(options: ConfirmationOptions): Promise<ConfirmationOutcome> {
    this.finish(false);
    this.state.set({
      ...options,
      confirmLabel: options.confirmLabel ?? 'Confirmar',
      cancelLabel: options.cancelLabel ?? 'Cancelar',
      tone: options.tone ?? 'primary'
    });
    return new Promise<ConfirmationOutcome>((resolve) => {
      this.resolver = resolve;
    });
  }

  private finish(confirmed: boolean, reason = ''): void {
    const resolve = this.resolver;
    this.resolver = null;
    this.state.set(null);
    resolve?.({ confirmed, reason: reason.trim() });
  }
}
