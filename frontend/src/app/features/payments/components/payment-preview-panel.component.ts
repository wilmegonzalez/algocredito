import { Component, Input } from '@angular/core';
import { formatMoney } from '../../../shared/utils/currency';
import type { PaymentPreview } from '../models/payments.models';

/**
 * Resumen del cobro antes de confirmarlo.
 *
 * Muestra lo que devolvió el backend y nada más: aquí no se suma, no se
 * reparte y no se redondea. La distribución la calcula la misma función que
 * después aplica el cobro, así que estas cifras son las definitivas.
 *
 * Se usa en los dos modos del formulario, el rápido y el completo: quien
 * cobra debe ver a dónde va el dinero, trabaje solo o en una sucursal con
 * cajero y oficial.
 */
@Component({
  selector: 'app-payment-preview-panel',
  standalone: true,
  template: `
    @if (loading) {
      <div class="preview-card loading">
        <div class="skeleton" style="height:92px"></div>
      </div>
    } @else if (preview) {
      <section class="preview-card" aria-live="polite"
        [class.blocked]="preview.blockers.length > 0">
        <header>
          <span class="eyebrow">ASÍ SE APLICARÁ EL PAGO{{ methodLabel ? ' · ' + methodLabel.toUpperCase() : '' }}</span>
          <strong class="total">{{ money(preview.amount) }}</strong>
        </header>

        @if (preview.blockers.length) {
          <ul class="blockers">
            @for (blocker of preview.blockers; track blocker) {
              <li>{{ blocker }}</li>
            }
          </ul>
        } @else {
          <dl class="split">
            <div>
              <dt>Mora</dt>
              <dd>{{ money(preview.allocation.lateFee) }}</dd>
            </div>
            <div>
              <dt>Intereses</dt>
              <dd>{{ money(preview.allocation.interest) }}</dd>
            </div>
            <div>
              <dt>Cargos</dt>
              <dd>{{ money(preview.allocation.charges + preview.allocation.other) }}</dd>
            </div>
            <div class="capital">
              <dt>Capital</dt>
              <dd>{{ money(preview.allocation.capital) }}</dd>
            </div>
          </dl>

          @if (expectedInstallments !== null && !preview.reschedules
            && preview.installmentsSettled < expectedInstallments) {
            <p class="stale" role="alert">
              Este importe ya no completa {{ expectedInstallments }} cuota(s). Revisa el
              monto: los importes del préstamo cambiaron.
            </p>
          }
          <dl class="balances">
            <div>
              <dt title="Saldo pendiente del préstamo más la mora pendiente">Saldo antes (con mora)</dt>
              <dd>{{ money(preview.balanceBefore) }}</dd>
            </div>
            <div>
              <dt title="Saldo pendiente del préstamo más la mora pendiente">Saldo después (con mora)</dt>
              <dd class="after">
                {{ preview.balanceAfterFinal ? money(preview.balanceAfter) : 'Se recalcula al confirmar' }}
              </dd>
            </div>
          </dl>

          <p class="note">
            @if (preview.reschedules) {
              El abono va íntegro a capital y reprograma el préstamo. La nueva
              tabla se calcula al confirmar.
            } @else if (preview.installmentsSettled > 0) {
              Quedan saldadas {{ preview.installmentsSettled }} cuota(s).
              @if (preview.overdueInstallmentsAfter > 0) {
                Seguirán vencidas {{ preview.overdueInstallmentsAfter }}.
              }
            } @else {
              Abono parcial: no completa ninguna cuota.
            }
            @if (preview.nextPaymentDate) {
              Próxima cuota: {{ money(preview.nextPaymentAmount || 0) }}
              el {{ preview.nextPaymentDate }}.
            }
          </p>
        }
      </section>
    }
  `,
  styles: [`
    .preview-card {
      display: grid; gap: 12px; padding: 14px 16px; border-radius: 12px;
      background: var(--bg-accent-subtle); border: 1px solid var(--border-accent-border);
    }
    .preview-card.blocked { background: var(--bg-danger-subtle); border-color: var(--border-danger-border); }
    .preview-card.loading { background: var(--bg-neutral-subtle); border-color: var(--border-neutral-border); }
    header { display: flex; justify-content: space-between; align-items: baseline; gap: 12px; }
    .eyebrow { font-size: 11px; font-weight: 850; letter-spacing: .1em; color: var(--text-accent-muted); }
    .blocked .eyebrow { color: var(--text-danger-muted); }
    .total { font-size: 22px; font-weight: 800; color: var(--text-accent-strong); }
    .blocked .total { color: var(--text-danger-muted); }
    dl { margin: 0; display: grid; gap: 8px 14px; }
    .split { grid-template-columns: repeat(4, minmax(0, 1fr)); }
    .balances {
      grid-template-columns: repeat(2, minmax(0, 1fr));
      padding-top: 10px; border-top: 1px solid var(--border-accent-border);
    }
    dt { font-size: 11px; font-weight: 800; letter-spacing: .06em; color: var(--text-neutral-muted); text-transform: uppercase; }
    dd { margin: 2px 0 0; font-size: 14px; font-weight: 700; color: var(--text-accent-deep); }
    .capital dd { color: var(--text-accent-strong); }
    .after { color: var(--text-accent-strong); }
    .blockers { margin: 0; padding-left: 18px; color: var(--text-danger-muted); font-size: 13px; display: grid; gap: 4px; }
    .note { margin: 0; font-size: 12px; line-height: 1.5; color: var(--text-accent-muted); }
    .stale { margin: 0; padding: 8px 10px; border-radius: 9px; font-size: 12px; line-height: 1.45;
      color: var(--text-danger-muted); background: var(--bg-danger-subtle); border: 1px solid var(--border-danger-border); }
    @media (max-width: 700px) {
      .split { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    }
  `]
})
export class PaymentPreviewPanelComponent {
  @Input({ required: true }) preview: PaymentPreview | null = null;
  @Input({ required: true }) loading = false;
  /** Forma de pago elegida, para leerla junto al importe sin volver arriba. */
  @Input() methodLabel = '';
  /**
   * Cuotas que la opción elegida promete completar. Si el servidor dice que
   * el importe ya no las completa, se avisa en vez de prometer.
   */
  @Input() expectedInstallments: number | null = null;

  money(value: number): string {
    return formatMoney(value, this.preview?.currency ?? 'DOP', 2);
  }
}
