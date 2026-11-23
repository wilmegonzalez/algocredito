import { AccessibleDialogDirective } from '../../../shared/ui/accessible-dialog.directive';
import { MemberPickerComponent } from '../../security/components/member-picker.component';
import { CommonModule } from '@angular/common';
import { Component, EventEmitter, Input, Output } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { LucideX as X } from '@lucide/angular';
import { IconComponent } from '../../../shared/ui/icon.component';
import { CASH_AUDIT_TYPES, cashAuditTypeLabel } from '../domain/cash-page.logic';
import type { CashAuditRequestForm } from '../domain/cash-page.types';
import type { BranchContextResponse } from '../../organization/models/organization.models';
import type { CashRegister } from '../models/cash.models';

/**
 * Inicia un arqueo sorpresa. La hora la fija el backend y el bloqueo empieza
 * en ese instante. Exige reautenticación del supervisor porque congela una
 * caja o bóveda en producción.
 */
@Component({
  selector: 'app-cash-audit-dialog',
  standalone: true,
  imports: [AccessibleDialogDirective, MemberPickerComponent, CommonModule, FormsModule, IconComponent],
  templateUrl: './cash-audit-dialog.component.html',
  styleUrls: ['./cash-form-dialogs.scss']
})
export class CashAuditDialogComponent {
  @Input({ required: true }) draft!: CashAuditRequestForm;
  @Input({ required: true }) branchContext: BranchContextResponse | null = null;
  @Input({ required: true }) registers: readonly CashRegister[] = [];
  @Input({ required: true }) saving = false;
  @Input({ required: true }) mfaEnabled = false;
  @Input() error = '';

  @Output() readonly dismissed = new EventEmitter<void>();
  @Output() readonly submitted = new EventEmitter<void>();

  readonly icons = { X };
  readonly auditTypes = CASH_AUDIT_TYPES;

  typeLabel(type: string): string {
    return cashAuditTypeLabel(type);
  }

  get needsRegister(): boolean {
    return this.draft.auditType === 'CASHIER';
  }

  get needsCustodian(): boolean {
    return this.draft.auditType === 'OFFICER';
  }

  onTypeChange(): void {
    if (!this.needsRegister) this.draft.cashRegisterId = '';
    if (!this.needsCustodian) this.draft.custodianUserId = '';
  }

  get validationError(): string {
    if (!this.draft.branchId) return 'Selecciona la sucursal.';
    if (this.needsRegister && !this.draft.cashRegisterId) {
      return 'Selecciona la caja que se arqueará.';
    }
    if (this.needsCustodian && !this.draft.custodianUserId) {
      return 'Selecciona el oficial de caja que se arqueará.';
    }
    if (!this.draft.password) return 'Confirma tu contraseña.';
    if (this.mfaEnabled && !/^\d{6}$/.test(this.draft.totpCode.trim())) {
      return 'Indica tu código de verificación de 6 dígitos.';
    }
    return '';
  }

  get canSubmit(): boolean {
    return !this.saving && !this.validationError;
  }
}
