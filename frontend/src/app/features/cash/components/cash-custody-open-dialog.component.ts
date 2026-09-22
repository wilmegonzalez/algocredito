import { Component, EventEmitter, Input, Output } from '@angular/core';
import { FormsModule, NgForm } from '@angular/forms';
import { LucideX as X } from '@lucide/angular';
import { AccessibleDialogDirective } from '../../../shared/ui/accessible-dialog.directive';
import { IconComponent } from '../../../shared/ui/icon.component';
import { CashDenominationGridComponent } from './cash-denomination-grid.component';
import { cashMoney } from '../domain/cash-page.logic';
import type { CashCustodyOpenForm } from '../domain/cash-page.types';
import type { CashCustodyPolicy, CashVault } from '../models/cash.models';

@Component({
  selector: 'app-cash-custody-open-dialog',
  standalone: true,
  imports: [
    FormsModule, IconComponent, AccessibleDialogDirective,
    CashDenominationGridComponent
  ],
  templateUrl: './cash-custody-open-dialog.component.html',
  styleUrl: './cash-form-dialogs.scss'
})
export class CashCustodyOpenDialogComponent {
  @Input({ required: true }) draft!: CashCustodyOpenForm;
  @Input() vault: CashVault | null = null;
  @Input() policy: CashCustodyPolicy | null = null;
  @Input({ required: true }) saving = false;
  @Input({ required: true }) error = '';
  @Output() readonly closed = new EventEmitter<void>();
  @Output() readonly submitted = new EventEmitter<NgForm>();
  readonly icons = { X };
  readonly money = cashMoney;

  get expectedAllocation(): number {
    if (!this.vault || !this.policy) return 0;
    return Number((this.vault.balance * Number(this.policy.officerAllocationPercent) / 100).toFixed(2));
  }
}
