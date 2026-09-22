import { ApiErrorComponent } from '../../../shared/ui/api-error.component';
import { AppDatePipe } from '../../../shared/format/format.pipes';
import { CommonModule } from '@angular/common';
import {
  REASON_MIN_LENGTH,
  reasonTooShortMessage
} from '../../../shared/utils/reason';
import { Component, EventEmitter, Input, Output } from '@angular/core';
import { FormsModule, NgForm } from '@angular/forms';
import { LucideX as X } from '@lucide/angular';
import { AccessibleDialogDirective } from '../../../shared/ui/accessible-dialog.directive';
import { IconComponent } from '../../../shared/ui/icon.component';
import { formatMoney } from '../../../shared/utils/currency';
import type { Payment } from '../models/payments.models';

@Component({
  selector: 'app-payment-void-dialog',
  standalone: true,
  imports: [ApiErrorComponent, AppDatePipe, CommonModule, FormsModule, IconComponent, AccessibleDialogDirective],
  templateUrl: './payment-void-dialog.component.html',
  styleUrl: './payment-void-dialog.component.scss'
})
export class PaymentVoidDialogComponent {
  readonly reasonMin = REASON_MIN_LENGTH;
  /* El mensaje sale de la misma constante que la validación: cuando decían
     números distintos, la pantalla pedía cinco y el campo aceptaba tres. */
  readonly reasonTooShort = reasonTooShortMessage();
  @Input({ required: true }) payment!: Payment;
  @Input({ required: true }) reason = '';
  @Input({ required: true }) error = '';
  @Input({ required: true }) saving = false;

  @Output() readonly reasonChange = new EventEmitter<string>();
  @Output() readonly closed = new EventEmitter<void>();
  @Output() readonly confirmed = new EventEmitter<NgForm>();

  readonly icons = { X };

  money(value: number, currency: string): string {
    return formatMoney(value, currency);
  }

  backdrop(event: MouseEvent): void {
    if ((event.target as HTMLElement).classList.contains('modal-backdrop')) {
      this.closed.emit();
    }
  }
}
