import { CommonModule } from '@angular/common';
import {
  ChangeDetectionStrategy, ChangeDetectorRef, Component, DestroyRef, EventEmitter, inject, Input, OnChanges, Output
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { finalize } from 'rxjs';
import { LucideInfo as Info, LucidePrinter as Printer, LucideReceipt as Receipt, LucideUndo2 as Undo } from '@lucide/angular';
import { ConfirmationService } from '../../../core/confirmation.service';
import { ToastService } from '../../../core/toast.service';
import { IconComponent } from '../../../shared/ui/icon.component';
import { StatusBadgeComponent } from '../../../shared/ui/status-badge.component';
import { REASON_MIN_LENGTH } from '../../../shared/utils/reason';
import { apiErrorMessage } from '../../../shared/utils/ui-error';
import { AccountsApi } from '../accounts-api.service';
import {
  FEE_CHARGE_STATUS_LABELS, FEE_REFUND_STATUS_LABELS, feeChargeTone, formatCalendarDate, formatMoneyText, newIdempotencyKey
} from '../accounts.labels';
import type { AccountFeesView, CustomerAccountDetail, FeeCharge, FeeVoucherDocument } from '../accounts.models';

/**
 * Comisiones de mantenimiento de la cuenta (188). El proceso automático registra
 * cada mes cerrado: cobrada, exenta por saldo o no cobrada (sin fondos o cuenta no
 * activa). Aquí se consultan, se reimprime el MOV del cobro y de su devolución, y
 * se pide o decide una devolución (otra persona la aprueba). Ninguna acción cobra.
 */
@Component({
  selector: 'app-account-fees',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CommonModule, IconComponent, StatusBadgeComponent],
  templateUrl: './account-fees.component.html',
  styleUrl: './account-fees.component.scss'
})
export class AccountFeesComponent implements OnChanges {
  private readonly api = inject(AccountsApi);
  private readonly confirmation = inject(ConfirmationService);
  private readonly toast = inject(ToastService);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly destroy = inject(DestroyRef);
  @Input({ required: true }) account!: CustomerAccountDetail;
  @Output() readonly changed = new EventEmitter<void>();
  readonly icons = { Info, Printer, Receipt, Undo };
  readonly money = formatMoneyText;
  readonly date = formatCalendarDate;
  readonly statusLabels = FEE_CHARGE_STATUS_LABELS;
  readonly refundLabels = FEE_REFUND_STATUS_LABELS;
  readonly tone = feeChargeTone;
  view: AccountFeesView | null = null;
  vouchers: FeeVoucherDocument[] = [];
  loading = false; busy = false; error = '';
  /** La base no tiene comisiones (versión anterior) o la cuenta no es visible: la sección no se muestra. */
  unavailable = false;
  page = 1;

  get lastPage() { return this.view ? Math.max(1, Math.ceil(this.view.total / this.view.pageSize)) : 1; }
  /** Sin tarifa ni historia: el producto no cobra comisión; no se ocupa espacio en la ficha. */
  get hidden() { return this.unavailable || (!!this.view && !this.view.terms && !this.view.total); }

  ngOnChanges() { this.load(1); }

  load(page = this.page) {
    this.page = page;
    this.loading = true; this.error = '';
    this.api.accountFees(this.account.id, page)
      .pipe(finalize(() => { this.loading = false; this.cdr.markForCheck(); }), takeUntilDestroyed(this.destroy))
      .subscribe({
        next: view => { this.view = view; this.unavailable = false; },
        error: e => {
          if ([403, 404, 503].includes(e?.status)) { this.unavailable = true; this.view = null; }
          else this.error = apiErrorMessage(e, 'No pudimos consultar las comisiones de la cuenta.');
        }
      });
  }

  period(item: FeeCharge) {
    const [year, month] = item.periodStart.split('-').map(Number) as [number, number];
    return new Intl.DateTimeFormat('es-DO', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(Date.UTC(year, month - 1, 1)));
  }

  openVoucher(item: FeeCharge) {
    this.api.feeVoucher(item.id).pipe(finalize(() => this.cdr.markForCheck()), takeUntilDestroyed(this.destroy))
      .subscribe({ next: page => this.vouchers = page.items, error: e => this.error = apiErrorMessage(e, 'No pudimos abrir el comprobante.') });
  }
  print() { window.print(); }

  async requestRefund(item: FeeCharge) {
    if (this.busy) return;
    const reason = await this.confirmation.askReason({
      title: 'Solicitar devolución de comisión', confirmLabel: 'Solicitar devolución', tone: 'primary',
      message: 'Otra persona la aprueba. Al aprobarse se acredita el importe a la cuenta, se revierte el asiento y se emite un comprobante.',
      summary: [{ label: 'Mes', value: this.period(item) }, { label: 'Importe', value: `${this.money(item.amount)} ${item.currency}`, emphasis: true }],
      reason: { label: 'Motivo', minLength: REASON_MIN_LENGTH, maxLength: 1000 }
    });
    if (reason === null) return;
    this.busy = true;
    this.api.requestFeeRefund(item.id, reason, newIdempotencyKey())
      .pipe(finalize(() => { this.busy = false; this.cdr.markForCheck(); }), takeUntilDestroyed(this.destroy))
      .subscribe({ next: () => { this.toast.success('Devolución solicitada: debe aprobarla otra persona.'); this.load(); },
        error: e => this.toast.error(apiErrorMessage(e, 'No pudimos solicitar la devolución.')) });
  }

  async decideRefund(item: FeeCharge, action: 'approve' | 'reject' | 'cancel') {
    if (this.busy || !item.refundId || item.refundVersion === null) return;
    const copy = {
      approve: { title: 'Aprobar devolución de comisión', confirm: 'Aprobar y devolver', tone: 'primary' as const,
        message: 'Se acredita el importe a la cuenta y se revierte el asiento de la comisión.' },
      reject: { title: 'Rechazar devolución', confirm: 'Rechazar', tone: 'primary' as const, message: 'La comisión cobrada se conserva.' },
      cancel: { title: 'Cancelar solicitud de devolución', confirm: 'Cancelar solicitud', tone: 'primary' as const,
        message: 'La comisión cobrada se conserva.' }
    }[action];
    const summary = [{ label: 'Mes', value: this.period(item) }, { label: 'Importe', value: `${this.money(item.amount)} ${item.currency}`, emphasis: true }];
    let reason: string | null = null;
    if (action === 'approve') {
      if (!await this.confirmation.ask({ title: copy.title, message: copy.message, confirmLabel: copy.confirm, tone: copy.tone, summary })) return;
    } else {
      reason = await this.confirmation.askReason({ title: copy.title, message: copy.message, confirmLabel: copy.confirm, tone: copy.tone, summary,
        reason: { label: 'Motivo', minLength: REASON_MIN_LENGTH, maxLength: 1000 } });
      if (reason === null) return;
    }
    this.busy = true;
    this.api.decideFeeRefund(item.refundId, action, item.refundVersion, reason)
      .pipe(finalize(() => { this.busy = false; this.cdr.markForCheck(); }), takeUntilDestroyed(this.destroy))
      .subscribe({
        next: result => {
          this.toast.success(result.status === 'EXECUTED' ? `Comisión devuelta: ${result.voucherNumber}.` : 'Solicitud actualizada.');
          this.load(); if (result.status === 'EXECUTED') this.changed.emit();
        },
        error: e => { this.toast.error(apiErrorMessage(e, 'No pudimos registrar la decisión.')); this.load(); }
      });
  }

  go(delta: number) { this.load(Math.min(this.lastPage, Math.max(1, this.page + delta))); }
}
