import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import { STATUS_LABELS, statusTone } from './format';

@Component({
  selector: 'adm-status',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<span class="badge" [class]="'badge ' + tone()">{{ label() }}</span>`
})
export class StatusBadgeComponent {
  readonly status = input.required<string>();
  readonly tone = computed(() => statusTone(this.status()));
  readonly label = computed(() => STATUS_LABELS[this.status()] ?? this.status());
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
