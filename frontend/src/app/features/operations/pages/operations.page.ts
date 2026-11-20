import { QuantityPipe } from '../../../shared/format/format.pipes';
import { AppDatePipe } from '../../../shared/format/format.pipes';
import { LabelPipe } from '../../../shared/format/format.pipes';
import {
  ChangeDetectorRef,
  Component,
  DestroyRef,
  inject,
  OnInit
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  SENSITIVE_REASON_MIN_LENGTH
} from '../../../shared/utils/reason';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';
import { finalize } from 'rxjs';
import {
  LucideCalendarCheck as CalendarCheck,
  LucideCircleAlert as CircleAlert,
  LucideListChecks as ListChecks,
  LucideRefreshCw as RefreshCw,
  LucideScale as Scale
} from '@lucide/angular';
import { IconComponent } from '../../../shared/ui/icon.component';
import { SessionService } from '../../../core/session.service';
import { ToastService } from '../../../core/toast.service';
import { apiErrorMessage } from '../../../shared/utils/ui-error';
import { OperationsApiService } from '../data-access/operations-api.service';
import type {
  JobPage,
  OperationalAlert,
  OperationalDay,
  OperationalClosingRound,
  PendingWork,
  ReconciliationPage
} from '../models/operations.models';
import { ConfirmationService } from '../../../core/confirmation.service';
import { AccessibleTablesDirective } from '../../../shared/ui/accessible-tables.directive';
import { StatusBadgeComponent } from '../../../shared/ui/status-badge.component';

/**
 * Centro operativo: lo que queda por hacer, las inconsistencias financieras y
 * el cierre de la fecha operativa.
 *
 * No calcula nada. Los importes, los conteos y los bloqueos vienen resueltos
 * del backend, que es la autoridad; aquí solo se muestran y se enlaza al
 * registro correspondiente.
 */
import { PageHeaderComponent } from '../../../shared/ui/page-header.component';

@Component({
  standalone: true,
  imports: [QuantityPipe, AppDatePipe, LabelPipe, PageHeaderComponent, CommonModule, FormsModule,
    IconComponent, AccessibleTablesDirective, StatusBadgeComponent],
  templateUrl: './operations.page.html',
  styleUrl: './operations.page.scss'
})
export class OperationsPage implements OnInit {
  private readonly api = inject(OperationsApiService);
  private readonly confirmation = inject(ConfirmationService);
  private readonly toast = inject(ToastService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly destroyRef = inject(DestroyRef);
  readonly session = inject(SessionService);
  readonly icons = { ListChecks, Scale, CalendarCheck, RefreshCw, CircleAlert };

  work: PendingWork | null = null;
  findings: ReconciliationPage | null = null;
  day: OperationalDay | null = null;
  closingRounds: OperationalClosingRound[] | null = null;
  loadingRounds = false;
  roundsError = '';
  hasOlderRounds = false;
  private roundsRequest = 0;
  jobs: JobPage | null = null;
  alerts: OperationalAlert[] = [];

  loadingWork = false;
  loadingFindings = false;
  loadingDay = false;
  loadingJobs = false;
  loadingAlerts = false;
  detecting = false;
  closing = false;

  severityFilter = '';
  closingNotes = '';
  acknowledgePending = false;
  reopenReason = '';
  error = '';
  activeSection: OperationsWorkspaceSection = 'today';
  private readonly loadedSections = new Set<OperationsWorkspaceSection>();

  get sections(): readonly OperationsWorkspaceNavigationItem[] {
    const sections: OperationsWorkspaceNavigationItem[] = [
      { id: 'today', label: 'Hoy', description: 'Pendientes y estado del día', visible: true },
      {
        id: 'reconciliation', label: 'Conciliación',
        description: 'Inconsistencias financieras', visible: this.canSeeReconciliation
      },
      {
        id: 'operational-day', label: 'Fecha operativa',
        description: 'Cierre y reapertura', visible: this.canSeeReconciliation
      },
      {
        id: 'supervision', label: 'Supervisión',
        description: 'Alertas y trabajos del sistema', visible: this.canSeeOperations
      }
    ];
    return sections.filter((section) => section.visible);
  }

  get activeSectionDescription(): string {
    return this.sections.find((section) => section.id === this.activeSection)?.description ?? '';
  }

  get activeLoading(): boolean {
    switch (this.activeSection) {
      case 'today': return this.loadingWork || this.loadingDay;
      case 'reconciliation': return this.loadingFindings;
      case 'operational-day': return this.loadingDay;
      case 'supervision': return this.loadingAlerts || this.loadingJobs;
    }
  }

  ngOnInit(): void {
    this.route.queryParamMap.pipe(
      takeUntilDestroyed(this.destroyRef)
    ).subscribe((params) => {
      const requested = params.get('vista');
      // La severidad llega junto a la sección cuando se entra desde el panel
      // de trabajo pendiente: «3 alertas operativas críticas» abre
      // /operaciones?vista=supervision&severidad=CRITICAL. Sin esto, la
      // sección se abría con todas las alertas y había que filtrar a mano lo
      // que el aviso ya había señalado.
      const severidad = params.get('severidad') ?? '';
      if (severidad) this.severityFilter = severidad;
      this.activateSection(this.isSection(requested) ? requested : 'today');
    });
  }

  selectSection(section: OperationsWorkspaceSection): void {
    if (!this.isSection(section)) return;
    void this.router.navigate([], {
      relativeTo: this.route,
      queryParams: { vista: section === 'today' ? null : section },
      queryParamsHandling: 'merge'
    });
  }

  onTabKeydown(event: KeyboardEvent, index: number): void {
    const sections = this.sections;
    let next: number;
    switch (event.key) {
      case 'Home': next = 0; break;
      case 'End': next = sections.length - 1; break;
      case 'ArrowRight': next = (index + 1) % sections.length; break;
      case 'ArrowLeft': next = (index + sections.length - 1) % sections.length; break;
      default: return;
    }
    event.preventDefault();
    const tabs = (event.currentTarget as HTMLElement).parentElement?.querySelectorAll<HTMLButtonElement>('[role="tab"]');
    tabs?.[next]?.focus();
    this.selectSection(sections[next].id);
  }

  refreshActiveSection(): void {
    switch (this.activeSection) {
      case 'today':
        this.loadWork();
        if (this.canSeeReconciliation) this.loadDay();
        break;
      case 'reconciliation': this.loadFindings(); break;
      case 'operational-day': this.loadDay(); break;
      case 'supervision':
        this.loadAlerts();
        this.loadJobs();
        break;
    }
  }

  private activateSection(section: OperationsWorkspaceSection): void {
    this.activeSection = section;
    if (this.loadedSections.has(section)) return;
    this.loadedSections.add(section);
    switch (section) {
      case 'today':
        this.loadWork();
        if (this.canSeeReconciliation) {
          this.loadDay();
          this.loadedSections.add('operational-day');
        }
        break;
      case 'reconciliation': this.loadFindings(); break;
      case 'operational-day': this.loadDay(); break;
      case 'supervision':
        this.loadAlerts();
        this.loadJobs();
        break;
    }
  }

  private isSection(value: string | null): value is OperationsWorkspaceSection {
    return this.sections.some((section) => section.id === value);
  }

  get canSeeReconciliation(): boolean {
    return this.session.hasPermission('reconciliation.view');
  }

  /** Trabajos y alertas son administración de la empresa, no de cartera. */
  get canSeeOperations(): boolean {
    return this.session.hasPermission('organization.view');
  }

  get canManageOperations(): boolean {
    return this.session.hasPermission('organization.manage');
  }

  get canRunDetection(): boolean {
    return this.session.hasPermission('reconciliation.run');
  }

  get canCloseDay(): boolean {
    return this.day?.capabilities?.canClose === true;
  }

  get canReopenDay(): boolean {
    return this.day?.capabilities?.canReopen === true;
  }

  get dayIsClosed(): boolean {
    return this.day?.closure?.status === 'CLOSED';
  }

  loadWork(): void {
    this.loadingWork = true;
    this.api.pendingWork().pipe(finalize(() => {
      this.loadingWork = false;
      this.cdr.detectChanges();
    })).subscribe({
      next: (work) => { this.work = work; },
      error: (error) => {
        this.error = apiErrorMessage(error, 'No pudimos cargar tus pendientes.');
      }
    });
  }

  loadFindings(): void {
    this.loadingFindings = true;
    this.api.findings(
      this.severityFilter ? { severity: this.severityFilter } : {}
    ).pipe(finalize(() => {
      this.loadingFindings = false;
      this.cdr.detectChanges();
    })).subscribe({
      next: (page) => { this.findings = page; },
      error: (error) => {
        this.error = apiErrorMessage(
          error, 'No pudimos cargar las inconsistencias.'
        );
      }
    });
  }

  loadDay(): void {
    this.roundsRequest++;
    this.loadingRounds = false;
    this.day = null;
    this.closingRounds = null;
    this.roundsError = '';
    this.hasOlderRounds = false;
    this.loadingDay = true;
    this.api.operationalDay().pipe(finalize(() => {
      this.loadingDay = false;
      this.cdr.detectChanges();
    })).subscribe({
      next: (day) => { this.day = day; },
      error: (error) => {
        this.error = apiErrorMessage(
          error, 'No pudimos cargar el estado del día.'
        );
      }
    });
  }

  loadClosingRounds(older = false): void {
    if (!this.day || this.loadingRounds) return;
    this.loadingRounds = true;
    this.roundsError = '';
    const request = ++this.roundsRequest;
    const before = older ? this.closingRounds?.at(-1)?.roundNumber : undefined;
    this.api.closingRounds(this.day.operationalDate, before).pipe(
      takeUntilDestroyed(this.destroyRef),
      finalize(() => { if (request === this.roundsRequest) { this.loadingRounds = false; this.cdr.detectChanges(); } })
    ).subscribe({
      next: rounds => {
        if (request !== this.roundsRequest) return;
        this.closingRounds = older ? [...(this.closingRounds ?? []), ...rounds] : rounds;
        this.hasOlderRounds = rounds.length === 30;
      },
      error: error => { if (request === this.roundsRequest) this.roundsError = apiErrorMessage(error, 'No pudimos consultar las rondas de cierre.'); }
    });
  }

  /** Detectar es de solo lectura: nunca corrige un importe confirmado. */
  runDetection(): void {
    if (this.detecting) return;
    this.detecting = true;
    this.api.runDetection().pipe(finalize(() => {
      this.detecting = false;
      this.cdr.detectChanges();
    })).subscribe({
      next: (result) => {
        this.toast.success(
          result.detected === 0
            ? 'Sin inconsistencias: todo cuadra.'
            : `${result.detected} inconsistencias detectadas.`
        );
        this.loadFindings();
        this.loadWork();
      },
      error: (error) => {
        this.toast.error(
          apiErrorMessage(error, 'No pudimos ejecutar la detección.')
        );
      }
    });
  }

  async closeDay(): Promise<void> {
    if (this.closing || !this.day || !this.canCloseDay) return;
    /*
     * Cerrar el día rechaza cualquier operación nueva con esa fecha
     * operativa. Reabrirlo existe, pero deja rastro y no es rutina.
     */
    const confirmado = await this.confirmation.ask({
      title: 'Confirmar cierre del día',
      message: `Se cerrará la fecha operativa ${this.day.operationalDate}.`,
      detail: 'A partir del cierre, ninguna operación puede registrarse con '
        + 'esa fecha. Reabrir queda registrado en la auditoría.',
      confirmLabel: 'Cerrar día',
      tone: 'danger'
    });
    if (!confirmado) return;
    this.closing = true;
    this.error = '';
    this.api.closeDay({
      operationalDate: this.day.operationalDate,
      notes: this.closingNotes.trim() || undefined,
      acknowledgePending: this.acknowledgePending
    }).pipe(finalize(() => {
      this.closing = false;
      this.cdr.detectChanges();
    })).subscribe({
      next: () => {
        this.toast.success('Fecha operativa cerrada.');
        this.closingNotes = '';
        this.acknowledgePending = false;
        this.loadDay();
      },
      error: (error) => {
        this.error = apiErrorMessage(error, 'No pudimos cerrar la fecha.');
      }
    });
  }

  async reopenDay(): Promise<void> {
    if (this.closing || !this.day || !this.canReopenDay) return;
    if (this.reopenReason.trim().length < 10) {
      this.error = `Explica el motivo de la reapertura con al menos ${SENSITIVE_REASON_MIN_LENGTH} caracteres.`;
      return;
    }
    const confirmado = await this.confirmation.ask({
      title: 'Confirmar reapertura del día',
      message: `Se reabrirá la fecha operativa ${this.day.operationalDate}.`,
      detail: 'Volverán a admitirse operaciones con esa fecha. La reapertura y '
        + 'su motivo quedan en la auditoría.',
      confirmLabel: 'Reabrir día',
      tone: 'danger'
    });
    if (!confirmado) return;
    this.closing = true;
    this.error = '';
    this.api.reopenDay({
      operationalDate: this.day.operationalDate,
      reason: this.reopenReason.trim()
    }).pipe(finalize(() => {
      this.closing = false;
      this.cdr.detectChanges();
    })).subscribe({
      next: () => {
        this.toast.success('Fecha operativa reabierta.');
        this.reopenReason = '';
        this.loadDay();
      },
      error: (error) => {
        this.error = apiErrorMessage(error, 'No pudimos reabrir la fecha.');
      }
    });
  }

  loadJobs(): void {
    this.loadingJobs = true;
    this.api.jobs().pipe(finalize(() => {
      this.loadingJobs = false;
      this.cdr.detectChanges();
    })).subscribe({
      next: (page) => { this.jobs = page; },
      error: () => { this.jobs = null; }
    });
  }

  loadAlerts(): void {
    this.loadingAlerts = true;
    this.api.alerts({ status: 'OPEN' }).pipe(finalize(() => {
      this.loadingAlerts = false;
      this.cdr.detectChanges();
    })).subscribe({
      next: (alerts) => { this.alerts = alerts; },
      error: () => { this.alerts = []; }
    });
  }

  /**
   * Reconocer deja constancia de que alguien la vio; resolver la cierra hasta
   * que el problema vuelva a aparecer.
   */
  async decideAlert(alertId: string, resolve: boolean): Promise<void> {
    const confirmado = await this.confirmation.ask({
      title: 'Confirmar decisión sobre la alerta',
      message: 'Se registrará tu decisión sobre esta alerta operativa.',
      detail: 'Queda en la auditoría con tu nombre y la fecha.',
      confirmLabel: 'Registrar decisión'
    });
    if (!confirmado) return;
    this.api.decideAlert(alertId, resolve).subscribe({
      next: () => {
        this.toast.success(resolve ? 'Alerta resuelta.' : 'Alerta reconocida.');
        this.loadAlerts();
        this.loadWork();
      },
      error: (error) => {
        this.toast.error(
          apiErrorMessage(error, 'No pudimos actualizar la alerta.')
        );
      }
    });
  }

  /** Cada tarea lleva a su registro: el backend indica a dónde. */
  openWorkItem(route: string): void {
    const [path, query] = route.split('?');
    const params = Object.fromEntries(new URLSearchParams(query ?? ''));
    this.router.navigate([path], { queryParams: params });
  }

  findingLabel(findingType: string): string {
    return FINDING_LABELS[findingType] ?? findingType;
  }
}

type OperationsWorkspaceSection =
  | 'today'
  | 'reconciliation'
  | 'operational-day'
  | 'supervision';

type OperationsWorkspaceNavigationItem = {
  id: OperationsWorkspaceSection;
  label: string;
  description: string;
  visible: boolean;
};

/**
 * Nombres legibles de cada hallazgo. El backend devuelve el código estable;
 * la traducción vive aquí para que cambiarla no toque la lógica.
 */
const FINDING_LABELS: Record<string, string> = {
  PAYMENT_WITHOUT_ALLOCATION: 'Pago sin distribución',
  ALLOCATION_SUM_MISMATCH: 'La distribución no suma el pago',
  ALLOCATION_BREAKDOWN_MISMATCH: 'Las partes no suman su total',
  PAYMENT_WITHOUT_RECEIPT: 'Pago sin recibo',
  RECEIPT_WITHOUT_CONFIRMED_PAYMENT: 'Recibo sin pago confirmado',
  SCHEDULE_TOTAL_MISMATCH: 'La amortización no cuadra',
  INSTALLMENT_OVERPAID: 'Cuota cobrada de más',
  DISBURSED_WITHOUT_CONFIRMATION: 'Préstamo activo sin desembolso confirmado'
};
