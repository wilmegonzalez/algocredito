import { EmptyStateComponent } from '../../../shared/ui/empty-state.component';
import { LabelPipe } from '../../../shared/format/format.pipes';
import { CommonModule } from '@angular/common';
import { Component, Input } from '@angular/core';
import { LucideReceiptText as ReceiptText } from '@lucide/angular';
import { IconComponent } from '../../../shared/ui/icon.component';
import { formatMoney } from '../../../shared/utils/currency';
import { frequencyLabel } from '../../../shared/utils/ui-language';
import {
  loanPaymentMethodLabel,
  loanPaymentTypeLabel
} from '../domain/loan-detail.presenter';
import type { LoanDetail, LoanPaymentHistory } from '../models/loans.models';

@Component({
  selector: 'app-loan-history',
  standalone: true,
  imports: [EmptyStateComponent,  LabelPipe,CommonModule, IconComponent],
  templateUrl: './loan-history.component.html',
  styleUrl: './loan-history.component.scss'
})
export class LoanHistoryComponent {
  @Input({ required: true }) loan!: LoanDetail;

  readonly icons = { ReceiptText };

  money(value: number, currency = this.loan.currency): string {
    return formatMoney(value, currency);
  }

  paymentDate(value: string): string {
    return new Intl.DateTimeFormat('es-DO', {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      year: 'numeric',
      hour: 'numeric',
      minute: '2-digit'
    }).format(new Date(value));
  }

  dateOnly(value?: string | null): string {
    if (!value) return '—';
    const datePart = value.slice(0, 10);
    return new Intl.DateTimeFormat('es-DO', {
      day: 'numeric',
      month: 'short',
      year: 'numeric'
    }).format(new Date(`${datePart}T12:00:00`));
  }

  methodLabel(value: string): string {
    return loanPaymentMethodLabel(value);
  }

  paymentTypeLabel(payment: LoanPaymentHistory): string {
    return loanPaymentTypeLabel(payment);
  }

  frequencyLabel(value: string): string {
    return frequencyLabel(value);
  }
}
