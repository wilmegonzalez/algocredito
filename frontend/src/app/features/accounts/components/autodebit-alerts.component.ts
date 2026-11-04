import { CommonModule } from '@angular/common';
import { ChangeDetectionStrategy, ChangeDetectorRef, Component, DestroyRef, EventEmitter, inject, OnInit, Output } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { RouterLink } from '@angular/router';
import { LucideX as X } from '@lucide/angular';
import { finalize } from 'rxjs';
import { ConfirmationService } from '../../../core/confirmation.service';
import { ToastService } from '../../../core/toast.service';
import { AccessibleDialogDirective } from '../../../shared/ui/accessible-dialog.directive';
import { IconComponent } from '../../../shared/ui/icon.component';
import { StatusBadgeComponent } from '../../../shared/ui/status-badge.component';
import { apiErrorMessage } from '../../../shared/utils/ui-error';
import { AccountsApi } from '../accounts-api.service';
import {
  AUTODEBIT_ALERT_CATEGORY_LABELS, AUTODEBIT_ALERT_EVENT_LABELS, AUTODEBIT_ALERT_KIND_LABELS, AUTODEBIT_ALERT_PRIORITY_LABELS,
  AUTODEBIT_ALERT_RESOLUTION_LABELS, AUTODEBIT_ALERT_STATUS_LABELS, AUTODEBIT_EXECUTION_STATUS_LABELS, AUTODEBIT_OUTCOME_LABELS,
  autoDebitAlertPriorityTone, autoDebitAlertStatusTone, formatMoneyText
} from '../accounts.labels';
import type { AutoDebitAlert, AutoDebitAlertDetail, AutoDebitAlertSummary, AutoDebitAlertView } from '../accounts.models';

const VIEWS: Array<{ view: AutoDebitAlertView; label: string; count: keyof AutoDebitAlertSummary | null }> = [
  { view: 'PENDING', label: 'Pendientes', count: 'pending' },
  { view: 'FAILED', label: 'Débitos fallidos', count: 'failed' },
  { view: 'EXHAUSTED', label: 'Reintentos agotados', count: 'exhausted' },
  { view: 'TECHNICAL', label: 'Incidentes técnicos', count: 'technical' },
  { view: 'OVERDUE', label: 'Sin procesar', count: 'overdue' },
  { view: 'ATTENDED', label: 'Atendidas', count: 'attended' }
];

/**
 * Bandeja de alertas operativas de débitos automáticos (172, cierre 2H-03).
 *
 * Muestra las ejecuciones que necesitan a una persona: débitos fallidos,
 * reintentos agotados, fallos técnicos repetidos y ejecuciones sin procesar a
 * tiempo. Reconocer o marcar atendida solo cambia la alerta: no reintenta, no
 * cobra ni confirma pagos (la cuota pendiente se gestiona por los medios
 * habituales). El servidor decide permisos, alcance y transiciones.
 */
@Component({
  selector: 'app-autodebit-alerts',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CommonModule, RouterLink, IconComponent, StatusBadgeComponent, AccessibleDialogDirective],
  templateUrl: './autodebit-alerts.component.html',
  styleUrl: './autodebit-alerts.component.scss'
})
export class AutoDebitAlertsComponent implements OnInit {
  private readonly api = inject(AccountsApi);
  private readonly toast = inject(ToastService);
  private readonly confirmation = inject(ConfirmationService);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly destroy = inject(DestroyRef);
  /** Pendientes con el alcance de quien consulta, para el contador de la pestaña. */
  @Output() readonly pendingChange = new EventEmitter<number>();
  /** Abre el seguimiento del débito (bandeja de débitos) de la alerta. */
  @Output() readonly followUp = new EventEmitter<string>();
  readonly views = VIEWS;
  readonly icons = { X };
  readonly money = formatMoneyText;
  readonly kindLabels = AUTODEBIT_ALERT_KIND_LABELS;
  readonly categoryLabels = AUTODEBIT_ALERT_CATEGORY_LABELS;
  readonly priorityLabels = AUTODEBIT_ALERT_PRIORITY_LABELS;
  readonly statusLabels = AUTODEBIT_ALERT_STATUS_LABELS;
  readonly resolutionLabels = AUTODEBIT_ALERT_RESOLUTION_LABELS;
  readonly eventLabels = AUTODEBIT_ALERT_EVENT_LABELS;
  readonly executionLabels = AUTODEBIT_EXECUTION_STATUS_LABELS;
  readonly outcomeLabels = AUTODEBIT_OUTCOME_LABELS;
  readonly priorityTone = autoDebitAlertPriorityTone;
  readonly statusTone = autoDebitAlertStatusTone;
  view: AutoDebitAlertView = 'PENDING';
  items: AutoDebitAlert[] = [];
  summary: AutoDebitAlertSummary | null = null;
  total = 0; page = 1; readonly pageSize = 20;
  detail: AutoDebitAlertDetail | null = null;
  loading = false; busy = false; error = '';

  ngOnInit() { this.load(); }

  load() {
    this.loading = true;
    this.api.autoDebitAlerts({ view: this.view, page: this.page, pageSize: this.pageSize })
      .pipe(finalize(() => { this.loading = false; this.cdr.markForCheck(); }), takeUntilDestroyed(this.destroy))
      .subscribe({
        next: page => {
          this.items = page.items; this.total = page.total; this.summary = page.summary;
          this.pendingChange.emit(page.summary.pending);
        },
        error: e => { this.items = []; this.total = 0; this.error = apiErrorMessage(e, 'No pudimos cargar las alertas de débitos automáticos.'); }
      });
  }
  setView(view: AutoDebitAlertView) { if (this.view !== view) { this.view = view; this.page = 1; this.error = ''; this.load(); } }
  go(page: number) { this.page = page; this.load(); }
  get pages() { return Math.max(1, Math.ceil(this.total / this.pageSize)); }

  open(alert: AutoDebitAlert) {
    this.api.autoDebitAlert(alert.id).pipe(finalize(() => this.cdr.markForCheck()), takeUntilDestroyed(this.destroy))
      .subscribe({
        next: detail => this.detail = detail,
        error: e => this.error = apiErrorMessage(e, 'No pudimos abrir la alerta.')
      });
  }
  close() { this.detail = null; }
  follow(executionId: string) { this.detail = null; this.followUp.emit(executionId); }
  backdrop(event: MouseEvent) { if (event.target === event.currentTarget) this.close(); }

  async decide(alert: AutoDebitAlert, action: 'acknowledge' | 'resolve') {
    if (this.busy) return;
    const note = await this.confirmation.askReason({
      title: action === 'resolve' ? 'Marcar alerta como atendida' : 'Reconocer alerta',
      message: action === 'resolve'
        ? 'La alerta se cierra con tu nota. No se reintenta el débito ni se cobra nada: la cuota pendiente se gestiona por los medios habituales.'
        : 'Indica que la alerta está en revisión. No se reintenta el débito ni se cobra nada.',
      confirmLabel: action === 'resolve' ? 'Marcar atendida' : 'Reconocer',
      tone: 'primary',
      reason: { label: action === 'resolve' ? 'Qué se hizo' : 'Nota (opcional)', minLength: action === 'resolve' ? 3 : 0, maxLength: 1000 }
    });
    if (note === null) return;
    this.busy = true; this.error = '';
    this.api.decideAutoDebitAlert(alert.id, action, alert.version, note.trim() || null)
      .pipe(finalize(() => { this.busy = false; this.cdr.markForCheck(); }), takeUntilDestroyed(this.destroy))
      .subscribe({
        next: updated => {
          this.toast.success(action === 'resolve' ? 'Alerta marcada como atendida.' : 'Alerta reconocida.');
          if (this.detail?.id === updated.id) this.open(updated);
          this.load();
        },
        error: e => { this.error = apiErrorMessage(e, 'No pudimos actualizar la alerta.'); this.load(); }
      });
  }
}
