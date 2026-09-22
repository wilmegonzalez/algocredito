import { CommonModule } from '@angular/common';
import {
  Component,
  EventEmitter,
  Input,
  OnChanges,
  Output,
  SimpleChanges
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { monthLabel, MONTH_NAMES } from '../utils/calendar-date';

@Component({
  selector: 'app-month-picker',
  standalone: true,
  imports: [CommonModule, FormsModule],
  template: `
    <div class="month-picker" role="group" [attr.aria-label]="ariaLabel">
      <select
        [attr.name]="name + '-month'"
        [disabled]="disabled"
        [required]="required"
        [ngModel]="month"
        (ngModelChange)="setMonth($event)"
        [attr.aria-label]="ariaLabel + ': mes'">
        <option value="" disabled>Selecciona el mes</option>
        @for (item of months; track item.value) {
          <option [value]="item.value">{{ item.label }}</option>
        }
      </select>
      <select
        [attr.name]="name + '-year'"
        [disabled]="disabled"
        [required]="required"
        [ngModel]="year"
        (ngModelChange)="setYear($event)"
        [attr.aria-label]="ariaLabel + ': año'">
        <option value="">Selecciona el año</option>
        @for (item of years; track item) {
          <option [value]="item">{{ item }}</option>
        }
      </select>
    </div>
    @if (value && showCaption) {
      <span class="selected-month" aria-live="polite">{{ label }}</span>
    }
  `,
  styles: [`
    :host{display:grid;gap:6px}.month-picker{display:grid;grid-template-columns:minmax(0,1fr) 132px;gap:8px}
    select{width:100%;border:1px solid var(--border-neutral-border);border-radius:10px;background:var(--bg-neutral-surface);color:var(--text-accent-deep);padding:11px 12px;min-height:42px;font:inherit}
    select:focus-visible{outline:3px solid rgba(38,151,91,.2);border-color:var(--border-accent-strong)}
    .selected-month{font-size:11px;color:var(--text-neutral-muted);font-weight:700}
    @media (max-width: 420px){.month-picker{grid-template-columns:1fr}}
  `]
})
export class MonthPickerComponent implements OnChanges {
  @Input() value = '';
  @Input() name = 'month-picker';
  @Input() ariaLabel = 'Seleccionar mes y año';
  @Input() disabled = false;
  @Input() required = false;
  /**
   * El eco «Septiembre de 2026» debajo de los dos desplegables.
   *
   * Sirve en un formulario, donde confirma lo elegido. En una barra de
   * herramientas sobra —los dos desplegables ya dicen el mes y el año— y
   * cuelga por debajo de la fila, dejándola desalineada con los demás
   * controles.
   */
  @Input() showCaption = true;
  @Output() readonly valueChange = new EventEmitter<string>();

  readonly months = MONTH_NAMES.map((label, index) => ({
    label,
    value: String(index + 1).padStart(2, '0')
  }));
  readonly years = Array.from(
    { length: 101 },
    (_, index) => String(2000 + index)
  );

  month = '';
  year = '';

  get label(): string {
    return monthLabel(this.value);
  }

  ngOnChanges(changes: SimpleChanges): void {
    if (!changes['value']) return;
    const match = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(this.value);
    this.year = match?.[1] ?? '';
    this.month = match?.[2] ?? '';
  }

  setMonth(value: string): void {
    this.month = value;
    this.emitIfComplete();
  }

  setYear(value: number | string | null): void {
    const text = String(value ?? '');
    this.year = /^(20\d{2}|2100)$/.test(text) ? text : '';
    this.emitIfComplete();
  }

  private emitIfComplete(): void {
    if (!this.month || !this.year) {
      this.valueChange.emit('');
      return;
    }
    this.valueChange.emit(`${this.year}-${this.month}`);
  }
}
