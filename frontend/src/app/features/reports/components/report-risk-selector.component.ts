import { Component, DestroyRef, inject, input, output, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { apiErrorMessage } from '../../../shared/utils/ui-error';
import { ReportsApiService } from '../data-access/reports-api.service';
import type { RiskOption, RiskOptionType } from '../models/report-risk.models';

@Component({
  selector: 'app-report-risk-selector',
  standalone: true,
  imports: [FormsModule],
  template: `
    <div class="selector">
      <label>{{ label() }}
        <input [(ngModel)]="term" [ngModelOptions]="{standalone:true}"
          [placeholder]="placeholder()" (keydown.enter)="$event.preventDefault(); find()">
      </label>
      <button type="button" class="button secondary small" (click)="find()">Buscar</button>
    </div>
    @if (items().length) {
      <label>Resultados de {{ label().toLowerCase() }}
        <select [ngModel]="chosen()?.id || ''" [ngModelOptions]="{standalone:true}" (ngModelChange)="choose($event)">
          <option value="">Elige un registro</option>
          @for (item of items(); track item.id) { <option [value]="item.id">{{ item.label }}</option> }
        </select>
      </label>
    }
    @if (chosen(); as selected) { <small>Seleccionado {{ selected.label }}</small> }
    @if (message()) { <small role="status">{{ message() }}</small> }
  `,
  styles: [`.selector { display:flex; gap:.5rem; align-items:end } label { display:grid; flex:1 }`]
})
export class ReportRiskSelectorComponent {
  private readonly api = inject(ReportsApiService);
  private readonly destroy = inject(DestroyRef);
  readonly label = input.required<string>();
  readonly type = input.required<RiskOptionType>();
  readonly receipt = input<string>();
  readonly placeholder = input('Escribe para buscar');
  readonly chosen = input<RiskOption | null>(null);
  readonly selected = output<RiskOption | null>();
  readonly items = signal<RiskOption[]>([]);
  readonly message = signal('');
  term = '';
  private lastSearch = 0;

  find() {
    const request = ++this.lastSearch;
    this.message.set('Buscando…');
    this.items.set([]);
    this.api.riskOptions(this.type(),this.term.trim(),this.receipt()).pipe(takeUntilDestroyed(this.destroy)).subscribe({
      next: items => {
        if (request !== this.lastSearch) return;
        this.items.set(items);
        this.message.set(items.length ? '' : 'Sin coincidencias. Acota la búsqueda con al menos dos caracteres si corresponde.');
      },
      error: error => {
        if (request === this.lastSearch) this.message.set(apiErrorMessage(error,'No se pudieron consultar las opciones.'));
      }
    });
  }

  choose(id: string) {
    this.selected.emit(this.items().find(item => item.id === id) ?? null);
  }
}
