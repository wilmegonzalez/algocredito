import { Component, EventEmitter, Input, Output } from '@angular/core';
import { FormsModule, NgForm } from '@angular/forms';
import { LucideX as X } from '@lucide/angular';
import { AccessibleDialogDirective } from '../../../shared/ui/accessible-dialog.directive';
import { IconComponent } from '../../../shared/ui/icon.component';
import { assignableRegisters } from '../domain/cash-page.logic';
import type { CashCashierAssignment, CashRegister } from '../models/cash.models';
import type { CashCashierTransferForm } from '../domain/cash-page.types';

/**
 * Cambio de caja de un cajero, dentro de su sucursal.
 *
 * La caja actual se muestra siempre para que el cambio se lea como lo que es:
 * de dónde sale y a dónde va. El backend lo hace en una sola transacción y
 * exige antes jornada cerrada, cuadre hecho y efectivo en cero.
 *
 * Cambiar de sucursal no se hace aquí: quien supervisa una sucursal no
 * mueve personal a otra. La pantalla explica el camino en dos pasos.
 */
@Component({
  selector: 'app-cash-cashier-transfer-dialog',
  standalone: true,
  imports: [FormsModule, IconComponent, AccessibleDialogDirective],
  templateUrl: './cash-cashier-transfer-dialog.component.html',
  styleUrl: './cash-form-dialogs.scss'
})
export class CashCashierTransferDialogComponent {
  @Input({ required: true }) draft!: CashCashierTransferForm;
  @Input({ required: true }) assignment!: CashCashierAssignment | null;
  @Input() registers: readonly CashRegister[] = [];
  @Input({ required: true }) saving = false;
  @Input({ required: true }) error = '';
  @Output() readonly closed = new EventEmitter<void>();
  @Output() readonly submitted = new EventEmitter<NgForm>();
  readonly icons = { X };

  /**
   * Cajas de destino: activas, de **su misma sucursal** y distintas de la
   * actual. Ofrecer la de origen o una de otra sucursal solo produciría un
   * error del backend.
   */
  get registerChoices(): CashRegister[] {
    return assignableRegisters(this.registers, this.assignment?.branchId ?? '')
      .filter((register) => register.id !== this.assignment?.cashRegisterId);
  }
}
