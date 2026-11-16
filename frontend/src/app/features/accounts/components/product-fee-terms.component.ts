import { CommonModule } from '@angular/common';
import {
  ChangeDetectionStrategy, ChangeDetectorRef, Component, DestroyRef, EventEmitter, inject, Input, OnChanges, Output
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { finalize } from 'rxjs';
import { LucideInfo as Info, LucideReceipt as Receipt, LucideX as X } from '@lucide/angular';
import { ConfirmationService } from '../../../core/confirmation.service';
import { ToastService } from '../../../core/toast.service';
import { IconComponent } from '../../../shared/ui/icon.component';
import { StatusBadgeComponent } from '../../../shared/ui/status-badge.component';
import { REASON_MIN_LENGTH } from '../../../shared/utils/reason';
import { apiErrorMessage } from '../../../shared/utils/ui-error';
import { AccountsApi } from '../accounts-api.service';
import { AMOUNT_TEXT_PATTERN, FEE_TERMS_STATUS_LABELS, formatCalendarDate, formatMoneyText, newIdempotencyKey } from '../accounts.labels';
import type { FeeTerms, FeeTermsInput, ProductFeeTermsView } from '../accounts.models';

/**
 * Comisión de mantenimiento mensual de un producto (188): vigente, programada,
 * por aprobar e historia. Rige desde el primer día de un mes, nunca hacia atrás,
 * y la decide otra persona. Cobrarla exige declarar su exención fiscal con
 * respaldo: la aplicación no calcula impuestos. El cobro lo hace el proceso
 * automático al cerrar cada mes; ninguna pantalla cobra.
 */
@Component({
  selector: 'app-product-fee-terms',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CommonModule, FormsModule, IconComponent, StatusBadgeComponent],
  templateUrl: './product-fee-terms.component.html',
  styleUrl: './product-fee-terms.component.scss'
})
export class ProductFeeTermsComponent implements OnChanges {
  private readonly api = inject(AccountsApi);
  private readonly confirmation = inject(ConfirmationService);
  private readonly toast = inject(ToastService);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly destroy = inject(DestroyRef);
  @Input() allowChanges = true;
  @Input({ required: true }) productId!: string;
  @Input() productName = '';
  @Output() readonly closed = new EventEmitter<void>();
  @Output() readonly changed = new EventEmitter<void>();
  readonly icons = { Info, Receipt, X };
  readonly money = formatMoneyText;
  readonly date = formatCalendarDate;
  readonly statusLabels = FEE_TERMS_STATUS_LABELS;
  view: ProductFeeTermsView | null = null;
  loading = false; busy = false; error = ''; formError = '';
  editing = false;
  form = this.emptyForm('');
  private key = newIdempotencyKey();

  get charges() { return this.form.monthlyFee.trim() !== '' && !/^0+(\.0+)?$/.test(this.form.monthlyFee.trim()); }
  get feeValid() { return AMOUNT_TEXT_PATTERN.test(this.form.monthlyFee.trim()); }
  get waiverValid() {
    const value = this.form.waiverBalance.trim();
    return value === '' || (AMOUNT_TEXT_PATTERN.test(value) && !/^0+(\.0+)?$/.test(value));
  }
  get taxValid() { return !this.charges || (this.form.taxDeclared && this.form.taxBasis.trim().length >= 3); }
  get dateValid() { return !!this.view && /^\d{4}-\d{2}-01$/.test(this.form.effectiveFrom) && this.form.effectiveFrom >= this.view.firstAllowed; }
  get ready() {
    return this.feeValid && this.waiverValid && this.taxValid && this.dateValid && this.form.reason.trim().length >= REASON_MIN_LENGTH;
  }
  /** Meses que se pueden elegir: el primero permitido y los once siguientes. */
  get months() {
    if (!this.view) return [];
    const [year, month] = this.view.firstAllowed.split('-').map(Number) as [number, number];
    return Array.from({ length: 12 }, (_, i) => new Date(Date.UTC(year, month - 1 + i, 1)).toISOString().slice(0, 10));
  }

  ngOnChanges() { this.editing = false; this.load(); }

  load() {
    this.loading = true; this.error = '';
    this.api.productFeeTerms(this.productId)
      .pipe(finalize(() => { this.loading = false; this.cdr.markForCheck(); }), takeUntilDestroyed(this.destroy))
      .subscribe({ next: view => this.view = view, error: e => this.error = apiErrorMessage(e, 'No pudimos consultar la comisión del producto.') });
  }

  monthLabel(day: string) {
    const [year, month] = day.split('-').map(Number) as [number, number];
    return new Intl.DateTimeFormat('es-DO', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(Date.UTC(year, month - 1, 1)));
  }

  edit() {
    const view = this.view;
    if (!view) return;
    const base = view.next ?? view.current;
    this.form = this.emptyForm(view.firstAllowed);
    if (base) {
      Object.assign(this.form, { monthlyFee: base.monthlyFee, waiverBalance: base.waiverBalance ?? '',
        taxDeclared: !!base.taxTreatment, taxBasis: base.taxBasis ?? '' });
    }
    this.key = newIdempotencyKey();
    this.formError = '';
    this.editing = true;
  }

  submit() {
    if (!this.ready || this.busy) return;
    const f = this.form;
    const charges = this.charges;
    const input: FeeTermsInput = {
      monthlyFee: f.monthlyFee.trim(), waiverBalance: charges && f.waiverBalance.trim() ? f.waiverBalance.trim() : null,
      taxTreatment: charges ? 'EXEMPT_DOCUMENTED' : null, taxBasis: charges ? f.taxBasis.trim() : null,
      effectiveFrom: f.effectiveFrom, reason: f.reason.trim(), idempotencyKey: this.key
    };
    this.busy = true; this.formError = '';
    this.api.requestFeeTerms(this.productId, input)
      .pipe(finalize(() => { this.busy = false; this.cdr.markForCheck(); }), takeUntilDestroyed(this.destroy))
      .subscribe({
        next: () => {
          this.editing = false;
          this.toast.success('Comisión solicitada: debe aprobarla otra persona.');
          this.load(); this.changed.emit();
        },
        error: e => this.formError = apiErrorMessage(e, 'No pudimos registrar la solicitud.')
      });
  }

  describe(terms: FeeTerms) {
    if (terms.monthlyFee === '0.00') return 'Sin comisión';
    return `${this.money(terms.monthlyFee)} al mes`;
  }

  async decide(terms: FeeTerms, action: 'approve' | 'reject' | 'cancel') {
    if (this.busy) return;
    const summary = [{ label: 'Comisión', value: this.describe(terms), emphasis: true },
      { label: 'Exenta con saldo de', value: terms.waiverBalance ? this.money(terms.waiverBalance) : 'Sin exención por saldo' },
      { label: 'Rige desde', value: this.monthLabel(terms.effectiveFrom) }];
    let reason: string | null = null;
    if (action === 'approve') {
      const ok = await this.confirmation.ask({ title: 'Aprobar comisión de mantenimiento', confirmLabel: 'Aprobar', tone: 'primary', summary,
        message: 'Desde ese mes, al cerrar cada mes, el proceso automático cobra la comisión a las cuentas del producto que no alcancen '
          + 'el saldo de exención. Si una cuenta no tiene disponible, no se cobra y queda anotado. Lo anterior no cambia.' });
      if (!ok) return;
    } else {
      reason = await this.confirmation.askReason({ title: action === 'reject' ? 'Rechazar comisión' : 'Cancelar solicitud',
        confirmLabel: action === 'reject' ? 'Rechazar' : 'Cancelar solicitud', tone: 'primary', summary,
        message: 'La comisión vigente no cambia.', reason: { label: 'Motivo', minLength: REASON_MIN_LENGTH, maxLength: 1000 } });
      if (reason === null) return;
    }
    this.busy = true;
    this.api.decideFeeTerms(terms.id, action, terms.version, reason)
      .pipe(finalize(() => { this.busy = false; this.cdr.markForCheck(); }), takeUntilDestroyed(this.destroy))
      .subscribe({
        next: () => { this.toast.success(action === 'approve' ? 'Comisión aprobada.' : 'Solicitud actualizada.'); this.load(); this.changed.emit(); },
        error: e => { this.toast.error(apiErrorMessage(e, 'No pudimos registrar la decisión.')); this.load(); }
      });
  }

  private emptyForm(firstAllowed: string) {
    return { monthlyFee: '', waiverBalance: '', taxDeclared: false, taxBasis: '', effectiveFrom: firstAllowed, reason: '' };
  }
}
