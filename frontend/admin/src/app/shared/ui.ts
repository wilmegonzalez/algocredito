import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import { label, LABELS, fieldLabel, displayValue, isUntranslatedCode } from './labels';
import { statusTone } from './format';

@Component({
  selector: 'adm-status',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<span class="badge" [class]="'badge ' + tone()">{{ label() }}</span>`
})
export class StatusBadgeComponent {
  readonly status = input.required<string>();
  readonly tone = computed(() => statusTone(this.status()));
  readonly label = computed(() => label(this.status()));
}

@Component({
  selector: 'adm-pager',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <nav class="pager" aria-label="Paginación">
      <span>{{ from() }}–{{ to() }} de {{ total() }}</span>
      <span class="row">
        <button type="button" class="btn btn-sm" (click)="go(-1)" [disabled]="offset() === 0">Anterior</button>
        <button type="button" class="btn btn-sm" (click)="go(1)" [disabled]="offset() + limit() >= total()">Siguiente</button>
      </span>
    </nav>`
})
export class PagerComponent {
  readonly total = input.required<number>();
  readonly offset = input.required<number>();
  readonly limit = input.required<number>();
  readonly page = output<number>();
  readonly from = computed(() => (this.total() === 0 ? 0 : this.offset() + 1));
  readonly to = computed(() => Math.min(this.total(), this.offset() + this.limit()));
  go(direction: number): void { this.page.emit(Math.max(0, this.offset() + direction * this.limit())); }
}


@Component({
  selector: 'adm-record-fields',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<dl class="record-fields">
    @for (row of rows(); track row.key) {
      <dt>{{ row.label }}</dt><dd>{{ row.value }}
        @if (row.reference) { <details class="technical-reference"><summary>Ver referencia técnica</summary><code>{{ row.key }}: {{ row.reference }}</code></details> }
      </dd>
    } @empty { <dd>Sin detalles adicionales.</dd> }
  </dl>`
})
export class RecordFieldsComponent {
  readonly value = input.required<Record<string, unknown>>();
  readonly rows = computed(() => Object.entries(this.value()).map(([key, value]) => ({
    key, label: fieldLabel(key), value: displayValue(value, key),
    reference: !LABELS[key] || isUntranslatedCode(value,key) ? (typeof value === 'object' ? JSON.stringify(value,null,2) : String(value ?? '—')) : null
  })));
}
