import { Component, EventEmitter, Input, OnChanges, Output, SimpleChanges } from '@angular/core';
import { FormsModule, NgForm } from '@angular/forms';
import { LucideX as X } from '@lucide/angular';
import { AccessibleDialogDirective } from '../../../shared/ui/accessible-dialog.directive';
import { IconComponent } from '../../../shared/ui/icon.component';
import type { BranchContextResponse } from '../../organization/models/organization.models';
import type { TeamMember } from '../../security/models/security.models';
import type { CashOfficerAssignForm } from '../domain/cash-page.types';
import type { CashVault } from '../models/cash.models';

@Component({
  selector: 'app-cash-officer-dialog',
  standalone: true,
  imports: [FormsModule, IconComponent, AccessibleDialogDirective],
  templateUrl: './cash-officer-dialog.component.html',
  styleUrl: './cash-form-dialogs.scss'
})
export class CashOfficerDialogComponent implements OnChanges {
  @Input({ required: true }) draft!: CashOfficerAssignForm;
  @Input({ required: true }) branchContext: BranchContextResponse | null = null;
  @Input({ required: true }) teamMembers: readonly TeamMember[] = [];
  @Input() vaults: readonly CashVault[] = [];
  @Input({ required: true }) saving = false;
  @Input({ required: true }) error = '';
  @Output() readonly closed = new EventEmitter<void>();
  @Output() readonly submitted = new EventEmitter<NgForm>();
  readonly icons = { X };

  ngOnChanges(changes: SimpleChanges): void {
    if ((changes['draft'] || changes['vaults']) && this.draft && !this.draft.currency) {
      this.applyVaultDefaultCurrency();
    }
  }

  onBranchChange(): void {
    this.applyVaultDefaultCurrency();
  }

  /**
   * La moneda sale de la sucursal. La bóveda existente sirve solo de respaldo
   * para sucursales creadas antes de que la moneda viviera en la sucursal.
   */
  private applyVaultDefaultCurrency(): void {
    if (this.branchCurrency) {
      this.draft.currency = this.branchCurrency;
      return;
    }
    const match = this.vaults.find((vault) => vault.branchId === this.draft.branchId);
    if (match) this.draft.currency = match.currency;
  }

  /** La moneda la define la sucursal seleccionada, nunca este formulario. */
  get branchCurrency(): string {
    const branch = (this.branchContext?.branches ?? [])
      .find((item) => item.id === this.draft.branchId);
    return branch?.currency ?? '';
  }
}
