import { AccessibleDialogDirective } from '../../../shared/ui/accessible-dialog.directive';
import { MemberPickerComponent } from '../../security/components/member-picker.component';
import { CommonModule } from '@angular/common';
import { Component, EventEmitter, Input, Output } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { LucideX as X } from '@lucide/angular';
import { IconComponent } from '../../../shared/ui/icon.component';
import {
  CASH_LIMIT_AMOUNT_PATTERN,
  CASH_LIMIT_POLICY_OPERATIONS,
  CASH_LIMIT_SCOPES,
  cashLimitOperationLabel,
  cashLimitPolicyFormError,
  cashLimitScopeLabel,
  cashLimitScopeNeedsBranch,
  cashLimitScopeNeedsSubject,
  cashLimitScopeNeedsVault
} from '../domain/cash-page.logic';
import type { CashLimitPolicyForm } from '../domain/cash-page.types';
import type { BranchContextResponse } from '../../organization/models/organization.models';
import type { CashVault } from '../models/cash.models';

/**
 * Alta de una política de límite. Guardar no edita la versión vigente: la
 * retira y crea la siguiente, encadenada, conservando todo el historial.
 */
@Component({
  selector: 'app-cash-limit-policy-dialog',
  standalone: true,
  imports: [AccessibleDialogDirective, MemberPickerComponent, CommonModule, FormsModule, IconComponent],
  templateUrl: './cash-limit-policy-dialog.component.html',
  styleUrls: ['./cash-form-dialogs.scss']
})
export class CashLimitPolicyDialogComponent {
  @Input({ required: true }) draft!: CashLimitPolicyForm;
  @Input({ required: true }) branchContext: BranchContextResponse | null = null;
  @Input({ required: true }) vaults: readonly CashVault[] = [];
  @Input({ required: true }) saving = false;
  @Input() error = '';

  @Output() readonly dismissed = new EventEmitter<void>();
  @Output() readonly submitted = new EventEmitter<void>();

  readonly icons = { X };
  readonly scopes = CASH_LIMIT_SCOPES;
  readonly operations = CASH_LIMIT_POLICY_OPERATIONS;
  readonly amountPattern = CASH_LIMIT_AMOUNT_PATTERN;

  scopeLabel(scope: string): string {
    return cashLimitScopeLabel(scope);
  }

  operationLabel(operation: string): string {
    return cashLimitOperationLabel(operation);
  }

  get needsBranch(): boolean {
    return cashLimitScopeNeedsBranch(this.draft.scopeType);
  }

  get needsVault(): boolean {
    return cashLimitScopeNeedsVault(this.draft.scopeType);
  }

  get needsSubject(): boolean {
    return cashLimitScopeNeedsSubject(this.draft.scopeType);
  }

  get allowsCustodyCash(): boolean {
    return this.draft.scopeType !== 'CASHIER';
  }

  get branchVaults(): readonly CashVault[] {
    return this.vaults.filter((vault) => vault.branchId === this.draft.branchId);
  }

  /**
   * Al cambiar el alcance se limpian los identificadores que ese alcance no
   * admite, para no enviar una combinación que el backend rechazaría.
   */
  onScopeChange(): void {
    if (!this.needsBranch) this.draft.branchId = '';
    if (!this.needsVault) this.draft.vaultId = '';
    if (!this.needsSubject) this.draft.subjectUserId = '';
    if (!this.allowsCustodyCash) this.draft.maxCustodyCash = '';
  }

  onBranchChange(): void {
    this.draft.vaultId = '';
  }

  get validationError(): string {
    return cashLimitPolicyFormError(this.draft);
  }

  get canSubmit(): boolean {
    return !this.saving && !this.validationError;
  }
}
