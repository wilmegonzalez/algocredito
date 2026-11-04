import { DatePipe } from '@angular/common';
import { ChangeDetectorRef, Component, Input, OnChanges, OnDestroy, inject } from '@angular/core';
import { Subscription, finalize } from 'rxjs';
import { apiErrorMessage } from '../../../shared/utils/ui-error';
import { PaymentsApiService } from '../data-access/payments-api.service';
import { NO_EMAIL_NOTICE } from '../../communications/communications.models';
import type { ReceiptEmailStatus } from '../models/payments.models';

const POLL_MS = 5_000;
const POLL_LIMIT = 8;

/**
 * Estado del comprobante por correo dentro del recibo.
 *
 * El servidor decide todo: si se puede enviar y a quién. La dirección llega
 * enmascarada. Un correo en cola se consulta unas pocas veces mientras el
 * recibo sigue abierto, sin insistir para siempre.
 */
@Component({
  selector: 'app-payment-receipt-email',
  standalone: true,
  imports: [DatePipe],
  template: `
    @if (status; as current) {
      <div class="receipt-email" role="status" data-testid="receipt-email">
        <p>
          @if (current.hasEmail || current.state === 'SENT') { <strong>Correo al cliente:</strong> } {{ message(current) }}
          @if (current.state === 'SENT' && current.sentAt) { · {{ current.sentAt | date:'short' }} }
        </p>
        @if (current.reason && current.state !== 'SENT' && current.state !== 'NO_RECIPIENT') { <small>{{ current.reason }}</small> }
        @if (error) { <small class="receipt-email-error" role="alert">{{ error }}</small> }
        @if (canSend && current.canSend) {
          <button type="button" class="button secondary small" [disabled]="sending" (click)="send()">
            {{ sending ? 'Enviando…' : current.state === 'SENT' ? 'Reenviar' : 'Enviar por correo' }}
          </button>
        }
      </div>
    }
  `,
  styles: [`
    .receipt-email { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 14px; padding: 10px 20px; border-top: 1px solid var(--border-neutral-subtle); }
    .receipt-email p { margin: 0; flex: 1 1 240px; font-size: 13px; overflow-wrap: anywhere; }
    .receipt-email small { flex-basis: 100%; color: var(--text-neutral-muted); }
    .receipt-email .receipt-email-error { color: var(--text-danger-muted); }
  `]
})
export class PaymentReceiptEmailComponent implements OnChanges, OnDestroy {
  private readonly api = inject(PaymentsApiService);
  private readonly cdr = inject(ChangeDetectorRef);

  @Input({ required: true }) paymentId!: string;
  @Input() canSend = false;
  @Input() justRegistered = false;

  status: ReceiptEmailStatus | null = null;
  sending = false;
  error = '';
  private polls = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private request: Subscription | null = null;

  ngOnChanges(): void {
    this.status = null;
    this.error = '';
    this.polls = 0;
    this.load();
  }

  ngOnDestroy(): void {
    this.stop();
  }

  private stop(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.request?.unsubscribe();
    this.request = null;
  }

  private load(): void {
    this.stop();
    this.request = this.api.receiptEmailStatus(this.paymentId).subscribe({
      next: (status) => this.apply(status),
      // Un fallo aquí no debe estorbar al recibo: simplemente no se muestra.
      error: () => { this.status = null; this.cdr.markForCheck(); }
    });
  }

  private apply(status: ReceiptEmailStatus): void {
    this.status = status;
    const waitingFirstSend = this.justRegistered && status.state === 'NONE'
      && status.automaticEnabled && status.outboundEmailEnabled;
    if ((status.state === 'QUEUED' || status.state === 'RETRYING' || waitingFirstSend) && this.polls < POLL_LIMIT) {
      this.polls += 1;
      this.timer = setTimeout(() => this.load(), POLL_MS);
    }
    this.cdr.markForCheck();
  }

  message(status: ReceiptEmailStatus): string {
    const to = status.recipient ? ` a ${status.recipient}` : '';
    if (!status.hasEmail && status.state !== 'SENT') return NO_EMAIL_NOTICE;
    switch (status.state) {
      // Que el servidor lo acepte no prueba que llegó al buzón.
      case 'SENT': return `el servidor de correo lo aceptó${to}.`;
      case 'OPTED_OUT': return 'el cliente pidió no recibir correos.';
      case 'NO_RECIPIENT': return 'no había correo registrado cuando se registró el pago.';
      case 'QUEUED': return `en cola para enviarse${to}.`;
      case 'RETRYING': return 'no se pudo enviar todavía; se reintentará solo.';
      case 'FAILED': return 'no se pudo enviar tras varios intentos.';
      case 'NOT_SENT': return 'no se envió.';
      default:
        if (!status.outboundEmailEnabled) return 'el correo saliente de la empresa está apagado.';
        return this.justRegistered && status.automaticEnabled
          ? `preparando el envío${to}.`
          : `sin enviar${to}.`;
    }
  }

  send(): void {
    if (this.sending) return;
    this.stop();
    this.sending = true;
    this.error = '';
    this.polls = 0;
    this.request = this.api.sendReceiptEmail(this.paymentId).pipe(
      finalize(() => { this.sending = false; this.cdr.markForCheck(); })
    ).subscribe({
      next: (status) => this.apply(status),
      error: (error: unknown) => {
        this.error = apiErrorMessage(error, 'No pudimos pedir el envío. Inténtalo de nuevo.');
      }
    });
  }
}
