import { Component, EventEmitter, Input, Output } from '@angular/core';
import { FormsModule, NgForm } from '@angular/forms';
import { LucideX as X } from '@lucide/angular';
import { AccessibleDialogDirective } from '../../../shared/ui/accessible-dialog.directive';
import { IconComponent } from '../../../shared/ui/icon.component';
import { CashDenominationGridComponent } from './cash-denomination-grid.component';
import type { CashVaultFundForm } from '../domain/cash-page.types';

@Component({
  selector: 'app-cash-vault-fund-dialog',
  standalone: true,
  imports: [
    FormsModule, IconComponent, AccessibleDialogDirective,
    CashDenominationGridComponent
  ],
  templateUrl: './cash-vault-fund-dialog.component.html',
  styleUrl: './cash-form-dialogs.scss'
})
export class CashVaultFundDialogComponent {
  @Input({ required: true }) draft!: CashVaultFundForm;
  @Input({ required: true }) mode: 'FUND' | 'WITHDRAW' = 'FUND';
  @Input({ required: true }) saving = false;
  @Input({ required: true }) error = '';
  @Output() readonly closed = new EventEmitter<void>();
  @Output() readonly submitted = new EventEmitter<NgForm>();
  readonly icons = { X };

  get title(): string {
    return this.mode === 'FUND' ? 'Fondear bóveda' : 'Retirar de bóveda';
  }
}
