import { ExternalInterestPreparationComponent } from './external-interest-preparation.component';
import { CommonModule } from '@angular/common';
import {
  ChangeDetectionStrategy, ChangeDetectorRef, Component, DestroyRef, EventEmitter, inject, Input, OnChanges, Output
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { finalize } from 'rxjs';
import { LucideInfo as Info, LucidePercent as Percent, LucideX as X } from '@lucide/angular';
import { ConfirmationService } from '../../../core/confirmation.service';
import { ToastService } from '../../../core/toast.service';
import { IconComponent } from '../../../shared/ui/icon.component';
import { StatusBadgeComponent } from '../../../shared/ui/status-badge.component';
import { REASON_MIN_LENGTH } from '../../../shared/utils/reason';
import { apiErrorMessage } from '../../../shared/utils/ui-error';
import { AccountsApi } from '../accounts-api.service';
import {
  AMOUNT_TEXT_PATTERN, INTEREST_BALANCE_BASIS_LABELS, INTEREST_DAY_COUNT_LABELS, INTEREST_FREQUENCY_LABELS,
  INTEREST_SUSPENDED_LABELS, INTEREST_TERMS_STATUS_LABELS, formatCalendarDate, formatMoneyText, formatRateText, newIdempotencyKey
} from '../accounts.labels';
import type { InterestTerms, InterestTermsInput, ProductInterestTermsView } from '../accounts.models';

const RATE_PATTERN = /^\d{1,2}(\.\d{1,6})?$/;

/**
 * Condiciones de interés de un producto de ahorro (173): vigentes, programadas,
 * por aprobar e historia. Una solicitud rige desde hoy o una fecha futura (nunca
 * hacia atrás) y la decide otra persona; el servidor valida tasa, base, mínimo y
 * periodicidad. Remunerar exige declarar el tratamiento fiscal y su respaldo: la
 * aplicación no calcula retenciones.
 */
@Component({
  selector: 'app-product-interest-terms',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ExternalInterestPreparationComponent, CommonModule, FormsModule, IconComponent, StatusBadgeComponent],
  templateUrl: './product-interest-terms.component.html',
  styleUrl: './product-interest-terms.component.scss'
})
export class ProductInterestTermsComponent implements OnChanges {
  private readonly api = inject(AccountsApi);
  private readonly confirmation = inject(ConfirmationService);
  private readonly toast = inject(ToastService);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly destroy = inject(DestroyRef);
  @Input() allowChanges = true;
  @Input({ required: true }) productId!: string;
  @Output() readonly closed = new EventEmitter<void>();
  @Output() readonly changed = new EventEmitter<void>();
  readonly icons = { Info, Percent, X };
  readonly money = formatMoneyText;
  readonly date = formatCalendarDate;
  readonly rate = formatRateText;
  readonly dayCounts = Object.entries(INTEREST_DAY_COUNT_LABELS);
  readonly bases = Object.entries(INTEREST_BALANCE_BASIS_LABELS);
  readonly frequencies = Object.entries(INTEREST_FREQUENCY_LABELS);
  readonly suspended = Object.entries(INTEREST_SUSPENDED_LABELS);
  readonly statusLabels = INTEREST_TERMS_STATUS_LABELS;
  readonly dayCountLabels = INTEREST_DAY_COUNT_LABELS;
  readonly frequencyLabels = INTEREST_FREQUENCY_LABELS;
  readonly basisLabels = INTEREST_BALANCE_BASIS_LABELS;
  view: ProductInterestTermsView | null = null;
  loading = false; busy = false; error = ''; formError = '';
  editing = false;
  form = this.emptyForm('');
  private key = newIdempotencyKey();

  get rateValid() { return !this.form.remunerated || RATE_PATTERN.test(this.form.annualRate.trim()); }
  get minValid() { return AMOUNT_TEXT_PATTERN.test(this.form.minBalance.trim()); }
  get taxValid() { return !this.form.remunerated || (this.form.taxDeclared && this.form.taxBasis.trim().length >= 3); }
  get dateValid() { return !!this.view && !!this.form.effectiveFrom && this.form.effectiveFrom >= this.view.today; }
  get ready() {
    return this.rateValid && this.minValid && this.taxValid && this.dateValid && this.form.reason.trim().length >= REASON_MIN_LENGTH;
  }

  ngOnChanges() { this.editing = false; this.load(); }

  load() {
    this.loading = true; this.error = '';
    this.api.productInterestTerms(this.productId)
      .pipe(finalize(() => { this.loading = false; this.cdr.markForCheck(); }), takeUntilDestroyed(this.destroy))
      .subscribe({ next: view => this.view = view, error: e => this.error = apiErrorMessage(e, 'No pudimos consultar las condiciones de interés.') });
  }

  edit() {
    const view = this.view;
    if (!view) return;
    const base = view.scheduled[0] ?? view.current;
    this.form = this.emptyForm(view.today);
    if (base) {
      Object.assign(this.form, { remunerated: base.remunerated, annualRate: base.remunerated ? base.annualRate.replace(/\.?0+$/, '') : '',
        dayCount: base.dayCount, balanceBasis: base.balanceBasis, minBalance: base.minBalance, postingFrequency: base.postingFrequency,
        suspendedPolicy: base.suspendedPolicy, taxDeclared: !!base.taxTreatment, taxBasis: base.taxBasis ?? '' });
    }
    this.key = newIdempotencyKey();
    this.formError = '';
    this.editing = true;
  }

  submit() {
    if (!this.ready || this.busy) return;
    const f = this.form;
    const input: InterestTermsInput = {
      remunerated: f.remunerated, annualRate: f.remunerated ? f.annualRate.trim() : '0', dayCount: f.dayCount as InterestTermsInput['dayCount'],
      balanceBasis: f.balanceBasis as InterestTermsInput['balanceBasis'], minBalance: f.minBalance.trim(),
      postingFrequency: f.postingFrequency as InterestTermsInput['postingFrequency'],
      suspendedPolicy: f.suspendedPolicy as InterestTermsInput['suspendedPolicy'],
      taxTreatment: f.remunerated ? 'NO_WITHHOLDING_DECLARED' : null, taxBasis: f.remunerated ? f.taxBasis.trim() : null,
      effectiveFrom: f.effectiveFrom, reason: f.reason.trim(), idempotencyKey: this.key
    };
    this.busy = true; this.formError = '';
    this.api.requestInterestTerms(this.productId, input)
      .pipe(finalize(() => { this.busy = false; this.cdr.markForCheck(); }), takeUntilDestroyed(this.destroy))
      .subscribe({
        next: () => {
          this.editing = false;
          this.toast.success('Condiciones solicitadas: debe aprobarlas otra persona.');
          this.load(); this.changed.emit();
        },
        error: e => this.formError = apiErrorMessage(e, 'No pudimos registrar la solicitud.')
      });
  }

  async decide(terms: InterestTerms, action: 'approve' | 'reject' | 'cancel') {
    if (this.busy) return;
    const summary = [{ label: 'Tasa', value: terms.remunerated ? this.rate(terms.annualRate) : 'Sin remuneración', emphasis: true },
      { label: 'Rige desde', value: this.date(terms.effectiveFrom) }];
    let reason: string | null = null;
    if (action === 'approve') {
      const ok = await this.confirmation.ask({ title: 'Aprobar condiciones de interés', confirmLabel: 'Aprobar', tone: 'primary', summary,
        message: 'Desde la fecha de vigencia las cuentas del producto generan intereses con estas condiciones. Lo anterior no cambia.' });
      if (!ok) return;
    } else {
      reason = await this.confirmation.askReason({ title: action === 'reject' ? 'Rechazar condiciones' : 'Cancelar solicitud',
        confirmLabel: action === 'reject' ? 'Rechazar' : 'Cancelar solicitud', tone: 'primary', summary,
        message: 'Las condiciones vigentes no cambian.', reason: { label: 'Motivo', minLength: REASON_MIN_LENGTH, maxLength: 1000 } });
      if (reason === null) return;
    }
    this.busy = true;
    this.api.decideInterestTerms(terms.id, action, terms.version, reason)
      .pipe(finalize(() => { this.busy = false; this.cdr.markForCheck(); }), takeUntilDestroyed(this.destroy))
      .subscribe({
        next: () => { this.toast.success(action === 'approve' ? 'Condiciones aprobadas.' : 'Solicitud actualizada.'); this.load(); this.changed.emit(); },
        error: e => { this.toast.error(apiErrorMessage(e, 'No pudimos registrar la decisión.')); this.load(); }
      });
  }

  private emptyForm(today: string) {
    return { remunerated: true, annualRate: '', dayCount: 'ACT_365F', balanceBasis: 'LEDGER', minBalance: '0', postingFrequency: 'MONTHLY',
      suspendedPolicy: 'ACCRUE', taxDeclared: false, taxBasis: '', effectiveFrom: today, reason: '' };
  }
}
