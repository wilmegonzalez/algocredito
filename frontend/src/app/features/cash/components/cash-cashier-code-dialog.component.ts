import { Component, EventEmitter, Input, Output } from '@angular/core';
import { FormsModule, NgForm } from '@angular/forms';
import { LucideX as X } from '@lucide/angular';
import { AccessibleDialogDirective } from '../../../shared/ui/accessible-dialog.directive';
import { IconComponent } from '../../../shared/ui/icon.component';
import type { CashCashierCodeForm } from '../domain/cash-page.types';

/**
 * Cambia el código administrativo de un cajero. El código identifica a la
 * persona; los números de ingreso (CJ) y egreso (EG) son series de la
 * empresa y se configuran en Numeraciones y secuencias.
 */
@Component({
  selector: 'app-cash-cashier-code-dialog',
  standalone: true,
  imports: [FormsModule, IconComponent, AccessibleDialogDirective],
  templateUrl: './cash-cashier-code-dialog.component.html',
  styleUrl: './cash-form-dialogs.scss'
})
export class CashCashierCodeDialogComponent {
  @Input({ required: true }) draft!: CashCashierCodeForm;
  @Input() cashierName = '';
  @Input() currentCode: string | null = null;
  @Input({ required: true }) saving = false;
  @Input({ required: true }) error = '';
  @Output() readonly closed = new EventEmitter<void>();
  @Output() readonly submitted = new EventEmitter<NgForm>();
  readonly icons = { X };

  get unchanged(): boolean {
    return this.draft.code.trim().toUpperCase() === (this.currentCode ?? '');
  }
}
