import { ApiErrorComponent } from '../../../shared/ui/api-error.component';
import { roundMoney } from '../../../shared/format/number-format';
import { CommonModule } from '@angular/common';
import { Component, EventEmitter, Input, Output } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { LucideX as X } from '@lucide/angular';
import { IconComponent } from '../../../shared/ui/icon.component';
import { CashDenominationGridComponent } from './cash-denomination-grid.component';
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
  imports: [ApiErrorComponent, CommonModule, FormsModule, IconComponent, CashDenominationGridComponent],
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

  get countedTotal(): number {
    // Se suma primero y se redondea una vez: redondear cada denominación
    // acumularía el error en vez de quitarlo.
    return roundMoney(this.entries.reduce(
      (total, entry) => total + entry.quantity * Number(entry.faceValue), 0
    ));
  }

  get canSubmit(): boolean {
    return !this.saving && this.entries.some((entry) => entry.quantity > 0);
  }
}
