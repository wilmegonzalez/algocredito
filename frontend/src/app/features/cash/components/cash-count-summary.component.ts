import { Component, Input } from '@angular/core';
import { cashMoney } from '../domain/cash-page.logic';

@Component({
  selector: 'app-cash-count-summary',
  standalone: true,
  template: `
    <dl class="figures" [attr.aria-live]="live ? 'polite' : null" aria-label="Resumen del conteo">
      @if (expected !== null) {
        <div><dt>Esperado</dt><dd>{{ money(expected, currency) }}</dd></div>
      }
      <div class="counted"><dt>Total contado</dt><dd>{{ counted === null ? 'Pendiente' : money(counted, currency) }}</dd></div>
      @if (difference !== null) {
        <div [attr.data-kind]="difference < 0 ? 'SHORTAGE' : difference > 0 ? 'OVERAGE' : 'BALANCED'">
          <dt>{{ difference < 0 ? 'Faltante' : difference > 0 ? 'Sobrante' : 'Diferencia' }}</dt>
          <dd>{{ difference === 0 ? 'Cuadra' : money(difference < 0 ? -difference : difference, currency) }}</dd>
        </div>
      }
    </dl>
  `,
  styles: [`
    :host { display: block; min-width: 0; }
    .figures {
      display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 9rem), 1fr));
      gap: 8px; margin: 0;
    }
    .figures > div {
      padding: 10px 12px; border: 1px solid var(--border); border-radius: 10px;
      background: var(--bg-neutral-surface); min-width: 0;
    }
    dt { color: var(--text-neutral-muted); font-size: .75rem; font-weight: 700; }
    dd { margin: 4px 0 0; font-size: 1rem; font-weight: 800; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
    .figures .counted, .figures [data-kind="BALANCED"] {
      background: var(--bg-accent-subtle); color: var(--text-accent-strong); border-color: var(--border-accent-border);
    }
    .figures [data-kind="OVERAGE"] {
      background: var(--bg-warning-subtle); color: var(--text-warning-strong); border-color: var(--border-warning-soft);
    }
    .figures [data-kind="SHORTAGE"] {
      background: var(--bg-danger-subtle); color: var(--text-danger-muted); border-color: var(--border-danger-border);
    }
    @media (max-width: 480px) {
      .figures [data-kind] { grid-column: 1 / -1; }
      dd { font-size: .9375rem; }
    }
  `]
})
export class CashCountSummaryComponent {
  @Input({ required: true }) currency = '';
  @Input({ required: true }) counted: number | null = null;
  @Input() expected: number | null = null;
  @Input() difference: number | null = null;
  @Input() live = false;

  readonly money = cashMoney;
}
