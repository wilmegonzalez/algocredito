import { LabelPipe } from '../../../shared/format/format.pipes';
import { CommonModule } from '@angular/common';
import { Component, EventEmitter, Input, Output } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { cashMoney } from '../domain/cash-page.logic';
import { denominationLinesTotal, type CashDenominationEntry } from '../domain/cash-page.types';

@Component({
  selector: 'app-cash-denomination-grid',
  standalone: true,
  imports: [ LabelPipe,CommonModule, FormsModule],
  templateUrl: './cash-denomination-grid.component.html',
  styleUrl: './cash-denomination-grid.component.scss'
})
export class CashDenominationGridComponent {
  @Input({ required: true }) entries: CashDenominationEntry[] = [];
  @Input() currency = '';
  @Input() targetAmount: number | null = null;
  /**
   * Esperado según lo registrado. Con él la cuadrícula dice en vivo cuánto
   * falta o sobra mientras se teclean los billetes, sin esperar al envío.
   */
  @Input() expectedAmount: number | null = null;
  @Output() readonly totalChanged = new EventEmitter<number>();

  readonly money = cashMoney;

  get difference(): number {
    return this.expectedAmount === null ? 0 : Math.round((this.total - this.expectedAmount) * 100) / 100;
  }

  get differenceLabel(): string {
    if (this.expectedAmount === null) return '';
    if (this.difference === 0) return 'Cuadra';
    return `${this.difference < 0 ? 'Faltante' : 'Sobrante'} ${this.money(Math.abs(this.difference), this.currency)}`;
  }

  quantityChanged(): void {
    this.totalChanged.emit(this.total);
  }

  get total(): number {
    return denominationLinesTotal(this.entries);
  }

  get matchesTarget(): boolean {
    return this.targetAmount === null || Math.abs(this.total - this.targetAmount) < 0.005;
  }

  subtotal(entry: CashDenominationEntry): number {
    return entry.faceValue * (entry.quantity || 0);
  }
}
