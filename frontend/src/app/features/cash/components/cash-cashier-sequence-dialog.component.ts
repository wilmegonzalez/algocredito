import { Component, EventEmitter, Input, Output } from '@angular/core';
import { FormsModule, NgForm } from '@angular/forms';
import { LucideX as X } from '@lucide/angular';
import { AccessibleDialogDirective } from '../../../shared/ui/accessible-dialog.directive';
import { IconComponent } from '../../../shared/ui/icon.component';
import type { CashCashierSequenceForm } from '../domain/cash-page.types';

@Component({
  selector: 'app-cash-cashier-sequence-dialog',
  standalone: true,
  imports: [FormsModule, IconComponent, AccessibleDialogDirective],
  templateUrl: './cash-cashier-sequence-dialog.component.html',
  styleUrl: './cash-form-dialogs.scss'
})
export class CashCashierSequenceDialogComponent {
  @Input({ required: true }) draft!: CashCashierSequenceForm;
  @Input() cashierName = '';
  @Input() incomePrefix = '';
  @Input() incomeNextValue: number | null = null;
  @Input() egressPrefix = '';
  @Input() egressNextValue: number | null = null;
  @Input({ required: true }) saving = false;
  @Input({ required: true }) error = '';
  @Output() readonly closed = new EventEmitter<void>();
  @Output() readonly submitted = new EventEmitter<NgForm>();
  readonly icons = { X };

  onKindChange(): void {
    this.draft.prefix = this.draft.kind === 'EGRESS' ? this.egressPrefix : this.incomePrefix;
  }
}
