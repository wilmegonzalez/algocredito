import { AccessibleDialogDirective } from '../../../shared/ui/accessible-dialog.directive';
import { CashCountSummaryComponent } from './cash-count-summary.component';
import { CommonModule } from '@angular/common';
import { NOTES_MIN_LENGTH } from '../../../shared/utils/reason';
import { Component, EventEmitter, Input, Output } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { LucideX as X } from '@lucide/angular';
import { IconComponent } from '../../../shared/ui/icon.component';
import type { CashAuditResolutionForm } from '../domain/cash-page.types';
import type { CashAudit } from '../models/cash.models';

/**
 * Resolución del arqueo. Con diferencia distinta de cero, el backend la envía
 * al flujo de sobrantes y faltantes y nunca la cierra como aprobada.
 */
@Component({
  selector: 'app-cash-audit-resolution-dialog',
  standalone: true,
  imports: [AccessibleDialogDirective, CashCountSummaryComponent, CommonModule, FormsModule, IconComponent],
  templateUrl: './cash-audit-resolution-dialog.component.html',
  styleUrls: ['./cash-form-dialogs.scss']
})
export class CashAuditResolutionDialogComponent {
  readonly notesMin = NOTES_MIN_LENGTH;
  @Input({ required: true }) audit!: CashAudit;
  @Input({ required: true }) draft!: CashAuditResolutionForm;
  @Input({ required: true }) saving = false;
  @Input({ required: true }) mfaEnabled = false;
  @Input() error = '';

  @Output() readonly dismissed = new EventEmitter<void>();
  @Output() readonly submitted = new EventEmitter<void>();

  readonly icons = { X };

  get hasDifference(): boolean {
    const difference = Number(this.audit.differenceAmount ?? '0');
    return difference !== 0;
  }

  get validationError(): string {
    if (this.draft.resolutionNotes.trim().length < NOTES_MIN_LENGTH) {
      return `Explica la resolución con al menos ${NOTES_MIN_LENGTH} caracteres.`;
    }
    if (this.hasDifference && this.draft.result === 'APPROVED') {
      return 'Un arqueo con diferencia no puede cerrarse como aprobado.';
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
