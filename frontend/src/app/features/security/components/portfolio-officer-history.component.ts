import { Component, Input, OnInit, inject } from '@angular/core';
import { finalize } from 'rxjs';
import { SessionService } from '../../../core/session.service';
import { apiErrorMessage } from '../../../shared/utils/ui-error';
import { SecurityApiService } from '../data-access/security-api.service';
import type { PortfolioOfficerHistoryEntry } from '../models/security.models';

/**
 * Historial de responsables de un cliente o de un préstamo.
 *
 * Se lee desde la ficha, no desde otro módulo. Cada tramo dice quién era el
 * oficial anterior, quién es el nuevo, desde y hasta cuándo, por qué, quién
 * lo cambió y en qué sucursal. El identificador del oficial nunca se
 * sobrescribe sin dejar este rastro.
 */
@Component({
  selector: 'app-portfolio-officer-history',
  standalone: true,
  template: `
    @if (canView) {
      <section class="officer-history-card" aria-labelledby="officer-history-title">
        <header>
          <h3 id="officer-history-title">Historial de responsables</h3>
          <small>
            Quién ha sido el Oficial de negocios de este expediente. El autor
            original y los movimientos ya registrados no cambian con las
            reasignaciones.
          </small>
        </header>

        @if (loading) {
          <div class="skeleton" style="height:90px"></div>
        } @else if (error) {
          <p class="form-error" role="alert">{{ error }}</p>
        } @else if (!entries.length) {
          <p class="empty">Este expediente todavía no tiene responsable registrado.</p>
        } @else {
          <ol class="timeline">
            @for (entry of entries; track entry.id) {
              <li [class.current]="entry.status === 'ACTIVE'">
                <div class="line">
                  <strong>{{ entry.officerName || 'Sin responsable' }}</strong>
                  @if (entry.previousOfficerName) {
                    <span class="from">antes: {{ entry.previousOfficerName }}</span>
                  }
                  <span class="badge">{{ entry.status === 'ACTIVE' ? 'Vigente' : 'Finalizado' }}</span>
                </div>
                <div class="meta">
                  <span>{{ entry.startsOn }}@if (entry.endsOn) { — {{ entry.endsOn }} }</span>
                  <span>{{ entry.branchName }}</span>
                  <span>Cambio hecho por {{ entry.changedBy }}</span>
                </div>
                <p class="reason">{{ entry.reason }}</p>
              </li>
            }
          </ol>
        }
      </section>
    }
  `,
  styles: [`
    .officer-history-card {
      display: grid; gap: 12px; padding: 18px;
      border-radius: 12px; background: var(--bg-neutral-surface); border: 1px solid var(--border-neutral-border);
    }
    header { display: grid; gap: 4px; }
    h3 { margin: 0; font-size: 15px; }
    header small { color: var(--text-neutral-muted); font-size: 12px; line-height: 1.45; }
    .empty { margin: 0; color: var(--text-neutral-muted); font-size: 13px; }
    .timeline { list-style: none; margin: 0; padding: 0; display: grid; gap: 12px; }
    .timeline li {
      padding-left: 14px; border-left: 2px solid var(--border-accent-border);
      display: grid; gap: 3px;
    }
    .timeline li.current { border-left-color: var(--border-accent-strong); }
    .line { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
    .line strong { font-size: 14px; }
    .from { font-size: 12px; color: var(--text-neutral-muted); }
    .badge {
      padding: 2px 8px; border-radius: 99px; font-size: 11px; font-weight: 800;
      background: var(--bg-accent-subtle); color: var(--text-neutral-muted);
    }
    .current .badge { background: var(--bg-accent-subtle); color: var(--text-accent-strong); }
    .meta {
      display: flex; flex-wrap: wrap; gap: 10px;
      font-size: 11px; color: var(--text-neutral-muted);
    }
    .reason { margin: 2px 0 0; font-size: 12px; color: var(--text-neutral-muted); line-height: 1.45; }
  `]
})
export class PortfolioOfficerHistoryComponent implements OnInit {
  private readonly securityApi = inject(SecurityApiService);
  private readonly session = inject(SessionService);

  @Input({ required: true }) entityKind!: 'CLIENT' | 'LOAN';
  @Input({ required: true }) entityId!: string;

  entries: PortfolioOfficerHistoryEntry[] = [];
  loading = false;
  error = '';

  /** El historial solo se consulta con permiso; no se filtra en pantalla. */
  get canView(): boolean {
    return this.session.hasPermission('portfolio.officers.view')
      || this.session.hasPermission('clients.view');
  }

  ngOnInit(): void {
    if (!this.canView || !this.entityId) return;
    this.loading = true;
    this.securityApi.portfolioOfficerHistory(this.entityKind, this.entityId).pipe(
      finalize(() => { this.loading = false; })
    ).subscribe({
      next: (entries) => { this.entries = entries; },
      error: (error) => {
        this.error = apiErrorMessage(
          error, 'No pudimos cargar el historial de responsables.'
        );
      }
    });
  }
}
