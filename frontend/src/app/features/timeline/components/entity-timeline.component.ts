import { AppDatePipe } from '../../../shared/format/format.pipes';
import { ChangeDetectorRef, Component, DestroyRef, Input, OnInit, inject } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { RouterLink } from '@angular/router';
import { finalize } from 'rxjs';
import { formatMoney } from '../../../shared/utils/currency';
import { apiErrorMessage } from '../../../shared/utils/ui-error';
import { TimelineApiService } from '../data-access/timeline-api.service';
import type { EntityTimeline, TimelineEntry } from '../models/timeline.models';

/**
 * Historia del expediente en un solo sitio.
 *
 * Reúne pagos, promesas, gestiones, aprobaciones, desembolsos, documentos y
 * cambios de responsable. Antes había que abrir cinco pestañas para
 * reconstruir qué pasó con un préstamo; ahora se lee de arriba abajo.
 *
 * Lo revertido —un pago anulado, un desembolso deshecho— aparece tachado,
 * nunca borrado: la historia de un expediente financiero no se reescribe.
 */
@Component({
  selector: 'app-entity-timeline',
  standalone: true,
  imports: [AppDatePipe, RouterLink],
  template: `
    <section class="surface timeline-card" aria-labelledby="timeline-title">
      <div class="surface-header">
        <div>
          <h2 id="timeline-title">Historia</h2>
          <p>Todo lo que ha pasado con este expediente, de lo más reciente a lo más antiguo.</p>
        </div>
      </div>

      @if (loading) {
        <div class="surface-body"><div class="skeleton" style="height:180px"></div></div>
      } @else if (error) {
        <div class="timeline-empty">
          <span>{{ error }}</span>
          <button class="button secondary" type="button" (click)="load()">Reintentar</button>
        </div>
      } @else if (!timeline || !timeline.entries.length) {
        <div class="timeline-empty">
          <strong>Sin movimientos todavía</strong>
          <small>Los pagos, gestiones y documentos aparecerán aquí.</small>
        </div>
      } @else {
        <ol class="timeline">
          @for (entry of timeline.entries; track entry.id) {
            <li [attr.data-kind]="entry.kind" [class.reverted]="entry.reverted">
              <span class="dot" aria-hidden="true"></span>
              <div class="body">
                <div class="line">
                  <strong>{{ entry.title }}</strong>
                  @if (entry.amount !== null) {
                    <span class="amount">{{ money(entry) }}</span>
                  }
                </div>
                @if (entry.detail) { <p class="detail">{{ entry.detail }}</p> }
                <p class="meta">
                  {{ entry.occurredAt | appDate:'mediumDateTime' }}
                  @if (entry.actorName) { · {{ entry.actorName }} }
                  @if (entry.reverted) { · <span class="tag">revertido</span> }
                  @if (entry.route) {
                    · <a [routerLink]="entry.route.split('?')[0]"
                        [queryParams]="queryOf(entry.route)">ver</a>
                  }
                </p>
              </div>
            </li>
          }
        </ol>
        @if (timeline.truncated) {
          <p class="timeline-more">
            Se muestran los movimientos más recientes. La auditoría conserva
            el resto.
          </p>
        }
      }
    </section>
  `,
  styles: [`
    .timeline-card { padding: 0; }
    .surface-header { padding: 16px 20px; border-bottom: 1px solid var(--border-neutral-subtle); }
    .surface-header h2 { margin: 0; font-size: 15px; }
    .surface-header p { margin: 2px 0 0; color: var(--text-neutral-muted); font-size: 12px; }

    .timeline { list-style: none; margin: 0; padding: 16px 20px; }
    .timeline li {
      position: relative; padding: 0 0 18px 22px; border-left: 2px solid var(--border-neutral-border);
    }
    .timeline li:last-child { padding-bottom: 4px; border-left-color: transparent; }
    .dot {
      position: absolute; left: -6px; top: 3px; width: 10px; height: 10px;
      border-radius: 50%; background: var(--bg-neutral-border); border: 2px solid var(--border-neutral-surface);
    }
    li[data-kind="PAYMENT"] .dot { background: var(--bg-accent-strong); }
    li[data-kind="DISBURSEMENT"] .dot { background: var(--bg-info-strong); }
    li[data-kind="PROMISE"] .dot { background: var(--bg-warning-muted); }
    li[data-kind="COLLECTION_ACTION"] .dot { background: var(--bg-violet-muted); }
    li[data-kind="LOAN_DECISION"] .dot,
    li[data-kind="CLIENT_DECISION"] .dot { background: var(--inverse-surface); }

    .line { display: flex; justify-content: space-between; gap: 12px; align-items: baseline; }
    .line strong { font-size: 14px; }
    .amount { font-size: 14px; font-weight: 700; color: var(--text-accent-strong); white-space: nowrap; }
    .detail { margin: 2px 0 0; font-size: 13px; color: var(--text-neutral-strong); line-height: 1.45; }
    .meta { margin: 3px 0 0; font-size: 11px; color: var(--text-neutral-muted); }
    .meta a { color: var(--text-accent-strong); font-weight: 700; text-decoration: none; }
    .meta a:hover { text-decoration: underline; }
    .tag {
      padding: 1px 7px; border-radius: 99px; background: var(--bg-danger-subtle); color: var(--text-danger-muted);
      font-weight: 800; font-size: 11px;
    }

    /* Lo revertido se atenúa y se tacha, pero sigue ahí. */
    li.reverted .line strong,
    li.reverted .amount { text-decoration: line-through; opacity: .65; }
    li.reverted .dot { background: var(--bg-danger-soft); }

    .timeline-empty {
      padding: 28px 20px; text-align: center; display: grid; gap: 8px;
      justify-items: center; color: var(--text-neutral-muted); font-size: 13px;
    }
    .timeline-more {
      margin: 0; padding: 0 20px 16px; font-size: 11px; color: var(--text-neutral-muted);
    }
  `]
})
export class EntityTimelineComponent implements OnInit {
  private readonly timelineApi = inject(TimelineApiService);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly destroy = inject(DestroyRef);

  @Input({ required: true }) entityKind!: 'CLIENT' | 'LOAN';
  @Input({ required: true }) entityId!: string;

  timeline: EntityTimeline | null = null;
  loading = false;
  error = '';

  ngOnInit(): void {
    this.load();
  }

  load(): void {
    if (!this.entityId) return;
    this.loading = true;
    this.error = '';
    this.timelineApi.entityTimeline(this.entityKind, this.entityId).pipe(
      // La respuesta puede llegar fuera de la detección automática: sin esto la
      // historia se quedaba en el esqueleto de carga aunque el servidor respondiera.
      finalize(() => { this.loading = false; this.cdr.markForCheck(); }),
      takeUntilDestroyed(this.destroy)
    ).subscribe({
      next: (timeline) => { this.timeline = timeline; },
      error: (error: unknown) => {
        this.error = apiErrorMessage(error, 'No pudimos cargar la historia.');
      }
    });
  }

  money(entry: TimelineEntry): string {
    return formatMoney(entry.amount ?? 0, entry.currency ?? 'DOP');
  }

  queryOf(route: string): Record<string, string> {
    const [, query] = route.split('?');
    return query ? Object.fromEntries(new URLSearchParams(query)) : {};
  }
}
