import { Component, Input } from '@angular/core';
import { RouterLink } from '@angular/router';
import type { PendingWork } from '../models/operations.models';

/**
 * Lo que espera acción, arriba del todo.
 *
 * Es lo primero que debe verse al abrir la aplicación: cuotas vencidas,
 * promesas incumplidas, desembolsos y solicitudes esperando. Un gráfico de
 * cobros de hace seis meses es interesante, pero no cambia lo que hay que
 * hacer hoy; esto sí.
 *
 * Cada tarjeta es un enlace a donde se resuelve, no un número decorativo.
 * Los contadores ya vienen filtrados por permiso y sucursal desde el
 * backend: aquí no se esconde nada.
 */
@Component({
  selector: 'app-pending-work-banner',
  standalone: true,
  imports: [RouterLink],
  template: `
    @if (work && work.items.length) {
      <section class="pending-work surface" aria-label="Trabajo pendiente">
        <header>
          <div>
            <h2>Requiere acción</h2>
            <small>
              {{ work.total }} pendiente{{ work.total === 1 ? '' : 's' }}
              @if (work.critical) { · {{ work.critical }} urgente{{ work.critical === 1 ? '' : 's' }} }
            </small>
          </div>
          <a class="see-all" routerLink="/mis-tareas">Ver mis tareas</a>
        </header>
        <ul class="cards">
          @for (item of work.items; track item.code) {
            <li>
              <a class="work-card" [attr.data-severity]="item.severity"
                [routerLink]="item.route.split('?')[0]"
                [queryParams]="queryOf(item.route)">
                <span class="count">{{ item.count }}</span>
                <span class="what">{{ item.label }}</span>
              </a>
            </li>
          }
        </ul>
      </section>
    }
  `,
  styles: [`
    /*
      Un solo bloque en lugar de tarjetas sueltas sobre el fondo. Antes cada
      tarjeta flotaba por su cuenta y la sección no se leía como una unidad;
      ahora comparte la superficie del resto del panel y las separa una
      rejilla con línea divisoria, no una sombra por tarjeta.
    */
    .pending-work { margin-bottom: 18px; padding: 0; overflow: hidden; }
    header {
      display: flex; justify-content: space-between; align-items: center;
      gap: 1rem; padding: 16px 20px; border-bottom: 1px solid var(--border, var(--border-neutral-border));
    }
    h2 { margin: 0; font: 700 15px var(--font-display, inherit); }
    header small { display: block; margin-top: 2px; font-size: 11px; color: var(--text-neutral-muted); }
    .see-all {
      font-size: 12px; font-weight: 700; color: var(--text-accent-strong);
      text-decoration: none; white-space: nowrap;
    }
    .see-all:hover, .see-all:focus-visible { text-decoration: underline; }
    .cards {
      list-style: none; margin: 0; padding: 0;
      display: grid; grid-template-columns: repeat(auto-fit, minmax(230px, 1fr));
    }
    .cards li { border-right: 1px solid var(--border, var(--border-neutral-border)); }
    .cards li:last-child { border-right: 0; }
    .work-card {
      display: grid; grid-template-columns: auto 1fr; align-items: center;
      gap: 12px; height: 100%; padding: 16px 20px;
      text-decoration: none; color: inherit;
      border-left: 3px solid transparent;
      transition: background .15s;
    }
    .work-card:hover, .work-card:focus-visible { background: var(--bg-accent-surface); }
    .work-card:focus-visible { outline: 2px solid var(--border-accent-strong); outline-offset: -2px; }
    .count {
      display: grid; place-items: center; min-width: 38px; height: 38px;
      padding: 0 8px; border-radius: 10px;
      font: 800 18px/1 var(--font-display, inherit);
      background: var(--bg-neutral-subtle); color: var(--text-neutral-strong);
    }
    .what { font-size: 12px; line-height: 1.45; color: var(--text-neutral-strong); }
    .work-card[data-severity="CRITICAL"] { border-left-color: var(--border-danger-muted); }
    .work-card[data-severity="CRITICAL"] .count { background: var(--bg-danger-subtle); color: var(--text-danger-muted); }
    .work-card[data-severity="WARNING"] { border-left-color: var(--border-warning-muted); }
    .work-card[data-severity="WARNING"] .count { background: var(--bg-warning-subtle); color: var(--text-warning-muted); }
    .work-card[data-severity="INFO"] { border-left-color: var(--border-neutral-border); }
    @media (max-width: 700px) {
      .cards li { border-right: 0; border-bottom: 1px solid var(--border, var(--border-neutral-border)); }
      .cards li:last-child { border-bottom: 0; }
    }
  `]
})
export class PendingWorkBannerComponent {
  @Input({ required: true }) work: PendingWork | null = null;

  /** El backend manda la ruta completa; `routerLink` la quiere separada. */
  queryOf(route: string): Record<string, string> {
    const [, query] = route.split('?');
    return query ? Object.fromEntries(new URLSearchParams(query)) : {};
  }
}
