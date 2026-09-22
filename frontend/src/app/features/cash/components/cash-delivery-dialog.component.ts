import { Component, EventEmitter, Input, Output } from '@angular/core';
import { FormsModule, NgForm } from '@angular/forms';
import { LucideX as X } from '@lucide/angular';
import { AccessibleDialogDirective } from '../../../shared/ui/accessible-dialog.directive';
import { IconComponent } from '../../../shared/ui/icon.component';
import type { CashDeliveryForm } from '../domain/cash-page.types';
import { CashDenominationGridComponent } from './cash-denomination-grid.component';

@Component({
  selector: 'app-cash-delivery-dialog',
  standalone: true,
  imports: [FormsModule, IconComponent, AccessibleDialogDirective, CashDenominationGridComponent],
  templateUrl: './cash-delivery-dialog.component.html',
  styleUrl: './cash-form-dialogs.scss'
})
export class CashDeliveryDialogComponent {
  @Input({ required: true }) draft!: CashDeliveryForm;
  @Input() currency = '';
  @Input() cashierName = '';
  @Input() registerName = '';
  @Input({ required: true }) saving = false;
  @Input({ required: true }) error = '';
  @Output() readonly closed = new EventEmitter<void>();
  @Output() readonly submitted = new EventEmitter<NgForm>();
  @Output() readonly quantitiesChanged = new EventEmitter<void>();
  readonly icons = { X };
}
