import { AccessibleDialogDirective } from '../../../shared/ui/accessible-dialog.directive';
import { MemberPickerComponent } from '../../security/components/member-picker.component';
import { CommonModule } from '@angular/common';
import { REASON_MIN_LENGTH } from '../../../shared/utils/reason';
import { Component, EventEmitter, Input, Output } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { LucideX as X } from '@lucide/angular';
import { IconComponent } from '../../../shared/ui/icon.component';
import {
  CASH_TRANSFER_TYPES,
  cashTransferTypeLabel
} from '../domain/cash-page.logic';
import type { CashTransferRequestForm } from '../domain/cash-page.types';
import type { BranchContextResponse } from '../../organization/models/organization.models';
import type { CashRegister } from '../models/cash.models';

/**
 * Paso 1 del circuito: solicitud. El backend resuelve bóvedas, moneda y quién
 * puede participar; aquí solo se prepara el hecho.
 */
@Component({
  selector: 'app-cash-transfer-dialog',
  standalone: true,
  imports: [AccessibleDialogDirective, MemberPickerComponent, CommonModule, FormsModule, IconComponent],
  templateUrl: './cash-transfer-dialog.component.html',
  styleUrls: ['./cash-form-dialogs.scss']
})
export class CashTransferDialogComponent {
  @Input({ required: true }) draft!: CashTransferRequestForm;
  @Input({ required: true }) branchContext: BranchContextResponse | null = null;
  @Input({ required: true }) registers: readonly CashRegister[] = [];
  @Input({ required: true }) canAuthorizeExtraordinary = false;
  @Input({ required: true }) saving = false;
  @Input() error = '';

  @Output() readonly dismissed = new EventEmitter<void>();
  @Output() readonly submitted = new EventEmitter<void>();

  readonly icons = { X };
  readonly transferTypes = CASH_TRANSFER_TYPES;

  typeLabel(type: string): string {
    return cashTransferTypeLabel(type);
  }

  get needsSender(): boolean {
    return ['OFFICER_TO_CASHIER', 'CASHIER_TO_OFFICER', 'OFFICER_TO_VAULT', 'EXTRAORDINARY']
      .includes(this.draft.transferType);
  }

  get needsReceiver(): boolean {
    return ['VAULT_TO_OFFICER', 'OFFICER_TO_CASHIER', 'CASHIER_TO_OFFICER', 'EXTRAORDINARY']
      .includes(this.draft.transferType);
  }

  get needsRegister(): boolean {
    return ['OFFICER_TO_CASHIER', 'CASHIER_TO_OFFICER']
      .includes(this.draft.transferType);
  }

  get isBranchToBranch(): boolean {
    return this.draft.transferType === 'VAULT_TO_VAULT';
  }

  onTypeChange(): void {
    if (!this.needsSender) this.draft.senderUserId = '';
    if (!this.needsReceiver) this.draft.receiverUserId = '';
    if (!this.needsRegister) this.draft.cashRegisterId = '';
    if (!this.isBranchToBranch) {
      this.draft.destinationBranchId = this.draft.sourceBranchId;
    }
    if (this.draft.transferType === 'EXTRAORDINARY') {
      this.draft.isExtraordinary = true;
    }
  }

  onSourceBranchChange(): void {
    if (!this.isBranchToBranch) {
      this.draft.destinationBranchId = this.draft.sourceBranchId;
    }
  }

  get validationError(): string {
    if (!this.draft.sourceBranchId) return 'Selecciona la sucursal de origen.';
    if (!this.draft.destinationBranchId) return 'Selecciona la sucursal de destino.';
    if (this.isBranchToBranch
      && this.draft.sourceBranchId === this.draft.destinationBranchId) {
      return 'Un traslado entre bóvedas exige sucursales distintas.';
    }
    if (this.needsSender && !this.draft.senderUserId) {
      return 'Indica quién entrega el efectivo.';
    }
    if (this.needsReceiver && !this.draft.receiverUserId) {
      return 'Indica quién recibe el efectivo.';
    }
    if (this.needsRegister && !this.draft.cashRegisterId) {
      return 'Indica la caja involucrada.';
    }
    if (!(this.draft.amount > 0)) return 'Indica un monto mayor que cero.';
    if (this.draft.reason.trim().length < REASON_MIN_LENGTH) {
      return `Explica el motivo con al menos ${REASON_MIN_LENGTH} caracteres.`;
    }
    if (this.draft.isExtraordinary
      && this.draft.extraordinaryReason.trim().length < REASON_MIN_LENGTH) {
      return 'Explica por qué esta transferencia es extraordinaria.';
    }
    if (this.draft.isExtraordinary && !this.canAuthorizeExtraordinary) {
      return 'No tienes permiso para autorizar una transferencia extraordinaria.';
    }
    return '';
  }

  get canSubmit(): boolean {
    return !this.saving && !this.validationError;
  }
}
