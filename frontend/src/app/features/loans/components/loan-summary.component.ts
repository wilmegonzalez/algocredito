import { CommonModule } from '@angular/common';
import { Component, Input } from '@angular/core';
import {
  LucideCheckCircle2 as CheckCircle2,
  LucideCircleDashed as CircleDashed
} from '@lucide/angular';
import { IconComponent } from '../../../shared/ui/icon.component';
import { PendingRequirementsComponent } from '../../../shared/ui/pending-requirements.component';
import { formatMoney } from '../../../shared/utils/currency';
import { frequencyLabel } from '../../../shared/utils/ui-language';
import type { LoanDetail } from '../models/loans.models';

/**
 * Pestaña «Resumen» del expediente: requisitos de desembolso (mientras falte desembolsar) y condiciones pactadas.
 * Las cifras de saldo, cuotas y mora viven en la franja de resumen, una sola vez: antes había dos franjas con
 * saldos calculados distinto en la misma pantalla.
 */
@Component({
  selector: 'app-loan-summary',
  standalone: true,
  imports: [CommonModule, IconComponent, PendingRequirementsComponent],
  templateUrl: './loan-summary.component.html',
  styleUrl: './loan-summary.component.scss'
})
export class LoanSummaryComponent {
  @Input({ required: true }) loan!: LoanDetail;

  readonly icons = { CheckCircle2, CircleDashed };

  money(value: number): string {
    return formatMoney(value, this.loan.currency);
  }

  frequencyLabel(value: string): string {
    return frequencyLabel(value);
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
