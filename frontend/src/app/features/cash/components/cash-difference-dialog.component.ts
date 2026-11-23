import { AccessibleDialogDirective } from '../../../shared/ui/accessible-dialog.directive';
import { LabelPipe } from '../../../shared/format/format.pipes';
import { MoneyPipe } from '../../../shared/format/format.pipes';
import { CommonModule } from '@angular/common';
import { NOTES_MIN_LENGTH, REASON_MIN_LENGTH } from '../../../shared/utils/reason';
import { Component, EventEmitter, Input, Output } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { LucideX as X } from '@lucide/angular';
import { IconComponent } from '../../../shared/ui/icon.component';
import {
  cashDifferenceOriginLabel,
  cashDifferenceStatusLabel
} from '../domain/cash-page.logic';
import type {
  CashDifference,
  CashDifferenceClassification
} from '../models/cash.models';

export type CashDifferenceDialogMode = 'EXPLAIN' | 'DECIDE' | 'CLOSE';

/**
 * Un solo diálogo para los tres pasos del expediente: explicar, decidir y
 * cerrar. Los tres piden un texto porque el motivo es parte del registro; el
 * cierre además ofrece generar el asiento compensatorio.
 */
@Component({
  selector: 'app-cash-difference-dialog',
  standalone: true,
  imports: [AccessibleDialogDirective,  LabelPipe, MoneyPipe,CommonModule, FormsModule, IconComponent],
  templateUrl: './cash-difference-dialog.component.html',
  styleUrls: ['./cash-form-dialogs.scss']
})
export class CashDifferenceDialogComponent {
  readonly notesMin = NOTES_MIN_LENGTH;
  @Input({ required: true }) difference!: CashDifference;
  @Input({ required: true }) mode: CashDifferenceDialogMode = 'EXPLAIN';
  @Input({ required: true }) saving = false;
  @Input() error = '';

  /** Explicación. */
  @Input() classification: CashDifferenceClassification = 'COUNTING_ERROR';
  @Output() readonly classificationChange =
    new EventEmitter<CashDifferenceClassification>();
  @Input() explanation = '';
  @Output() readonly explanationChange = new EventEmitter<string>();

  /** Decisión. */
  @Input() decision: 'JUSTIFY' | 'APPROVED' | 'REJECTED' | 'ESCALATED' = 'JUSTIFY';
  @Input() notes = '';
  @Output() readonly notesChange = new EventEmitter<string>();

  /** Cierre. */
  @Input() resolution = '';
  @Output() readonly resolutionChange = new EventEmitter<string>();
  @Input() registerCompensation = true;
  @Output() readonly registerCompensationChange = new EventEmitter<boolean>();

  @Output() readonly dismissed = new EventEmitter<void>();
  @Output() readonly submitted = new EventEmitter<void>();

  readonly icons = { X };

  get title(): string {
    if (this.mode === 'EXPLAIN') return 'Explicar la diferencia';
    if (this.mode === 'CLOSE') return 'Cerrar el expediente';
    return this.decisionTitle;
  }

  get decisionTitle(): string {
    return {
      JUSTIFY: 'Justificar la diferencia',
      APPROVED: 'Aprobar la diferencia',
      REJECTED: 'Rechazar la diferencia',
      ESCALATED: 'Escalar la diferencia'
    }[this.decision];
  }

  get text(): string {
    if (this.mode === 'EXPLAIN') return this.explanation;
    if (this.mode === 'CLOSE') return this.resolution;
    return this.notes;
  }

  onTextChange(value: string): void {
    if (this.mode === 'EXPLAIN') this.explanationChange.emit(value);
    else if (this.mode === 'CLOSE') this.resolutionChange.emit(value);
    else this.notesChange.emit(value);
  }

  originLabel(origin: string): string {
    return cashDifferenceOriginLabel(origin);
  }

  statusLabel(status: string): string {
    return cashDifferenceStatusLabel(status);
  }

  get validationError(): string {
    if (this.text.trim().length < NOTES_MIN_LENGTH) {
      return `Indica el motivo con al menos ${REASON_MIN_LENGTH} caracteres.`;
    }
    return '';
  }

  get canSubmit(): boolean {
    return !this.saving && !this.validationError;
  }
}
