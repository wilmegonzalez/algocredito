import { AccessibleDialogDirective } from '../../../shared/ui/accessible-dialog.directive';
import { CommonModule } from '@angular/common';
import { REASON_MIN_LENGTH } from '../../../shared/utils/reason';
import { Component, EventEmitter, Input, Output } from '@angular/core';
import { FormsModule } from '@angular/forms';
import {
  LucideShieldAlert as ShieldAlert,
  LucideX as X
} from '@lucide/angular';
import { IconComponent } from '../../../shared/ui/icon.component';
import {
  cashLimitKindLabel,
  cashLimitMoney,
  cashLimitOperationLabel
} from '../domain/cash-page.logic';
import type {
  CashLimitExceptionDecisionForm,
  CashLimitExceptionRequestForm
} from '../domain/cash-page.types';
import type { CashLimitExceptionRequest } from '../models/cash.models';

/**
 * Un único diálogo para los dos extremos del flujo:
 *
 * - `request`: la operación quedó bloqueada por un tope. Muestra límite
 *   configurado, monto solicitado y diferencia, y pide el motivo. La operación
 *   no se aprueba aquí: queda pendiente de que otro usuario la autorice.
 * - `decision`: quien autoriza aprueba o rechaza, con motivo y
 *   reautenticación. La contraseña vive solo en memoria mientras el diálogo
 *   está abierto y se limpia al enviarse.
 */
@Component({
  selector: 'app-cash-limit-exception-dialog',
  standalone: true,
  imports: [AccessibleDialogDirective, CommonModule, FormsModule, IconComponent],
  templateUrl: './cash-limit-exception-dialog.component.html',
  styleUrls: ['./cash-form-dialogs.scss']
})
export class CashLimitExceptionDialogComponent {
  @Input({ required: true }) mode: 'request' | 'decision' = 'request';
  @Input() requestDraft: CashLimitExceptionRequestForm | null = null;
  @Input() decisionDraft: CashLimitExceptionDecisionForm | null = null;
  @Input() pendingRequest: CashLimitExceptionRequest | null = null;
  @Input({ required: true }) saving = false;
  @Input({ required: true }) mfaEnabled = false;
  @Input() error = '';

  @Output() readonly dismissed = new EventEmitter<void>();
  @Output() readonly submitted = new EventEmitter<void>();

  readonly icons = { ShieldAlert, X };

  kindLabel(kind: string): string {
    return cashLimitKindLabel(kind);
  }

  operationLabel(operation: string): string {
    return cashLimitOperationLabel(operation);
  }

  money(value: string | null | undefined, currency: string): string {
    return cashLimitMoney(value, currency);
  }

  get currency(): string {
    return this.mode === 'request'
      ? this.requestDraft?.currency ?? ''
      : this.pendingRequest?.currency ?? '';
  }

  get limitAmount(): string {
    return this.mode === 'request'
      ? this.requestDraft?.limitAmount ?? ''
      : this.pendingRequest?.limitAmount ?? '';
  }

  get requestedAmount(): string {
    return this.mode === 'request'
      ? this.requestDraft?.requestedAmount ?? ''
      : this.pendingRequest?.requestedAmount ?? '';
  }

  get differenceAmount(): string {
    return this.mode === 'request'
      ? this.requestDraft?.differenceAmount ?? ''
      : this.pendingRequest?.differenceAmount ?? '';
  }

  get operationType(): string {
    return this.mode === 'request'
      ? this.requestDraft?.operationType ?? ''
      : this.pendingRequest?.operationType ?? '';
  }

  get limitKind(): string {
    return this.mode === 'request'
      ? this.requestDraft?.limitKind ?? ''
      : this.pendingRequest?.limitKind ?? '';
  }

  get canSubmit(): boolean {
    if (this.saving) return false;
    if (this.mode === 'request') {
      return (this.requestDraft?.reason.trim().length ?? 0) >= 5;
    }
    const draft = this.decisionDraft;
    if (!draft) return false;
    if (draft.reason.trim().length < REASON_MIN_LENGTH) return false;
    if (!draft.password) return false;
    return !this.mfaEnabled || /^\d{6}$/.test(draft.totpCode.trim());
  }
}
