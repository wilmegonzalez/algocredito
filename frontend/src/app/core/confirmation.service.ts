import { SensitiveBrowserStateService } from './sensitive-browser-state.service';
import { DestroyRef, Injectable, inject, signal } from '@angular/core';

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

/**
 * Reautenticación pedida dentro de la propia confirmación, para operaciones
 * que el backend declara sensibles (revertir un desembolso). Son las mismas
 * credenciales de la verificación de MFA para acciones sensibles: contraseña
 * actual y, con MFA activo, el código TOTP. No se guardan: viajan una sola vez
 * con la operación.
 */
export interface ConfirmationReauthentication {
  /** Usuario que se confirma; se muestra para que el gestor de contraseñas lo asocie. */
  username: string;
  /** Con MFA activo, el código TOTP también es obligatorio. */
  mfaEnabled: boolean;
}

export interface ReauthenticationCredentials {
  password: string;
  /** Vacío cuando el usuario no tiene MFA activo. */
  totpCode: string;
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
  reauthentication?: ConfirmationReauthentication;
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
  /** Solo cuando la confirmación pedía reautenticación y se confirmó. */
  credentials?: ReauthenticationCredentials;
}

@Injectable({ providedIn: 'root' })
export class ConfirmationService {
  private readonly state = signal<ConfirmationRequest | null>(null);
  private resolver: ((outcome: ConfirmationOutcome) => void) | null = null;
  readonly request = this.state.asReadonly();

  constructor() {
    const unregister = inject(SensitiveBrowserStateService).onClear(() => this.cancel());
    inject(DestroyRef).onDestroy(unregister);
  }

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

  /**
   * Confirma con motivo y reautenticación en el mismo paso.
   *
   * Devuelve `null` si se canceló. El botón no deja confirmar sin el motivo
   * mínimo, la contraseña y, con MFA activo, un código de seis dígitos.
   */
  askReauthenticated(
    options: ConfirmationOptions & {
      reason: ConfirmationReasonField;
      reauthentication: ConfirmationReauthentication;
    }
  ): Promise<({ reason: string } & ReauthenticationCredentials) | null> {
    return this.open(options).then((outcome) =>
      outcome.confirmed && outcome.credentials
        ? { reason: outcome.reason, ...outcome.credentials }
        : null
    );
  }

  confirm(reason = '', credentials?: ReauthenticationCredentials): void {
    this.finish(true, reason, credentials);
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

  private finish(
    confirmed: boolean,
    reason = '',
    credentials?: ReauthenticationCredentials
  ): void {
    const resolve = this.resolver;
    this.resolver = null;
    this.state.set(null);
    resolve?.({
      confirmed,
      reason: reason.trim(),
      ...(confirmed && credentials
        ? { credentials: { password: credentials.password, totpCode: credentials.totpCode.trim() } }
        : {})
    });
  }
}
