import { Component, EventEmitter, Input, Output } from '@angular/core';
import { FormsModule, NgForm } from '@angular/forms';
import { LucideX as X } from '@lucide/angular';
import { AccessibleDialogDirective } from '../../../shared/ui/accessible-dialog.directive';
import { IconComponent } from '../../../shared/ui/icon.component';
import type { BranchContextResponse } from '../../organization/models/organization.models';
import type { CashRegisterForm } from '../domain/cash-page.types';

@Component({
  selector: 'app-cash-register-dialog',
  standalone: true,
  imports: [FormsModule, IconComponent, AccessibleDialogDirective],
  templateUrl: './cash-register-dialog.component.html',
  styleUrl: './cash-form-dialogs.scss'
})
export class CashRegisterDialogComponent {
  @Input({ required: true }) draft!: CashRegisterForm;
  @Input({ required: true }) branchContext!: BranchContextResponse;
  @Input({ required: true }) saving = false;
  @Input({ required: true }) error = '';
  @Output() readonly closed = new EventEmitter<void>();
  @Output() readonly submitted = new EventEmitter<NgForm>();
  readonly icons = { X };

  /** Editar cuando el borrador ya trae la caja a la que pertenece. */
  get editing(): boolean {
    return Boolean(this.draft?.registerId);
  }
}
