import { accountNewActivityAllowed, accountExitAllowed } from '../account-license.presentation';
import { CommonModule } from '@angular/common';
import { ChangeDetectionStrategy, ChangeDetectorRef, Component, DestroyRef, EventEmitter, inject, Input, OnChanges, Output } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { finalize } from 'rxjs';
import { LucideHandCoins as HandCoins, LucidePrinter as Printer, LucideReceipt as Receipt } from '@lucide/angular';
import { ToastService } from '../../../core/toast.service';
import { IconComponent } from '../../../shared/ui/icon.component';
import { StatusBadgeComponent } from '../../../shared/ui/status-badge.component';
import { apiErrorMessage } from '../../../shared/utils/ui-error';
import { AccountsApi } from '../accounts-api.service';
import {
  LOAN_PAYMENT_AUTHORIZATION_LABELS, LOAN_PAYMENT_STATUS_LABELS, LOAN_PAYMENT_TYPE_LABELS, formatMoneyText, loanPaymentStatusTone
} from '../accounts.labels';
import type { AccountLoanPayment, CustomerAccountDetail, LoanPaymentVoucher } from '../accounts.models';

/**
 * Pagos de préstamos hechos con fondos de esta cuenta (170). Se registran desde
 * Pagos (fuente «Cuenta del cliente»), con la autorización presencial del titular:
 * aquí se consultan, se reimprime el comprobante MOV de cada débito (y el de su
 * anulación) y quien solicitó un pago pendiente puede cancelarlo. Los importes,
 * el reparto y el recibo REC los decide el cobro canónico de Préstamos.
 */
@Component({
  selector: 'app-account-loan-payments',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CommonModule, FormsModule, IconComponent, StatusBadgeComponent],
  templateUrl: './account-loan-payments.component.html',
  styleUrl: './account-loan-payments.component.scss'
})
export class AccountLoanPaymentsComponent implements OnChanges {
  private readonly api = inject(AccountsApi);
  private readonly toast = inject(ToastService);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly destroy = inject(DestroyRef);
  get newActivityAllowed() { return accountNewActivityAllowed(this.account); }
  get exitAllowed() { return accountExitAllowed(this.account); }
  @Input({ required: true }) account!: CustomerAccountDetail;
  @Output() readonly changed = new EventEmitter<void>();
  readonly icons = { HandCoins, Printer, Receipt };
  readonly money = formatMoneyText;
  readonly statusLabels = LOAN_PAYMENT_STATUS_LABELS;
  readonly typeLabels = LOAN_PAYMENT_TYPE_LABELS;
  readonly authorizationLabels = LOAN_PAYMENT_AUTHORIZATION_LABELS;
  readonly tone = loanPaymentStatusTone;
  payments: AccountLoanPayment[] = [];
  voucher: LoanPaymentVoucher | null = null;
  cancelling: { payment: AccountLoanPayment; reason: string; error: string } | null = null;
  busy = false; error = '';

  ngOnChanges() { this.load(); }

  load() {
    this.api.accountLoanPayments(this.account.id).pipe(finalize(() => this.cdr.markForCheck()), takeUntilDestroyed(this.destroy))
      .subscribe({ next: page => this.payments = page.items, error: () => this.payments = [] });
  }

  openVoucher(item: AccountLoanPayment, reversal = false) {
    this.api.loanPaymentVoucher(item.id, reversal).pipe(finalize(() => this.cdr.markForCheck()), takeUntilDestroyed(this.destroy))
      .subscribe({ next: voucher => this.voucher = voucher, error: e => this.error = apiErrorMessage(e, 'No pudimos abrir el comprobante.') });
  }
  get approvalInfo() {
    const approval = this.voucher?.snapshot.approval;
    return approval && approval.required ? approval : null;
  }
  print() { window.print(); }

  askCancel(item: AccountLoanPayment) { this.cancelling = { payment: item, reason: '', error: '' }; }
  confirmCancel() {
    const cancelling = this.cancelling;
    if (!cancelling || cancelling.reason.trim().length < 3 || this.busy) return;
    this.busy = true;
    this.api.decideLoanPayment(cancelling.payment.id, 'cancel', cancelling.payment.version, cancelling.reason.trim())
      .pipe(finalize(() => { this.busy = false; this.cdr.markForCheck(); }), takeUntilDestroyed(this.destroy))
      .subscribe({
        next: () => {
          this.cancelling = null;
          this.toast.success('Solicitud cancelada: la reserva de fondos se liberó.');
          this.load(); this.changed.emit();
        },
        error: e => cancelling.error = apiErrorMessage(e, 'No pudimos cancelar la solicitud.')
      });
  }
}
