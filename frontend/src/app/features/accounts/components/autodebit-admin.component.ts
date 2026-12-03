import { CommonModule } from '@angular/common';
import { ChangeDetectionStrategy, ChangeDetectorRef, Component, DestroyRef, inject, Input, OnInit, ViewChild } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { finalize } from 'rxjs';
import { UnsavedChangesDirective } from '../../../shared/ui/unsaved-changes.directive';
import { ConfirmationService } from '../../../core/confirmation.service';
import { SessionService } from '../../../core/session.service';
import { ToastService } from '../../../core/toast.service';
import { StatusBadgeComponent } from '../../../shared/ui/status-badge.component';
import { apiErrorMessage } from '../../../shared/utils/ui-error';
import { AccountsApi } from '../accounts-api.service';
import {
  AUTODEBIT_EXECUTION_STATUS_LABELS, AUTODEBIT_OUTCOME_LABELS, AUTODEBIT_WEEKEND_LABELS, autoDebitExecutionTone, formatMoneyText
} from '../accounts.labels';
import type { AutoDebitExecution, AutoDebitMandate, AutoDebitSettings } from '../accounts.models';
import { clientDisplayName } from '../../../shared/format/client-name';

/**
 * Débitos automáticos en Cuentas (171): configuración de la empresa (ventana,
 * reintentos, fines de semana y aprobación), mandatos por aprobar y cuotas que no
 * se pudieron debitar o esperan su cobro. Solo consulta y decide; el cobro lo
 * ejecuta el servidor.
 */
@Component({
  selector: 'app-autodebit-admin',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CommonModule, FormsModule, RouterLink, StatusBadgeComponent, UnsavedChangesDirective],
  templateUrl: './autodebit-admin.component.html',
  styleUrl: './autodebit-admin.component.scss'
})
export class AutoDebitAdminComponent implements OnInit {
  private readonly api = inject(AccountsApi);
  private readonly session = inject(SessionService);
  private readonly toast = inject(ToastService);
  private readonly confirmation = inject(ConfirmationService);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly destroy = inject(DestroyRef);
  @ViewChild(UnsavedChangesDirective) private formChanges?: UnsavedChangesDirective;
  @Input() allowChanges = true;
  @Input() mode: 'inbox' | 'settings' = 'inbox';
  readonly money = formatMoneyText;
  readonly executionLabels = AUTODEBIT_EXECUTION_STATUS_LABELS;
  readonly outcomeLabels = AUTODEBIT_OUTCOME_LABELS;
  readonly weekendLabels = AUTODEBIT_WEEKEND_LABELS;
  readonly executionTone = autoDebitExecutionTone;
  settings: AutoDebitSettings | null = null;
  draft: (AutoDebitSettings & { reason: string }) | null = null;
  pending: AutoDebitMandate[] = [];
  executions: AutoDebitExecution[] = [];
  view: 'FAILED' | 'OPEN' = 'FAILED';
  busy = false; error = '';

  get canConfigure() { return this.allowChanges && this.session.hasPermission('accounts.autodebit.configure'); }
  get canApprove() { return this.allowChanges && this.session.hasPermission('accounts.autodebit.approve'); }

  ngOnInit() {
    if (this.mode === 'settings') this.loadSettings();
    else { this.loadPending(); this.loadExecutions(); }
  }

  loadSettings() {
    this.api.autoDebitSettings().pipe(finalize(() => this.cdr.markForCheck()), takeUntilDestroyed(this.destroy)).subscribe({
      next: settings => { this.settings = settings; this.draft = { ...settings, reason: '' }; },
      error: e => this.error = apiErrorMessage(e, 'No pudimos cargar la configuración de débitos automáticos.')
    });
  }
  get windowValid() { return !!this.draft && this.draft.windowStart < this.draft.windowEnd; }
  save() {
    const draft = this.draft;
    if (!this.canConfigure || !draft || this.busy || !this.windowValid || draft.reason.trim().length < 3) return;
    this.busy = true;
    this.api.saveAutoDebitSettings({ enabled: draft.enabled, windowStart: draft.windowStart, windowEnd: draft.windowEnd,
      retryIntervalMinutes: Number(draft.retryIntervalMinutes), maxAttempts: Number(draft.maxAttempts), weekendPolicy: draft.weekendPolicy,
      includeOverdue: draft.includeOverdue, maxCatchUpDays: Number(draft.maxCatchUpDays),
      mandateApprovalRequired: draft.mandateApprovalRequired, overdueAlertMinutes: Number(draft.overdueAlertMinutes),
      version: draft.version, reason: draft.reason.trim() })
      .pipe(finalize(() => { this.busy = false; this.cdr.markForCheck(); }), takeUntilDestroyed(this.destroy))
      .subscribe({
        next: settings => { this.formChanges?.markSaved(); this.settings = settings; this.draft = { ...settings, reason: '' }; this.toast.success('Configuración guardada.'); },
        error: e => this.error = apiErrorMessage(e, 'No pudimos guardar la configuración.')
      });
  }

  loadPending() {
    this.api.autoDebitMandates({ status: 'PENDING_APPROVAL' }).pipe(finalize(() => this.cdr.markForCheck()), takeUntilDestroyed(this.destroy))
      .subscribe({ next: page => this.pending = page.items, error: () => this.pending = [] });
  }
  loadExecutions() {
    this.api.autoDebitExecutions({ view: this.view }).pipe(finalize(() => this.cdr.markForCheck()), takeUntilDestroyed(this.destroy))
      .subscribe({ next: page => this.executions = page.items, error: () => this.executions = [] });
  }
  setView(view: 'FAILED' | 'OPEN') { this.view = view; this.loadExecutions(); }

  async decide(mandate: AutoDebitMandate, action: 'approve' | 'reject') {
    if (this.busy) return;
    const reason = await this.confirmation.askReason({
      title: action === 'approve' ? 'Aprobar débito automático' : 'Rechazar débito automático',
      message: action === 'approve'
        ? `Las cuotas del préstamo ${mandate.loanNumber} se cobrarán al vencer desde ${mandate.accountNumber}, dentro de lo autorizado.`
        : 'La autorización no se activa y no se cobra nada con ella.',
      confirmLabel: action === 'approve' ? 'Aprobar' : 'Rechazar',
      tone: action === 'approve' ? 'primary' : 'danger',
      reason: { label: 'Motivo', minLength: action === 'approve' ? 0 : 3, maxLength: 1000 }
    });
    if (reason === null) return;
    this.busy = true;
    this.api.transitionAutoDebitMandate(mandate.id, action, mandate.version, reason.trim() || null)
      .pipe(finalize(() => { this.busy = false; this.cdr.markForCheck(); }), takeUntilDestroyed(this.destroy))
      .subscribe({
        next: () => { this.toast.success(action === 'approve' ? 'Débito automático aprobado.' : 'Débito automático rechazado.'); this.loadPending(); },
        error: e => this.error = apiErrorMessage(e, 'No pudimos decidir el débito automático.')
      });
  }
  holder(item: { holderFirstName: string | null; holderLastName: string | null }) {
    return clientDisplayName(item);
  }
}
