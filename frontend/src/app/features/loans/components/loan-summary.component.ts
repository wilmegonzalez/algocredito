import { CommonModule } from '@angular/common';
import { Component, Input } from '@angular/core';
import {
  LucideAlertTriangle as AlertTriangle,
  LucideCalendarDays as CalendarDays,
  LucideCheckCircle2 as CheckCircle2,
  LucideClock3 as Clock3,
  LucideHandCoins as HandCoins,
  LucideLandmark as Landmark,
  LucideShieldCheck as ShieldCheck
} from '@lucide/angular';
import { IconComponent } from '../../../shared/ui/icon.component';
import { PendingRequirementsComponent } from '../../../shared/ui/pending-requirements.component';
import { formatMoney } from '../../../shared/utils/currency';
import type { Installment, LoanDetail } from '../models/loans.models';

@Component({
  selector: 'app-loan-summary',
  standalone: true,
  imports: [CommonModule, IconComponent, PendingRequirementsComponent],
  templateUrl: './loan-summary.component.html',
  styleUrl: './loan-summary.component.scss'
})
export class LoanSummaryComponent {
  @Input({ required: true }) loan!: LoanDetail;

  readonly icons = {
    AlertTriangle,
    CalendarDays,
    CheckCircle2,
    Clock3,
    HandCoins,
    Landmark,
    ShieldCheck
  };

  get progress(): number {
    return this.loan.totalPayable
      ? Math.min(100, this.loan.amountPaid / this.loan.totalPayable * 100)
      : 0;
  }

  get paidInstallments(): number {
    return this.loan.installments.filter((item) => item.status === 'PAID').length;
  }

  get nextInstallment(): Installment | undefined {
    return this.loan.installments.find((item) => item.status !== 'PAID');
  }

  get overdueInstallments(): Installment[] {
    return this.loan.installments.filter((item) => item.isOverdue);
  }

  get overdueAmount(): number {
    return this.overdueInstallments.reduce((sum, item) => sum + item.remainingAmount, 0);
  }

  get overdueDays(): number {
    if (!this.overdueInstallments.length) return 0;
    const oldest = this.overdueInstallments[0].dueDate.slice(0, 10);
    return Math.max(0, Math.floor(
      (Date.parse(`${this.loan.operationalDate}T00:00:00Z`) - Date.parse(`${oldest}T00:00:00Z`))
      / 86_400_000
    ));
  }

  money(value: number): string {
    return formatMoney(value, this.loan.currency);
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
}
