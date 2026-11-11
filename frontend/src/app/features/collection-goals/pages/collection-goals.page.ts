import { CommonModule } from '@angular/common';
import { REASON_MIN_LENGTH } from '../../../shared/utils/reason';
import {
  ChangeDetectorRef,
  Component,
  DestroyRef,
  inject,
  OnInit
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import {
  LucideLayoutGrid as LayoutGrid,
  LucideRows3 as Rows3,
  LucideTable2 as Table2,
  LucideChevronLeft as ChevronLeft,
  LucideChevronRight as ChevronRight,
  LucideCircleAlert as CircleAlert,
  LucideFlag as Flag,
  LucidePlus as Plus,
  LucideRefreshCw as RefreshCw
} from '@lucide/angular';
import { finalize, map, switchMap } from 'rxjs';
import { IconComponent } from '../../../shared/ui/icon.component';
import { MonthPickerComponent } from '../../../shared/ui/month-picker.component';
import { PaginationBarComponent } from '../../../shared/ui/pagination-bar.component';
import type {
  CollectionGoal,
  CollectionGoalDetailsResponse,
  CollectionGoalOptions,
  CollectionGoalScope
} from '../models/collection-goals.models';
import { SessionService } from '../../../core/session.service';
import { ToastService } from '../../../core/toast.service';
import { CollectionGoalsApiService } from '../data-access/collection-goals-api.service';
import {
  apiErrorMessage,
  canActivateGoal,
  createEmptyDetailFilters,
  createEmptyGoalForm,
  createGoalForm,
  detailFiltersValidation,
  goalFormRequirementMessage,
  goalsFoundLabel as collectionGoalsFoundLabel,
  metricLabel,
  moneyText,
  scopeLabel,
  statusLabel
} from '../domain/collection-goals-page.logic';
import {
  GOAL_LIST_VIEWS,
  GOAL_LIST_VIEW_STORAGE_KEY,
  GOAL_PACE_LABELS,
  goalPace,
  goalProgressPercent,
  readGoalListView,
  type GoalListView
} from '../domain/goals-list.logic';
import type {
  ActionMode,
  CollectionGoalAttributionPayload,
  CollectionGoalView,
  GoalForm
} from '../domain/collection-goals-page.types';
import { CollectionGoalCardComponent } from '../components/collection-goal-card.component';
import { CollectionGoalDetailsDialogComponent } from '../components/collection-goal-details-dialog.component';
import { CollectionGoalActionDialogComponent } from '../components/collection-goal-action-dialog.component';
import { CollectionGoalAttributionDialogComponent } from '../components/collection-goal-attribution-dialog.component';
import { CollectionGoalFormDialogComponent } from '../components/collection-goal-form-dialog.component';

import { PageHeaderComponent } from '../../../shared/ui/page-header.component';
import { ConfirmationService } from '../../../core/confirmation.service';
import { StatusBadgeComponent } from '../../../shared/ui/status-badge.component';

@Component({
  standalone: true,
  imports: [StatusBadgeComponent, PageHeaderComponent, 
    CommonModule,
    FormsModule,
    IconComponent,
    MonthPickerComponent,
    PaginationBarComponent,
    CollectionGoalCardComponent,
    CollectionGoalDetailsDialogComponent,
    CollectionGoalActionDialogComponent,
    CollectionGoalAttributionDialogComponent,
    CollectionGoalFormDialogComponent
  ],
  templateUrl: './collection-goals.page.html',
  styleUrl: './collection-goals.page.scss'
})
export class CollectionGoalsPage implements OnInit {
  private readonly collectionGoalsApi = inject(CollectionGoalsApiService);
  private readonly confirmation = inject(ConfirmationService);
  private readonly session = inject(SessionService);
  private readonly toast = inject(ToastService);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly destroyRef = inject(DestroyRef);

  readonly icons = {
    ChevronLeft, ChevronRight, CircleAlert, Flag, Plus, RefreshCw,
    LayoutGrid, Table2, Rows3
  };
  /** Estados por los que se filtra, con «Todos» delante. */
  readonly statusFilters: { value: string; label: string }[] = [
    { value: '', label: 'Todos' },
    { value: 'ACTIVE', label: 'Activas' },
    { value: 'DRAFT', label: 'Borradores' },
    { value: 'CLOSED', label: 'Cerradas' },
    { value: 'CANCELED', label: 'Canceladas' }
  ];
  readonly listViews = GOAL_LIST_VIEWS;
  readonly viewIcons: Record<
    GoalListView, typeof LayoutGrid | typeof Table2 | typeof Rows3
  > = { CARDS: LayoutGrid, TABLE: Table2, COMPACT: Rows3 };
  readonly statusText = statusLabel;
  readonly scopeText = scopeLabel;
  readonly metricText = metricLabel;
  readonly money = moneyText;

  listView: GoalListView = 'CARDS';
  readonly scopes: CollectionGoalScope[] = [
    'ORGANIZATION',
    'COLLECTOR',
    'USER',
    'TEAM',
    'BRANCH',
    'SEGMENT',
    'PRODUCT',
    'GEOGRAPHY'
  ];

  options: CollectionGoalOptions | null = null;
  goals: CollectionGoalView[] = [];
  operationalDate = '';
  filters = { month: '', status: '' };
  page = 1;
  total = 0;
  totalPages = 1;
  loading = false;
  error = '';
  busyId = '';
  showForm = false;
  saving = false;
  editingId = '';
  createdGoal: CollectionGoal | null = null;
  formError = '';
  form = this.emptyForm();
  actionGoal: CollectionGoal | null = null;
  actionMode: ActionMode = 'CANCEL';
  actionError = '';
  detailGoal: CollectionGoal | null = null;
  detail: CollectionGoalDetailsResponse | null = null;
  detailLoading = false;
  detailError = '';
  detailFilterError = '';
  detailPage = 1;
  detailFilters = createEmptyDetailFilters();
  appliedDetailFilters = createEmptyDetailFilters();
  attributionPayment:
    CollectionGoalDetailsResponse['items'][number] | null = null;
  attributionError = '';
  attributionSaving = false;
  private listMonthInitialized = false;
  private reloadRequested = false;

  get canManage(): boolean {
    return this.session.hasPermission('collection-goals.manage');
  }

  ngOnInit(): void {
    this.listView = readGoalListView(this.leerVista());
    this.load();
  }

  /*
   * El almacenamiento del navegador puede fallar —modo privado, permisos del
   * sitio— y quedarse sin recordar la vista no es motivo para no dibujar la
   * pantalla: se sigue con fichas.
   */
  private leerVista(): string | null {
    try {
      return localStorage.getItem(GOAL_LIST_VIEW_STORAGE_KEY);
    } catch {
      return null;
    }
  }

  load(): void {
    if (this.loading) {
      this.reloadRequested = true;
      return;
    }
    this.loading = true;
    this.error = '';
    this.collectionGoalsApi.collectionGoalOptions().pipe(
      switchMap((options) => {
        this.options = options;
        this.operationalDate = options.operationalDate;
        if (!this.listMonthInitialized) {
          if (!this.filters.month && options.operationalDate) {
            this.filters.month = options.operationalDate.slice(0, 7);
          }
          this.listMonthInitialized = true;
        }
        return this.collectionGoalsApi.collectionGoals(
          this.filters.month,
          this.filters.status,
          this.page,
          25
        ).pipe(map((goals) => ({ options, goals })));
      }),
      takeUntilDestroyed(this.destroyRef),
      finalize(() => {
        this.loading = false;
        if (this.destroyRef.destroyed) return;
        this.cdr.detectChanges();
        if (this.reloadRequested) {
          this.reloadRequested = false;
          this.load();
        }
      })
    ).subscribe({
      next: ({ options, goals }) => {
        this.options = options;
        this.operationalDate = goals.operationalDate;
        this.goals = goals.items;
        this.total = goals.pagination.total;
        this.totalPages = goals.pagination.totalPages;
      },
      error: (response) => {
        this.error = this.message(
          response,
          'No pudimos cargar las metas mensuales.'
        );
      }
    });
  }

  applyFilters(): void {
    this.page = 1;
    this.load();
  }

  setStatus(status: string): void {
    if (this.filters.status === status) return;
    this.filters.status = status;
    this.applyFilters();
  }

  setListView(view: GoalListView): void {
    if (view === this.listView) return;
    this.listView = view;
    try {
      localStorage.setItem(GOAL_LIST_VIEW_STORAGE_KEY, view);
    } catch {
      // Preferencia de presentación: perderla no cambia ningún dato.
    }
  }

  /** El porcentaje de avance, acotado para la barra y el rótulo. */
  goalPercentage(goal: CollectionGoalView): number {
    return goalProgressPercent(goal.progress?.percentage);
  }

  /** Adelantada, en ritmo o atrasada respecto del tiempo transcurrido. */
  goalPace(goal: CollectionGoalView): keyof typeof GOAL_PACE_LABELS {
    return goalPace(
      goal.progress?.percentage,
      goal.progress?.elapsedDays,
      goal.progress?.totalDays
    );
  }

  goalPaceLabel(goal: CollectionGoalView): string {
    return GOAL_PACE_LABELS[this.goalPace(goal)];
  }

  clearFilters(): void {
    this.filters = { month: '', status: '' };
    this.applyFilters();
  }

  go(page: number): void {
    if (page < 1 || page > this.totalPages) return;
    this.page = page;
    this.load();
  }

  openCreate(event?: Event): void {
    if (this.saving) return;
    // Safari does not focus buttons on mouse click; give the dialog a
    // concrete origin so its existing focus restoration also works there.
    if (event?.currentTarget instanceof HTMLElement) {
      event.currentTarget.focus({ preventScroll: true });
    }
    this.createdGoal = null;
    this.editingId = '';
    this.formError = '';
    this.form = this.emptyForm();
    this.showForm = true;
  }

  openEdit(goal: CollectionGoal): void {
    if (this.saving) return;
    this.createdGoal = null;
    this.editingId = goal.id;
    this.formError = '';
    this.form = createGoalForm(goal);
    this.showForm = true;
  }

  closeForm(): void {
    if (this.saving) return;
    this.showForm = false;
  }

  save(form: GoalForm): void {
    if (this.saving) return;
    const requirement = goalFormRequirementMessage(form, this.operationalDate);
    if (requirement) {
      this.formError = requirement;
      return;
    }
    const editing = Boolean(this.editingId);
    this.saving = true;
    this.formError = '';
    const body = {
      name: form.name,
      month: form.month,
      currency: form.currency,
      metricType: form.metricType,
      targetValue: form.targetValue,
      scopeType: form.scopeType,
      scopeUserId: form.scopeUserId || null,
      scopeTargetId: form.scopeTargetId || null,
      branchIds: form.scopeType === 'BRANCH' ? form.branchIds : [],
      segmentId: form.segmentId || null,
      productId: form.productId || null,
      geography: form.scopeType === 'GEOGRAPHY'
        ? {
            province: form.province.trim(),
            municipality: form.municipality.trim(),
            sector: form.sector.trim()
          }
        : {},
      metricConfig: {
        agingBucketCodes: form.agingBucketCodes
      },
      startsOn: form.startsOn,
      endsOn: form.endsOn,
      observations: form.observations,
      ...(!this.editingId ? { status: form.status } : {})
    };
    const request = this.editingId
      ? this.collectionGoalsApi.updateCollectionGoal(this.editingId, body)
      : this.collectionGoalsApi.createCollectionGoal(body);
    request.pipe(
      takeUntilDestroyed(this.destroyRef),
      finalize(() => {
        this.saving = false;
        this.cdr.detectChanges();
      })
    ).subscribe({
      next: (saved) => {
        // A confirmed save closes directly; manual cancellation stays blocked
        // until the request completes. finalize runs after this callback.
        this.showForm = false;
        if (!editing) {
          this.createdGoal = saved;
          this.filters.month = saved.month.slice(0, 7);
          if (this.filters.status !== saved.status) this.filters.status = '';
          this.page = 1;
        }
        this.toast.success(editing
          ? 'Meta actualizada correctamente.'
          : form.status === 'ACTIVE'
            ? 'La meta fue creada y se incluyeron los cobros realizados anteriormente dentro del mes.'
            : 'Meta creada correctamente.');
        this.cdr.markForCheck();
        this.load();
      },
      error: (response) => {
        this.formError = this.message(
          response,
          'No pudimos guardar la meta.'
        );
      }
    });
  }

  async activate(goal: CollectionGoal): Promise<void> {
    if (!this.canActivate(goal) || this.busyId) return;
    const confirmado = await this.confirmation.ask({
      title: 'Confirmar activación de la meta',
      message: 'La meta pasa a estar activa y empieza a medir.',
      detail: 'Su cartera inicial queda congelada en este momento.',
      confirmLabel: 'Activar meta'
    });
    if (!confirmado) return;
    this.busyId = goal.id;
    this.collectionGoalsApi.activateCollectionGoal(goal.id).pipe(
      takeUntilDestroyed(this.destroyRef),
      finalize(() => {
        this.busyId = '';
        this.cdr.detectChanges();
      })
    ).subscribe({
      next: () => {
        this.toast.success('Meta activada y cartera inicial congelada.');
        this.load();
      },
      error: (response) => {
        this.toast.error(this.message(response, 'No pudimos activar la meta.'));
      }
    });
  }

  openAction(goal: CollectionGoal, mode: ActionMode): void {
    this.actionGoal = goal;
    this.actionMode = mode;
    this.actionError = '';
  }

  closeAction(): void {
    if (this.saving) return;
    this.actionGoal = null;
  }

  async confirmAction(reason: string): Promise<void> {
    const goal = this.actionGoal;
    if (!goal || reason.trim().length < REASON_MIN_LENGTH || this.saving) return;
    // Cerrar congela el resultado; anular la retira. Ninguna de las dos se
    // deshace, y el motivo ya escrito no sustituye a confirmar la acción.
    const cerrar = this.actionMode === 'CLOSE';
    const confirmado = await this.confirmation.ask({
      title: cerrar ? 'Confirmar cierre de la meta' : 'Confirmar anulación de la meta',
      message: cerrar
        ? `Se cerrará «${goal.name}» con el resultado alcanzado.`
        : `Se anulará «${goal.name}».`,
      detail: cerrar
        ? 'El resultado queda congelado; los cobros posteriores se ven como '
          + 'ajustes, no cambian la cifra.'
        : 'Deja de medir y no se puede reactivar.',
      confirmLabel: cerrar ? 'Cerrar meta' : 'Anular meta',
      tone: 'danger'
    });
    if (!confirmado) return;
    this.saving = true;
    this.actionError = '';
    const request = this.actionMode === 'CLOSE'
      ? this.collectionGoalsApi.closeCollectionGoal(goal.id, reason.trim())
      : this.collectionGoalsApi.cancelCollectionGoal(goal.id, reason.trim());
    request.pipe(
      takeUntilDestroyed(this.destroyRef),
      finalize(() => {
        this.saving = false;
        this.cdr.detectChanges();
      })
    ).subscribe({
      next: () => {
        const action = this.actionMode === 'CLOSE' ? 'cerrada' : 'cancelada';
        this.actionGoal = null;
        this.toast.success(`Meta ${action} correctamente.`);
        this.load();
      },
      error: (response) => {
        this.actionError = this.message(
          response,
          'No pudimos completar la acción.'
        );
      }
    });
  }

  filterMonthChanged(month: string): void {
    if (this.filters.month === month) return;
    this.filters.month = month;
    this.applyFilters();
  }

  goalsFoundLabel(): string {
    return collectionGoalsFoundLabel(this.total);
  }

  canActivate(goal: CollectionGoal): boolean {
    return canActivateGoal(goal, this.operationalDate);
  }

  refreshGoal(goal: CollectionGoal): void {
    if (this.busyId) return;
    this.busyId = goal.id;
    this.collectionGoalsApi.refreshCollectionGoal(goal.id).pipe(
      takeUntilDestroyed(this.destroyRef),
      finalize(() => {
        this.busyId = '';
        this.cdr.detectChanges();
      })
    ).subscribe({
      next: (progress) => {
        goal.progress = progress;
        this.toast.success('Resultado actualizado con los cobros y reversos vigentes.');
      },
      error: (response) => {
        this.toast.error(this.message(response, 'No pudimos actualizar la meta.'));
      }
    });
  }

  openDetails(goal: CollectionGoal): void {
    this.detailGoal = goal;
    this.detail = null;
    this.detailError = '';
    this.detailFilterError = '';
    this.detailPage = 1;
    this.detailFilters = createEmptyDetailFilters(goal);
    this.appliedDetailFilters = { ...this.detailFilters };
    this.loadDetails();
  }

  closeDetails(): void {
    this.detailGoal = null;
    this.detail = null;
    this.detailError = '';
    this.detailFilterError = '';
  }

  applyDetailFilters(): void {
    if (!this.detailGoal || this.detailLoading) return;
    const validation = this.detailFiltersValidation();
    if (validation) {
      this.detailFilterError = validation;
      return;
    }
    this.detailFilterError = '';
    this.detailFilters.search = this.detailFilters.search.trim();
    this.appliedDetailFilters = { ...this.detailFilters };
    this.detailPage = 1;
    this.loadDetails();
  }

  clearDetailFilters(): void {
    if (!this.detailGoal || this.detailLoading) return;
    this.detailFilters = createEmptyDetailFilters(this.detailGoal);
    this.appliedDetailFilters = { ...this.detailFilters };
    this.detailFilterError = '';
    this.detailPage = 1;
    this.loadDetails();
  }

  retryDetails(): void {
    this.loadDetails();
  }

  goDetail(page: number): void {
    if (
      this.detailLoading
      || !this.detail
      || page < 1
      || page > this.detail.pagination.totalPages
    ) return;
    this.detailPage = page;
    this.loadDetails();
  }

  openAttribution(
    payment: CollectionGoalDetailsResponse['items'][number]
  ): void {
    this.attributionPayment = payment;
    this.attributionError = '';
  }

  closeAttribution(): void {
    if (this.attributionSaving) return;
    this.attributionPayment = null;
  }

  async confirmAttribution(payload: CollectionGoalAttributionPayload): Promise<void> {
    const payment = this.attributionPayment;
    if (!payment || this.attributionSaving) return;
    const confirmado = await this.confirmation.ask({
      title: 'Confirmar regularización',
      message: 'Se reasignará la atribución de los pagos de esta meta.',
      detail: 'Cambia a quién se le acredita el cobro. Queda auditado.',
      confirmLabel: 'Regularizar',
      tone: 'danger'
    });
    if (!confirmado) return;
    this.attributionSaving = true;
    this.attributionError = '';
    this.collectionGoalsApi.regularizeCollectionGoalPaymentAttribution(
      payment.paymentId,
      payload
    ).pipe(
      takeUntilDestroyed(this.destroyRef),
      finalize(() => {
        this.attributionSaving = false;
        this.cdr.detectChanges();
      })
    ).subscribe({
      next: () => {
        this.toast.success('Atribución actualizada y auditada.');
        this.attributionPayment = null;
        this.loadDetails();
        this.load();
      },
      error: (response) => {
        this.attributionError = this.message(
          response,
          'No pudimos actualizar la atribución del pago.'
        );
      }
    });
  }

  private emptyForm(): GoalForm {
    const operational = this.options?.operationalDate || this.operationalDate;
    return createEmptyGoalForm(
      operational,
      this.options?.currencies?.[0] || ''
    );
  }

  private message(response: unknown, fallback: string): string {
    return apiErrorMessage(response, fallback);
  }

  private loadDetails(): void {
    if (!this.detailGoal || this.detailLoading) return;
    this.detailLoading = true;
    this.detailError = '';
    this.collectionGoalsApi.collectionGoalDetails(this.detailGoal.id, {
      ...this.appliedDetailFilters,
      page: this.detailPage,
      limit: 25
    }).pipe(
      takeUntilDestroyed(this.destroyRef),
      finalize(() => {
        this.detailLoading = false;
        this.cdr.detectChanges();
      })
    ).subscribe({
      next: (detail) => {
        this.detail = detail;
      },
      error: (response) => {
        this.detailError = this.message(
          response,
          'No pudimos cargar el detalle de esta meta.'
        );
      }
    });
  }

  private detailFiltersValidation(): string {
    return detailFiltersValidation(this.detailFilters, this.detailGoal);
  }

}
