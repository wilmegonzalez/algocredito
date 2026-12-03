import { CommonModule } from '@angular/common';
import { ChangeDetectionStrategy, ChangeDetectorRef, Component, DestroyRef, EventEmitter, inject, Input, OnChanges, Output } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { finalize } from 'rxjs';
import { LucideCalendarClock as CalendarClock, LucideRepeat as Repeat } from '@lucide/angular';
import { SessionService } from '../../../core/session.service';
import { ToastService } from '../../../core/toast.service';
import { IconComponent } from '../../../shared/ui/icon.component';
import { StatusBadgeComponent } from '../../../shared/ui/status-badge.component';
import { apiErrorMessage } from '../../../shared/utils/ui-error';
import { AccountsApi } from '../accounts-api.service';
import {
  COMMERCIAL_UNAVAILABLE_SHORT,
  AUTODEBIT_CONSENT_LABELS, AUTODEBIT_EXECUTION_STATUS_LABELS, AUTODEBIT_MANDATE_STATUS_LABELS, AUTODEBIT_OUTCOME_LABELS,
  AUTODEBIT_WEEKEND_LABELS, LOAN_PAYMENT_ACCOUNT_REASON_LABELS, autoDebitExecutionTone, autoDebitMandateTone, formatMoneyText,
  newIdempotencyKey
} from '../accounts.labels';
import type {
  AutoDebitConsentMethod, AutoDebitContext, AutoDebitMandate, AutoDebitMandateDetail, AutoDebitMandateInput
} from '../accounts.models';
import { clientDisplayName } from '../../../shared/format/client-name';

type Action = 'approve' | 'reject' | 'suspend' | 'reactivate' | 'revoke';
interface RegistrationForm {
  accountId: string; maxAmount: string; startDate: string; endDate: string; method: AutoDebitConsentMethod; reference: string;
  evidenceDocumentId: string; archiveLocation: string; notes: string; identityVerified: boolean; informed: boolean;
  replacesMandateId: string | null; key: string; error: string; businessInstrumentId: string;
}

/**
 * Débitos automáticos de cuotas (171). En el préstamo se registra la autorización
 * presencial del titular (mandato) y se ven sus cobros; en la cuenta, los
 * mandatos que la usan. La pantalla no cobra ni calcula importes: el servidor
 * decide en cada vencimiento, con el motor de cobros, cuánto se debita.
 */
@Component({
  selector: 'app-autodebit-mandates',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CommonModule, FormsModule, IconComponent, StatusBadgeComponent],
  templateUrl: './autodebit-mandates.component.html',
  styleUrl: './autodebit-mandates.component.scss'
})
export class AutoDebitMandatesComponent implements OnChanges {
  private readonly api = inject(AccountsApi);
  private readonly session = inject(SessionService);
  private readonly toast = inject(ToastService);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly destroy = inject(DestroyRef);
  /** Préstamo (permite registrar) o cuenta (solo consulta y gestión). */
  @Input() loanId: string | null = null;
  @Input() accountId: string | null = null;
  @Output() readonly changed = new EventEmitter<void>();
  readonly icons = { CalendarClock, Repeat };
  readonly money = formatMoneyText;
  readonly mandateLabels = AUTODEBIT_MANDATE_STATUS_LABELS;
  readonly executionLabels = AUTODEBIT_EXECUTION_STATUS_LABELS;
  readonly outcomeLabels = AUTODEBIT_OUTCOME_LABELS;
  readonly consentLabels = AUTODEBIT_CONSENT_LABELS;
  readonly weekendLabels = AUTODEBIT_WEEKEND_LABELS;
  readonly reasonLabels = LOAN_PAYMENT_ACCOUNT_REASON_LABELS;
  readonly mandateTone = autoDebitMandateTone;
  readonly actionLabels = ACTION_LABELS;
  readonly executionTone = autoDebitExecutionTone;
  mandates: AutoDebitMandate[] = [];
  context: AutoDebitContext | null = null;
  detail: AutoDebitMandateDetail | null = null;
  form: RegistrationForm | null = null;
  pending: { mandate: AutoDebitMandate; action: Action; reason: string; error: string } | null = null;
  busy = false; error = '';

  @Input() licenseMode?: 'FULL' | 'EXIT' | 'READ_ONLY';
  get newActivityAllowed() { return this.licenseMode === undefined ? (this.context?.commercialAvailable ?? true) : this.licenseMode === 'FULL'; }
  get canManage() { return this.session.hasPermission('accounts.autodebit.manage'); }
  /**
   * En el préstamo la sección es opcional: sin mandatos solo aparece si la
   * empresa usa débitos automáticos y el módulo está disponible.
   */
  get hidden(): boolean {
    if (!this.loanId || this.mandates.length || this.form) return false;
    return !this.context || !this.context.settings.enabled || !this.context.commercialAvailable;
  }

  ngOnChanges() {
    this.detail = null; this.form = null; this.pending = null;
    this.load();
    if (this.loanId && this.canManage) this.loadContext();
  }

  load() {
    const filters = this.loanId ? { loanId: this.loanId } : this.accountId ? { accountId: this.accountId } : {};
    this.api.autoDebitMandates(filters).pipe(finalize(() => this.cdr.markForCheck()), takeUntilDestroyed(this.destroy))
      .subscribe({ next: page => this.mandates = page.items, error: e => this.error = apiErrorMessage(e, 'No pudimos cargar los débitos automáticos.') });
  }

  loadContext() {
    if (!this.loanId) return;
    this.api.autoDebitContext(this.loanId).pipe(finalize(() => this.cdr.markForCheck()), takeUntilDestroyed(this.destroy))
      .subscribe({ next: context => this.context = context, error: () => this.context = null });
  }

  /** Motivos por los que hoy no se puede registrar, en lenguaje de la operación. */
  get blockers(): string[] {
    const context = this.context;
    if (!context) return [];
    const reasons: string[] = [];
    if (!context.settings.enabled) reasons.push('La empresa no tiene habilitados los débitos automáticos (Cuentas → Débitos automáticos).');
    if (!context.commercialAvailable) reasons.push(COMMERCIAL_UNAVAILABLE_SHORT);
    if (!context.loanPayable) reasons.push('El préstamo no está vigente.');
    if (!context.holderIdentified) reasons.push('El titular no está identificado y aprobado.');
    if (context.liveMandateId) reasons.push('El préstamo ya tiene una autorización vigente o por aprobar; revócala para registrar otra.');
    if (!context.accounts.some(account => account.eligible)) reasons.push('El titular no tiene una cuenta apta para débitos automáticos.');
    return reasons;
  }

  openForm(replaces: AutoDebitMandate | null = null) {
    const context = this.context;
    if (!context) return;
    const eligible = context.accounts.filter(account => account.eligible);
    this.form = {
      accountId: replaces?.accountId ?? (eligible.length === 1 ? eligible[0]!.accountId : ''), maxAmount: replaces?.maxAmount ?? '',
      startDate: context.today, endDate: replaces?.endDate ?? '', method: 'SIGNED_FORM_DIGITIZED', reference: '',
      evidenceDocumentId: '', archiveLocation: '', notes: '', identityVerified: false, informed: false,
      replacesMandateId: replaces?.id ?? null, key: newIdempotencyKey(), error: '', businessInstrumentId: ''
    };
    if (this.form.accountId) this.loadBusiness(this.form.accountId);
  }

  get formReady(): boolean {
    const form = this.form;
    if (!form) return false;
    const evidence = form.method === 'SIGNED_FORM_DIGITIZED' ? !!form.evidenceDocumentId : form.archiveLocation.trim().length >= 3;
    return !!form.accountId && !!form.startDate && form.reference.trim().length >= 3 && evidence && form.identityVerified && form.informed
      && (!form.maxAmount || /^\d+(\.\d{1,2})?$/.test(form.maxAmount.trim())) && (!form.endDate || form.endDate >= form.startDate)
      && (!this.business.company || (!!form.businessInstrumentId && !!form.maxAmount.trim()));
  }

  /** K5-B: mandatos aprobados de la empresa titular para este préstamo; la base revalida al registrar y cobrar. */
  business: { company: boolean; mandates: { id: string; title: string; maxAmount: string | null }[] } = { company: false, mandates: [] };
  loadBusiness(accountId: string) {
    this.business = { company: false, mandates: [] };
    if (!accountId) return;
    this.api.businessAuthorities(accountId).pipe(takeUntilDestroyed(this.destroy)).subscribe({
      next: value => {
        this.business = { company: value.company, mandates: value.mandates.filter(item => item.loanId === this.loanId) };
        this.cdr.markForCheck();
      },
      error: () => this.cdr.markForCheck()
    });
  }

  get selectedAccount() {
    return this.context?.accounts.find(account => account.accountId === this.form?.accountId) ?? null;
  }

  submit() {
    const form = this.form;
    if (!form || !this.loanId || !this.formReady || this.busy) return;
    const input: AutoDebitMandateInput = {
      loanId: this.loanId, accountId: form.accountId, maxAmount: form.maxAmount.trim() || null, startDate: form.startDate,
      endDate: form.endDate || null, replacesMandateId: form.replacesMandateId, idempotencyKey: form.key,
      ...(this.business.company ? { businessInstrumentId: form.businessInstrumentId } : {}),
      consent: { identityVerified: true, informed: true, method: form.method, reference: form.reference.trim(),
        evidenceDocumentId: form.method === 'SIGNED_FORM_DIGITIZED' ? form.evidenceDocumentId : null,
        archiveLocation: form.method === 'SIGNED_FORM_ARCHIVED' ? form.archiveLocation.trim() : null, notes: form.notes.trim() || null }
    };
    this.busy = true;
    this.api.createAutoDebitMandate(input).pipe(finalize(() => { this.busy = false; this.cdr.markForCheck(); }), takeUntilDestroyed(this.destroy))
      .subscribe({
        next: mandate => {
          this.form = null;
          this.toast.success(mandate.status === 'ACTIVE' ? 'Débito automático activo: las próximas cuotas se cobrarán al vencer.'
            : 'Débito automático registrado: queda por aprobar por otra persona.');
          this.load(); this.loadContext(); this.changed.emit();
        },
        error: e => form.error = apiErrorMessage(e, 'No pudimos registrar el débito automático.')
      });
  }

  ask(mandate: AutoDebitMandate, action: Action) { this.pending = { mandate, action, reason: '', error: '' }; }
  get reasonRequired() { return this.pending ? !['approve', 'reactivate'].includes(this.pending.action) : false; }
  confirm() {
    const pending = this.pending;
    if (!pending || this.busy || (this.reasonRequired && pending.reason.trim().length < 3)) return;
    this.busy = true;
    this.api.transitionAutoDebitMandate(pending.mandate.id, pending.action, pending.mandate.version, pending.reason.trim() || null)
      .pipe(finalize(() => { this.busy = false; this.cdr.markForCheck(); }), takeUntilDestroyed(this.destroy))
      .subscribe({
        next: () => {
          this.pending = null;
          this.toast.success(ACTION_DONE[pending.action]);
          this.load(); this.loadContext(); this.changed.emit();
          if (this.detail?.id === pending.mandate.id) this.open(pending.mandate);
        },
        error: e => pending.error = apiErrorMessage(e, 'No pudimos actualizar el débito automático.')
      });
  }

  open(mandate: AutoDebitMandate) {
    this.api.autoDebitMandate(mandate.id).pipe(finalize(() => this.cdr.markForCheck()), takeUntilDestroyed(this.destroy))
      .subscribe({ next: detail => this.detail = detail, error: e => this.error = apiErrorMessage(e, 'No pudimos abrir el débito automático.') });
  }

  holder(mandate: { holderFirstName: string | null; holderLastName: string | null }) {
    return clientDisplayName(mandate);
  }
}

export const ACTION_LABELS: Record<Action, string> = {
  approve: 'Aprobar', reject: 'Rechazar', suspend: 'Suspender', reactivate: 'Reactivar', revoke: 'Revocar'
};
const ACTION_DONE: Record<Action, string> = {
  approve: 'Débito automático aprobado: ya está activo.', reject: 'Débito automático rechazado.',
  suspend: 'Débito automático suspendido: no se cobrará hasta reactivarlo.', reactivate: 'Débito automático reactivado.',
  revoke: 'Débito automático revocado: no habrá más cobros automáticos.'
};
