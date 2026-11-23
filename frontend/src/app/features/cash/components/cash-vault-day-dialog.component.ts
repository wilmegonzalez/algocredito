import { CashCountSummaryComponent } from './cash-count-summary.component';
import { Component, EventEmitter, Input, Output } from '@angular/core';
import { FormsModule, NgForm } from '@angular/forms';
import { LucideX as X } from '@lucide/angular';
import { AccessibleDialogDirective } from '../../../shared/ui/accessible-dialog.directive';
import { IconComponent } from '../../../shared/ui/icon.component';
import { NOTES_MIN_LENGTH } from '../../../shared/utils/reason';
import { cashMoney } from '../domain/cash-page.logic';
import type { CashVaultDayForm } from '../domain/cash-page.types';
import type { CashVaultDayDetail } from '../models/cash.models';

/**
 * Conteo a ciegas de la bóveda, al abrir y al cerrar el día.
 *
 * A propósito no muestra ni el saldo del libro ni las cantidades esperadas:
 * un conteo en el que quien cuenta conoce el resultado no comprueba nada. El
 * servidor calcula lo esperado, compara y abre el expediente si hace falta;
 * aquí solo se declara lo que se ve sobre la mesa.
 */
@Component({
  selector: 'app-cash-vault-day-dialog',
  standalone: true,
  imports: [CashCountSummaryComponent, FormsModule, IconComponent, AccessibleDialogDirective],
  templateUrl: './cash-vault-day-dialog.component.html',
  styleUrl: './cash-form-dialogs.scss'
})
export class CashVaultDayDialogComponent {
  readonly notesMin = NOTES_MIN_LENGTH;
  @Input({ required: true }) draft!: CashVaultDayForm;
  @Input({ required: true }) mode: 'OPEN' | 'CLOSE' = 'OPEN';
  @Input() detail: CashVaultDayDetail | null = null;
  @Input({ required: true }) saving = false;
  @Input({ required: true }) error = '';
  @Output() readonly closed = new EventEmitter<void>();
  @Output() readonly submitted = new EventEmitter<NgForm>();
  readonly icons = { X };

  get title(): string {
    return this.mode === 'OPEN' ? 'Abrir el día de la bóveda' : 'Cerrar el día de la bóveda';
  }

  get shortNote(): boolean {
    const length = this.draft.notes.trim().length;
    return length > 0 && length < this.notesMin;
  }

  /** Suma de lo contado. Es lo único que esta pantalla puede saber. */
  get declaredTotal(): number {
    return Number(this.draft.lines.reduce(
      (total, line) => total + line.faceValue * (line.declaredQuantity || 0), 0
    ).toFixed(2));
  }

  money(value: number): string {
    return cashMoney(value, this.draft.currency);
  }
}
