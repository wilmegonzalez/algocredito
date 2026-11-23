import { AccessibleDialogDirective } from '../../../shared/ui/accessible-dialog.directive';
import { ApiErrorComponent } from '../../../shared/ui/api-error.component';
import { CommonModule } from '@angular/common';
import { Component, EventEmitter, Input, Output } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { LucideX as X } from '@lucide/angular';
import { IconComponent } from '../../../shared/ui/icon.component';
import { CashDenominationGridComponent } from './cash-denomination-grid.component';
import { CashCountSummaryComponent } from './cash-count-summary.component';
import type { CashDenominationEntry } from '../domain/cash-page.types';
import type { CashAudit } from '../models/cash.models';

/**
 * Declaración física del conteo. El esperado lo calcula el backend desde los
 * libros; aquí solo se declara lo contado. Una vez enviado, el resultado no
 * se edita para hacerlo coincidir.
 */
@Component({
  selector: 'app-cash-audit-count-dialog',
  standalone: true,
  imports: [AccessibleDialogDirective, ApiErrorComponent, CommonModule, FormsModule, IconComponent, CashDenominationGridComponent, CashCountSummaryComponent],
  templateUrl: './cash-audit-count-dialog.component.html',
  styleUrls: ['./cash-form-dialogs.scss']
})
export class CashAuditCountDialogComponent {
  @Input({ required: true }) audit!: CashAudit;
  @Input({ required: true }) entries: CashDenominationEntry[] = [];
  @Input({ required: true }) observations = '';
  @Input({ required: true }) saving = false;
  @Input() error = '';

  @Output() readonly observationsChange = new EventEmitter<string>();
  @Output() readonly dismissed = new EventEmitter<void>();
  @Output() readonly submitted = new EventEmitter<void>();

  readonly icons = { X };

  get canSubmit(): boolean {
    return !this.saving && this.entries.some((entry) => entry.quantity > 0);
  }
}
