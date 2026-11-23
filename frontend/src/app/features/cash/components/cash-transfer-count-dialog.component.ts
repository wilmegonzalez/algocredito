import { AccessibleDialogDirective } from '../../../shared/ui/accessible-dialog.directive';
import { ApiErrorComponent } from '../../../shared/ui/api-error.component';
import { roundMoney } from '../../../shared/format/number-format';
import { MoneyAmountPipe } from '../../../shared/format/format.pipes';
import { CommonModule } from '@angular/common';
import { Component, EventEmitter, Input, Output } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { LucideX as X } from '@lucide/angular';
import { IconComponent } from '../../../shared/ui/icon.component';
import { CashDenominationGridComponent } from './cash-denomination-grid.component';
import type { CashDenominationEntry } from '../domain/cash-page.types';
import type { CashTransfer } from '../models/cash.models';

/**
 * Conteo físico de la transferencia. Despachar declara lo que sale; recibir
 * declara lo que se contó. El backend compara ambas listas y solo da el
 * dinero por disponible si coinciden exactamente.
 */
@Component({
  selector: 'app-cash-transfer-count-dialog',
  standalone: true,
  imports: [AccessibleDialogDirective, ApiErrorComponent,  MoneyAmountPipe,CommonModule, FormsModule, IconComponent, CashDenominationGridComponent],
  templateUrl: './cash-transfer-count-dialog.component.html',
  styleUrls: ['./cash-form-dialogs.scss']
})
export class CashTransferCountDialogComponent {
  @Input({ required: true }) transfer!: CashTransfer;
  @Input({ required: true }) mode: 'DISPATCH' | 'RECEIVE' = 'DISPATCH';
  @Input({ required: true }) entries: CashDenominationEntry[] = [];
  @Input({ required: true }) saving = false;
  @Input() error = '';

  @Output() readonly dismissed = new EventEmitter<void>();
  @Output() readonly submitted = new EventEmitter<void>();

  readonly icons = { X };

  get countedTotal(): number {
    // Se suma primero y se redondea una vez: redondear cada denominación
    // acumularía el error en vez de quitarlo.
    return roundMoney(this.entries.reduce(
      (total, entry) => total + entry.quantity * Number(entry.faceValue), 0
    ));
  }

  get expectedTotal(): number {
    return Number(this.transfer.amount);
  }

  get difference(): number {
    // Restar dos importes de dos decimales daba `0.05000000000006821`.
    return roundMoney(this.countedTotal - this.expectedTotal);
  }

  get canSubmit(): boolean {
    return !this.saving && this.entries.some((entry) => entry.quantity > 0);
  }
}
