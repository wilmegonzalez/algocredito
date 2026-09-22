import { Component, EventEmitter, Input, Output } from '@angular/core';
import { FormsModule, NgForm } from '@angular/forms';
import { LucideX as X } from '@lucide/angular';
import { AccessibleDialogDirective } from '../../../shared/ui/accessible-dialog.directive';
import { IconComponent } from '../../../shared/ui/icon.component';
import type {
  CashPaymentMethodForm,
  CashSettingsForm
} from '../domain/cash-page.types';

@Component({
  selector: 'app-cash-settings-dialog',
  standalone: true,
  imports: [FormsModule, IconComponent, AccessibleDialogDirective],
  templateUrl: './cash-settings-dialog.component.html',
  styleUrl: './cash-form-dialogs.scss'
})
export class CashSettingsDialogComponent {
  @Input({ required: true }) draft!: CashSettingsForm;
  @Input({ required: true }) paymentMethods: CashPaymentMethodForm[] = [];
  @Input({ required: true }) reason = '';
  @Input({ required: true }) saving = false;
  @Input({ required: true }) error = '';
  @Output() readonly reasonChange = new EventEmitter<string>();
  @Output() readonly closed = new EventEmitter<void>();
  @Output() readonly submitted = new EventEmitter<NgForm>();
  readonly icons = { X };
}
