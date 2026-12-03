import { ExternalInterestPreparationComponent } from './external-interest-preparation.component';
import { CommonModule } from '@angular/common';
import {
  ChangeDetectionStrategy, ChangeDetectorRef, Component, DestroyRef, EventEmitter, inject, Input, OnChanges, Output
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { finalize } from 'rxjs';
import {
  LucideInfo as Info, LucidePercent as Percent, LucidePrinter as Printer, LucideReceipt as Receipt, LucideUndo2 as Undo
} from '@lucide/angular';
import { ConfirmationService } from '../../../core/confirmation.service';
import { ToastService } from '../../../core/toast.service';
import { IconComponent } from '../../../shared/ui/icon.component';
import { StatusBadgeComponent } from '../../../shared/ui/status-badge.component';
import { REASON_MIN_LENGTH } from '../../../shared/utils/reason';
import { apiErrorMessage } from '../../../shared/utils/ui-error';
import { AccountsApi } from '../accounts-api.service';
import {
  INTEREST_BALANCE_BASIS_LABELS, INTEREST_DAY_COUNT_LABELS, INTEREST_FREQUENCY_LABELS, INTEREST_KIND_LABELS,
  INTEREST_POSTING_STATUS_LABELS, INTEREST_REVERSAL_STATUS_LABELS, formatCalendarDate, formatMoneyText, formatRateText,
  interestPostingTone, newIdempotencyKey
} from '../accounts.labels';
import type { AccountInterestSummary, CustomerAccountDetail, InterestPosting, InterestVoucher } from '../accounts.models';

/**
 * Intereses de ahorro de la cuenta (173). El servidor calcula todo: tasa vigente,
 * lo acreditado (ya en el saldo), lo devengado por acreditar y el estimado del
 * período en curso, que nunca son saldo ni disponible. Aquí se consultan, se
 * reimprime el MOV de cada acreditación y de su reverso, se liquida antes de
 * cerrar la cuenta y se solicita o decide un reverso (otra persona lo aprueba).
 */
@Component({
  selector: 'app-account-interest',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ExternalInterestPreparationComponent, CommonModule, IconComponent, StatusBadgeComponent],
  templateUrl: './account-interest.component.html',
  styleUrl: './account-interest.component.scss'
})
export class AccountInterestComponent implements OnChanges {
  private readonly api = inject(AccountsApi);
  private readonly confirmation = inject(ConfirmationService);
  private readonly toast = inject(ToastService);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly destroy = inject(DestroyRef);
  @Input({ required: true }) account!: CustomerAccountDetail;
  @Output() readonly changed = new EventEmitter<void>();
  readonly icons = { Info, Percent, Printer, Receipt, Undo };
  readonly money = formatMoneyText;
  readonly date = formatCalendarDate;
  readonly rate = formatRateText;
  readonly dayCountLabels = INTEREST_DAY_COUNT_LABELS;
  readonly basisLabels = INTEREST_BALANCE_BASIS_LABELS;
  readonly frequencyLabels = INTEREST_FREQUENCY_LABELS;
  readonly kindLabels = INTEREST_KIND_LABELS;
  readonly statusLabels = INTEREST_POSTING_STATUS_LABELS;
  readonly reversalLabels = INTEREST_REVERSAL_STATUS_LABELS;
  readonly tone = interestPostingTone;
  summary: AccountInterestSummary | null = null;
  voucher: InterestVoucher | null = null;
  loading = false; busy = false; error = '';
  /** La base no tiene intereses (versión anterior) o la cuenta no es visible: la sección no se muestra. */
  unavailable = false;
  page = 1;
  private settleKey = newIdempotencyKey();

  get lastPage() { return this.summary ? Math.max(1, Math.ceil(this.summary.total / this.summary.pageSize)) : 1; }
  /** Sin condiciones remuneradas ni historia: el producto no paga intereses. */
  get notRemunerated() { return !!this.summary && !this.summary.remunerated && !this.summary.history.length && !this.summary.nextTerms; }

  ngOnChanges() { this.load(1); }

  load(page = this.page) {
    this.page = page;
    this.loading = true; this.error = '';
    this.api.accountInterest(this.account.id, page)
      .pipe(finalize(() => { this.loading = false; this.cdr.markForCheck(); }), takeUntilDestroyed(this.destroy))
      .subscribe({
        next: summary => { this.summary = summary; this.unavailable = false; },
        error: e => {
          if ([403, 404, 503].includes(e?.status)) { this.unavailable = true; this.summary = null; }
          else this.error = apiErrorMessage(e, 'No pudimos consultar los intereses de la cuenta.');
        }
      });
  }

  async settle() {
    const summary = this.summary;
    if (!summary || this.busy) return;
    const reason = await this.confirmation.askReason({
      title: 'Liquidar intereses', confirmLabel: 'Liquidar', tone: 'primary',
      message: 'Se devengan los días pendientes hasta ayer y se acreditan hoy en la cuenta, con su comprobante MOV. '
        + 'Úsalo antes de cerrar la cuenta; el resto del tiempo lo hace el proceso automático.',
      summary: [
        { label: 'Devengado por acreditar', value: `${this.money(summary.accruedPending)} ${summary.currency}` },
        { label: 'Estimado desde el último devengo', value: `${this.money(summary.estimatedSinceLastAccrual)} ${summary.currency}` }
      ],
      reason: { label: 'Motivo', minLength: REASON_MIN_LENGTH, maxLength: 1000 }
    });
    if (reason === null) return;
    this.busy = true;
    this.api.settleInterest(this.account.id, reason, this.settleKey)
      .pipe(finalize(() => { this.busy = false; this.cdr.markForCheck(); }), takeUntilDestroyed(this.destroy))
      .subscribe({
        next: result => {
          this.settleKey = newIdempotencyKey();
          this.toast.success(result.voucherNumber ? `Intereses acreditados: ${result.voucherNumber}.` : 'Período liquidado sin intereses.');
          this.load(1); this.changed.emit();
        },
        error: e => this.toast.error(apiErrorMessage(e, 'No pudimos liquidar los intereses.'))
      });
  }

  openVoucher(item: InterestPosting, reversal = false) {
    this.api.interestVoucher(item.id, reversal).pipe(finalize(() => this.cdr.markForCheck()), takeUntilDestroyed(this.destroy))
      .subscribe({ next: voucher => this.voucher = voucher, error: e => this.error = apiErrorMessage(e, 'No pudimos abrir el comprobante.') });
  }
  print() { window.print(); }

  async requestReversal(item: InterestPosting) {
    if (this.busy) return;
    const reason = await this.confirmation.askReason({
      title: 'Solicitar reverso de intereses', confirmLabel: 'Solicitar reverso', tone: 'danger',
      message: 'Otra persona lo aprueba. Al aprobarse se debita el importe de la cuenta y se revierten los asientos; '
        + 'si la cuenta ya no tiene ese disponible queda en revisión, sin mover dinero.',
      summary: [{ label: 'Período', value: `${this.date(item.periodStart)} a ${this.date(item.periodEnd)}` },
        { label: 'Importe', value: `${this.money(item.amount)} ${item.currency}`, emphasis: true }],
      reason: { label: 'Motivo', minLength: REASON_MIN_LENGTH, maxLength: 1000 }
    });
    if (reason === null) return;
    this.busy = true;
    this.api.requestInterestReversal(item.id, reason, newIdempotencyKey())
      .pipe(finalize(() => { this.busy = false; this.cdr.markForCheck(); }), takeUntilDestroyed(this.destroy))
      .subscribe({ next: () => { this.toast.success('Reverso solicitado: debe aprobarlo otra persona.'); this.load(); },
        error: e => this.toast.error(apiErrorMessage(e, 'No pudimos solicitar el reverso.')) });
  }

  async decideReversal(item: InterestPosting, action: 'approve' | 'reject' | 'cancel') {
    if (this.busy || !item.reversalId || item.reversalVersion === null) return;
    const copy = {
      approve: { title: 'Aprobar reverso de intereses', confirm: 'Aprobar y revertir', tone: 'danger' as const,
        message: 'Se debita el importe de la cuenta y se revierten la acreditación y su devengo en el mayor.' },
      reject: { title: 'Rechazar reverso', confirm: 'Rechazar', tone: 'primary' as const, message: 'La acreditación se conserva.' },
      cancel: { title: 'Cancelar solicitud de reverso', confirm: 'Cancelar solicitud', tone: 'primary' as const,
        message: 'La acreditación se conserva.' }
    }[action];
    const reason = action === 'approve'
      ? (await this.confirmation.ask({ title: copy.title, message: copy.message, confirmLabel: copy.confirm, tone: copy.tone }) ? null : undefined)
      : await this.confirmation.askReason({ title: copy.title, message: copy.message, confirmLabel: copy.confirm, tone: copy.tone,
        reason: { label: 'Motivo', minLength: REASON_MIN_LENGTH, maxLength: 1000 } });
    if (reason === undefined || (action !== 'approve' && reason === null)) return;
    this.busy = true;
    this.api.decideInterestReversal(item.reversalId, action, item.reversalVersion, reason)
      .pipe(finalize(() => { this.busy = false; this.cdr.markForCheck(); }), takeUntilDestroyed(this.destroy))
      .subscribe({
        next: result => {
          this.toast.success(result.status === 'EXECUTED' ? 'Intereses revertidos.'
            : result.status === 'REVIEW_REQUIRED' ? 'La cuenta no tiene el disponible: el reverso queda en revisión, sin mover dinero.'
              : 'Solicitud actualizada.');
          this.load(); this.changed.emit();
        },
        error: e => { this.toast.error(apiErrorMessage(e, 'No pudimos registrar la decisión.')); this.load(); }
      });
  }

  go(delta: number) { this.load(Math.min(this.lastPage, Math.max(1, this.page + delta))); }
}
