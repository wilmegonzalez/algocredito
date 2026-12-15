import { CashDenominationGridComponent } from './cash-denomination-grid.component';
import type { CashDenominationEntry } from '../domain/cash-page.types';
import { DecimalPipe } from '@angular/common';
import { Component, EventEmitter, Input, Output } from '@angular/core';
import { FormsModule, NgForm } from '@angular/forms';
import { LucideX as X } from '@lucide/angular';
import { AccessibleDialogDirective } from '../../../shared/ui/accessible-dialog.directive';
import { IconComponent } from '../../../shared/ui/icon.component';

export type CashCustodyActionKind = 'SUBMIT' | 'REVIEW' | 'APPROVE' | 'REJECT' | 'CLOSE' | 'REOPEN';

const TITLES: Record<CashCustodyActionKind, string> = {
  SUBMIT: 'Declarar cuadre de custodia',
  REVIEW: 'Poner en revisión',
  APPROVE: 'Aprobar cuadre',
  REJECT: 'Rechazar cuadre',
  CLOSE: 'Cerrar custodia',
  REOPEN: 'Reabrir custodia'
};

@Component({
  selector: 'app-cash-custody-action-dialog',
  standalone: true,
  imports: [CashDenominationGridComponent, FormsModule, IconComponent, AccessibleDialogDirective, DecimalPipe],
  templateUrl: './cash-custody-action-dialog.component.html',
  styleUrl: './cash-form-dialogs.scss'
})
export class CashCustodyActionDialogComponent {
  @Input({ required: true }) kind!: CashCustodyActionKind;
  @Input({ required: true }) reason = '';
  @Input() countLines: CashDenominationEntry[] = [];
  @Input({ required: true }) declaredTotal = 0;
  @Input({ required: true }) expectedTotal = 0;
  @Input({ required: true }) currency = '';
  @Input({ required: true }) allowDifferenceException = false;
  @Input({ required: true }) saving = false;
  @Input({ required: true }) error = '';
  @Output() readonly reasonChange = new EventEmitter<string>();
  @Output() readonly declaredTotalChange = new EventEmitter<number>();
  @Output() readonly allowDifferenceExceptionChange = new EventEmitter<boolean>();
  @Output() readonly closed = new EventEmitter<void>();
  @Output() readonly submitted = new EventEmitter<NgForm>();
  zeroCashConfirmed = false;
  readonly icons = { X };

  get title(): string {
    return TITLES[this.kind];
  }

  get difference(): number {
    return Number((this.declaredTotal - this.expectedTotal).toFixed(2));
  }
}
