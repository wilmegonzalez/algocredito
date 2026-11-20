import { ChangeDetectorRef, Component, inject, OnInit } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Subscription, finalize } from 'rxjs';
import {
  LucideCheck as Check, LucideCheckCheck as CheckCheck, LucideInbox as Inbox
} from '@lucide/angular';
import { formatMoney } from '../../../shared/utils/currency';
import { apiErrorMessage } from '../../../shared/utils/ui-error';
import { ToastService } from '../../../core/toast.service';
import { AppDatePipe } from '../../../shared/format/format.pipes';
import { PageHeaderComponent } from '../../../shared/ui/page-header.component';
import { EmptyStateComponent } from '../../../shared/ui/empty-state.component';
import { StatusBadgeComponent } from '../../../shared/ui/status-badge.component';
import { OperationsApiService } from '../data-access/operations-api.service';
import { TasksBadgeService } from '../application/tasks-badge.service';
import type { TaskFilter, UnifiedTask, UnifiedTasks } from '../models/operations.models';
import {
  TASK_FILTERS, actionQuery, dueLabel, emptyCopy, filterCount, priorityLabel, statusLabel, statusTone
} from '../domain/tasks-center.logic';

/**
 * «Mis tareas»: un solo sitio para todo lo que espera acción.
 *
 * Cada fila dice qué es, sobre quién o qué, cuándo vence y qué hacer, y el
 * botón lleva a la pantalla donde se hace, con el expediente ya abierto.
 * Las tareas nacen de hechos del sistema y desaparecen cuando el hecho se
 * resuelve; solo las de agenda se completan desde aquí.
 *
 * Alcance —permiso, sucursal y cartera— lo decide el servidor: lo que no
 * corresponde ni siquiera llega.
 */
@Component({
  standalone: true,
  imports: [RouterLink, AppDatePipe, PageHeaderComponent, EmptyStateComponent, StatusBadgeComponent],
  template: `
    <app-page-header
      eyebrow="Operación"
      title="Mis tareas"
      [description]="headerDescription">
      <div class="segmented-control scope-toggle" role="group" aria-label="Alcance de las tareas">
        <button type="button" [class.active]="mine" [attr.aria-pressed]="mine" (click)="setMine(true)">Mi cartera</button>
        <button type="button" [class.active]="!mine" [attr.aria-pressed]="!mine" (click)="setMine(false)">Todo mi alcance</button>
      </div>
    </app-page-header>

    <div class="page-toolbar">
      <div class="filter-tabs" role="group" aria-label="Filtrar tareas por estado">
        @for (option of filters; track option.value) {
          <button type="button" [class.active]="filter === option.value"
            [attr.aria-pressed]="filter === option.value" (click)="setFilter(option.value)">
            {{ option.label }}
            @if (countOf(option.value); as count) { <span class="tab-count">{{ count }}</span> }
          </button>
        }
      </div>
    </div>

    @if (loading) {
      <div class="surface skeleton-rows" role="status" aria-label="Cargando tareas">
        <div class="skeleton"></div><div class="skeleton"></div><div class="skeleton"></div><div class="skeleton"></div>
      </div>
    } @else if (error) {
      <div class="surface">
        <app-empty-state [icon]="icons.Inbox" tone="ATTENTION" title="No pudimos cargar tus tareas" [message]="error">
          <button class="button secondary" type="button" (click)="load()">Reintentar</button>
        </app-empty-state>
      </div>
    } @else if (tasks) {
      @if (!tasks.items.length) {
        <div class="surface">
          <app-empty-state
            [icon]="filter === 'COMPLETED' ? icons.Check : icons.CheckCheck"
            tone="POSITIVE"
            [title]="empty.title"
            [message]="empty.body">
            @if (mine && filter !== 'COMPLETED') {
              <button type="button" class="button secondary" (click)="setMine(false)">Ver todo mi alcance</button>
            }
          </app-empty-state>
        </div>
      } @else {
        <section class="surface task-list" aria-label="Lista de tareas">
          <ol>
            @for (task of tasks.items; track task.id) {
              <li class="task-row" [attr.data-status]="task.status" [attr.data-priority]="task.priority">
                <div class="task-kind">
                  <strong>{{ task.kindLabel }}</strong>
                  <small>Prioridad {{ priority(task.priority) }}</small>
                </div>
                <div class="task-entity">
                  <strong>{{ task.title }}</strong>
                  <small>
                    @if (task.subtitle) { {{ task.subtitle }} }
                    @if (task.amount !== null) { · {{ money(task.amount, task.currency) }} }
                  </small>
                </div>
                <div class="task-when">
                  <app-status-badge [label]="status(task.status)" [tone]="tone(task.status)" />
                  <small>
                    @if (task.status === 'COMPLETED' && task.completedAt) { {{ task.completedAt | appDate:'mediumDateTime' }} }
                    @else { {{ due(task) }} }
                  </small>
                </div>
                <div class="task-action">
                  @if (task.completable) {
                    <button class="button primary small" type="button"
                      [disabled]="completingId === task.id" (click)="complete(task)">
                      {{ completingId === task.id ? 'Completando…' : 'Completar' }}
                    </button>
                    <a class="button ghost small" [routerLink]="task.action.route" [queryParams]="query(task)">Ver</a>
                  } @else {
                    <a class="button small" [class.primary]="task.status !== 'COMPLETED'" [class.secondary]="task.status === 'COMPLETED'"
                      [routerLink]="task.action.route" [queryParams]="query(task)">{{ actionLabel(task) }}</a>
                  }
                </div>
              </li>
            }
          </ol>
        </section>
      }
    }
  `,
  styles: [`
    :host { display: block; }
    .tab-count { margin-left: 6px; padding: 1px 6px; border-radius: 99px; background: var(--bg-neutral-subtle); color: var(--text-neutral-muted); font-size: 11px; font-weight: 800; }
    .filter-tabs button.active .tab-count { background: var(--bg-accent-subtle); color: var(--text-accent-strong); }

    .task-list { overflow: hidden; }
    /* Las columnas pertenecen a la lista, no a cada fila: así la acción más ancha fija una sola columna y todas las
       filas quedan alineadas, aunque sus botones tengan textos de distinto largo. */
    .task-list ol {
      list-style: none; margin: 0; padding: 0;
      display: grid; grid-template-columns: minmax(150px, .9fr) minmax(0, 1.6fr) minmax(130px, .8fr) auto;
      column-gap: 14px;
    }
    .task-row {
      grid-column: 1 / -1; display: grid; grid-template-columns: subgrid;
      align-items: center; row-gap: 8px; padding: 12px 18px; border-top: 1px solid var(--border-neutral-subtle);
    }
    .task-row:first-child { border-top: 0; }
    .task-row[data-status="OVERDUE"] { box-shadow: inset 3px 0 var(--bg-danger-muted); }
    .task-row[data-status="URGENT"] { box-shadow: inset 3px 0 var(--bg-warning-muted); }
    .task-row[data-status="COMPLETED"] { opacity: .78; }
    .task-kind, .task-entity, .task-when { display: grid; gap: 3px; min-width: 0; }
    .task-kind strong { font-size: 12px; color: var(--text-accent-deep); }
    .task-kind small, .task-entity small, .task-when small { color: var(--text-neutral-muted); }
    .task-entity strong { font-size: 13px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .task-row[data-priority="CRITICAL"] .task-kind small { color: var(--text-danger-muted); font-weight: 700; }
    .task-when { justify-items: start; }
    /* Todos los estados miden lo mismo: el ancho de «Completada», el más largo de esta lista. Solo aquí; el
       componente de estado conserva su tamaño en el resto de la aplicación. */
    :host ::ng-deep .task-when .status { min-width: 10.5em; justify-content: center; }
    .task-action { display: flex; gap: 6px; justify-content: flex-end; flex-wrap: wrap; }
    /* Todos los botones miden lo mismo: ocupan la columna, cuyo ancho fija la acción más larga. */
    .task-action .button { flex: 1 1 0; justify-content: center; text-align: center; white-space: nowrap; }

    @media (max-width: 760px) {
      .task-list ol { display: block; }
      .task-row { grid-template-columns: minmax(0, 1fr) auto; column-gap: 14px; }
      .task-kind { grid-column: 1 / -1; }
      .task-when { grid-column: 1; }
      .task-action { grid-column: 2; }
    }
    @media (max-width: 520px) {
      .task-row { grid-template-columns: 1fr; }
      .task-action { grid-column: 1; justify-content: stretch; }
      .task-action .button { flex: 1 1 auto; }
    }
  `]
})
export class WorkInboxPage implements OnInit {
  private readonly operationsApi = inject(OperationsApiService);
  private readonly badge = inject(TasksBadgeService);
  private readonly toast = inject(ToastService);
  private readonly cdr = inject(ChangeDetectorRef);

  readonly icons = { Check, CheckCheck, Inbox };
  readonly filters = TASK_FILTERS;
  readonly priority = priorityLabel;
  readonly status = statusLabel;
  readonly tone = statusTone;
  readonly due = dueLabel;
  readonly query = actionQuery;

  /** La tarea abre el detalle para revisar y aprobar; no aprueba directamente. */
  actionLabel(task: UnifiedTask): string {
    return task.code === 'PAYROLL_PENDING_APPROVAL'
      ? 'Revisar nómina'
      : task.action.label;
  }

  tasks: UnifiedTasks | null = null;
  loading = true;
  error = '';
  filter: TaskFilter = 'ALL';
  /** Por defecto, la cartera propia: es la pregunta más frecuente. */
  mine = true;
  completingId = '';
  private request?: Subscription;

  get empty(): { title: string; body: string } {
    return emptyCopy(this.filter, this.mine);
  }

  get headerDescription(): string {
    const base = 'Todo lo que espera tu acción, venga de donde venga: cartera, aprobaciones, caja y agenda.';
    return this.tasks ? `${base} Fecha operativa ${this.tasks.operationalDate}.` : base;
  }

  ngOnInit(): void {
    this.load();
  }

  countOf(filter: TaskFilter): number {
    return filterCount(this.tasks, filter);
  }

  setMine(mine: boolean): void {
    if (this.mine === mine) return;
    this.mine = mine;
    this.load();
  }

  setFilter(filter: TaskFilter): void {
    if (this.filter === filter) return;
    this.filter = filter;
    this.load();
  }

  load(): void {
    // Cambiar de filtro o de alcance cancela la consulta anterior: una
    // respuesta tardía no puede pintar otra lista ni mover el contador.
    this.request?.unsubscribe();
    this.loading = true;
    this.error = '';
    this.request = this.operationsApi.tasks({ filter: this.filter, mine: this.mine }).pipe(
      finalize(() => {
        this.loading = false;
        this.cdr.detectChanges();
      })
    ).subscribe({
      next: (tasks) => {
        this.tasks = tasks;
        // La lista es la verdad más reciente: el contador global se alinea.
        if (!this.mine) this.badge.set(tasks.actionable, tasks.urgent);
      },
      error: (error: unknown) => {
        this.error = apiErrorMessage(error, 'No pudimos cargar tus tareas.');
      }
    });
  }

  /** Completa una tarea de agenda por su flujo canónico y recarga. */
  complete(task: UnifiedTask): void {
    if (this.completingId) return;
    this.completingId = task.id;
    this.operationsApi.completeAgendaTask(task.entityId).pipe(
      finalize(() => {
        this.completingId = '';
        this.cdr.detectChanges();
      })
    ).subscribe({
      next: () => {
        this.toast.success('Tarea completada.');
        this.badge.refreshNow();
        this.load();
      },
      error: (error: unknown) => {
        this.toast.error(apiErrorMessage(error, 'No pudimos completar la tarea.'));
        // Otra persona u otra pestaña pudo cerrarla o retirarla: la lista
        // vuelve a lo que dice el servidor para no ofrecer de nuevo la acción.
        const status = (error as { status?: number } | null)?.status;
        if (status === 404 || status === 409) {
          this.badge.refreshNow();
          this.load();
        }
      }
    });
  }

  money(value: number, currency: string | null): string {
    return formatMoney(value, currency ?? 'DOP');
  }
}
