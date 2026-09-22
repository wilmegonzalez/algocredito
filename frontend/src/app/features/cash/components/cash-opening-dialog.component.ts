import { Component, EventEmitter, Input, Output } from '@angular/core';
import { FormsModule, NgForm } from '@angular/forms';
import { LucideX as X } from '@lucide/angular';
import { AccessibleDialogDirective } from '../../../shared/ui/accessible-dialog.directive';
import { IconComponent } from '../../../shared/ui/icon.component';
import type { CashOpeningForm } from '../domain/cash-page.types';
import type { CashCashierAssignment, CashRegister } from '../models/cash.models';

@Component({
  selector: 'app-cash-opening-dialog',
  standalone: true,
  imports: [FormsModule, IconComponent, AccessibleDialogDirective],
  templateUrl: './cash-opening-dialog.component.html',
  styleUrl: './cash-form-dialogs.scss'
})
export class CashOpeningDialogComponent {
  @Input({ required: true }) opening!: CashOpeningForm;
  /**
   * La jornada se abre en una sucursal. Las cajas siguen existiendo como
   * entidad técnica, pero no se eligen aquí.
   */
  @Input({ required: true }) branches: readonly {
    id: string; name: string; currency: string;
  }[] = [];
  @Input() fundingForCashierName = '';
  @Input({ required: true }) cashiers: readonly CashCashierAssignment[] = [];
  @Input({ required: true }) registers: readonly CashRegister[] = [];
  @Input({ required: true }) canFund = false;
  @Input({ required: true }) saving = false;
  @Input({ required: true }) error = '';
  @Output() readonly closed = new EventEmitter<void>();
  @Output() readonly submitted = new EventEmitter<NgForm>();
  @Output() readonly fundingRequested = new EventEmitter<CashCashierAssignment>();
  readonly icons = { X };

  get assignedCashier(): CashCashierAssignment | null {
    const register = this.registers.find((item) =>
      item.branchId === this.opening.branchId
      && item.isDefault
      && item.status === 'ACTIVE'
    );
    if (!register) return null;
    return this.cashiers.find((cashier) =>
      cashier.cashRegisterId === register.id && cashier.status === 'ACTIVE'
    ) ?? null;
  }

  submit(form: NgForm): void {
    const cashier = this.assignedCashier;
    if (cashier) {
      if (this.canFund) this.fundingRequested.emit(cashier);
      return;
    }
    this.submitted.emit(form);
  }
}
