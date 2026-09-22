import { CommonModule } from '@angular/common';
import { Component, EventEmitter, Input, Output } from '@angular/core';
import { FormsModule, NgForm } from '@angular/forms';
import { LucideX as X } from '@lucide/angular';
import { AccessibleDialogDirective } from '../../../shared/ui/accessible-dialog.directive';
import { IconComponent } from '../../../shared/ui/icon.component';
import type { CashMovementForm } from '../domain/cash-page.types';
import { denominationLinesTotal } from '../domain/cash-page.types';
import { CashDenominationGridComponent } from './cash-denomination-grid.component';

@Component({
  selector: 'app-cash-movement-dialog',
  standalone: true,
  imports: [
    CommonModule,
    FormsModule,
    IconComponent,
    AccessibleDialogDirective,
    CashDenominationGridComponent
  ],
  templateUrl: './cash-movement-dialog.component.html',
  styleUrl: './cash-form-dialogs.scss'
})
export class CashMovementDialogComponent {
  @Input({ required: true }) draft!: CashMovementForm;
  @Input({ required: true }) saving = false;
  @Input({ required: true }) uploading = false;
  @Input({ required: true }) error = '';
  @Input({ required: true }) cashRegisterName = '';
  @Input({ required: true }) currency = '';
  @Output() readonly closed = new EventEmitter<void>();
  @Output() readonly submitted = new EventEmitter<NgForm>();
  @Output() readonly evidenceSelected = new EventEmitter<Event>();
  readonly icons = { X };

  syncAmountFromDenominations(): void {
    this.draft.amount = denominationLinesTotal(this.draft.denominationLines);
  }
}
