import { Component, EventEmitter, Input, Output } from '@angular/core';
import { FormsModule, NgForm } from '@angular/forms';
import { LucideX as X } from '@lucide/angular';
import { AccessibleDialogDirective } from '../../../shared/ui/accessible-dialog.directive';
import { IconComponent } from '../../../shared/ui/icon.component';
import { cashMoney } from '../domain/cash-page.logic';
import type { CashDeliveryConfirmForm } from '../domain/cash-page.types';
import type { CashFundDeliveryDetail } from '../models/cash.models';
import { CashDenominationGridComponent } from './cash-denomination-grid.component';

@Component({
  selector: 'app-cash-delivery-confirm-dialog',
  standalone: true,
  imports: [FormsModule, IconComponent, AccessibleDialogDirective, CashDenominationGridComponent],
  templateUrl: './cash-delivery-confirm-dialog.component.html',
  styleUrl: './cash-form-dialogs.scss'
})
export class CashDeliveryConfirmDialogComponent {
  @Input({ required: true }) delivery!: CashFundDeliveryDetail;
  @Input({ required: true }) draft!: CashDeliveryConfirmForm;
  @Input({ required: true }) saving = false;
  @Input({ required: true }) error = '';
  @Output() readonly closed = new EventEmitter<void>();
  @Output() readonly submitted = new EventEmitter<NgForm>();
  @Output() readonly quantitiesChanged = new EventEmitter<void>();
  readonly icons = { X };
  readonly money = cashMoney;
}
