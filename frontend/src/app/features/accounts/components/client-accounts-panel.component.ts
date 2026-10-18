import { CommonModule } from '@angular/common';
import { ChangeDetectorRef, Component, DestroyRef, inject, Input, OnChanges } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { finalize } from 'rxjs';
import { ConfirmationService } from '../../../core/confirmation.service';
import { SessionService } from '../../../core/session.service';
import { ToastService } from '../../../core/toast.service';
import { StatusBadgeComponent } from '../../../shared/ui/status-badge.component';
import { REASON_MIN_LENGTH } from '../../../shared/utils/reason';
import { apiErrorMessage } from '../../../shared/utils/ui-error';
import { AccountsApi } from '../accounts-api.service';
import {
  ACCOUNT_STATUS_LABELS, BAND_LABELS, COMPLIANCE_STATE_LABELS, DILIGENCE_LABELS, FUNDS_LABELS, PEP_LABELS, RISK_LABELS,
  accountStatusTone, newIdempotencyKey
} from '../accounts.labels';
import type { AccountProduct, ComplianceProfile, ComplianceProfileInput, CustomerAccount, PartyAffiliation } from '../accounts.models';

export type ClientAccountsSection = 'accounts' | 'affiliations' | 'compliance';

function emptyProfile(): ComplianceProfileInput {
  return { nationality: 'DO', residenceCountry: 'DO', pepStatus: 'NOT_PEP', economicActivity: '', sourceOfFunds: 'SALARY',
    sourceOfFundsDetail: null, expectedMonthlyBand: 'UP_TO_25K', riskRating: 'LOW', dueDiligenceLevel: 'STANDARD',
    notes: null, nextReviewOn: '' };
}

/**
 * Cuentas, afiliaciones y cumplimiento dentro de la ficha del cliente.
 * Reutiliza el expediente existente; cada bloque aparece solo con su permiso
 * y el backend vuelve a validarlo. Sin acciones monetarias.
 */
@Component({
  selector: 'app-client-accounts-panel',
  standalone: true,
  imports: [CommonModule, FormsModule, RouterLink, StatusBadgeComponent],
  templateUrl: './client-accounts-panel.component.html',
  styleUrl: './client-accounts-panel.component.scss'
})
export class ClientAccountsPanelComponent implements OnChanges {
  @Input({ required: true }) clientId = '';
  @Input() clientApproved = false;
  private readonly api = inject(AccountsApi);
  private readonly session = inject(SessionService);
  private readonly confirmation = inject(ConfirmationService);
  private readonly toast = inject(ToastService);
  private readonly router = inject(Router);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly destroy = inject(DestroyRef);
  readonly statusLabels = ACCOUNT_STATUS_LABELS;
  readonly complianceLabels = COMPLIANCE_STATE_LABELS;
  readonly diligenceLabels = DILIGENCE_LABELS;
  readonly pepLabels = PEP_LABELS;
  readonly fundsLabels = FUNDS_LABELS;
  readonly bandLabels = BAND_LABELS;
  readonly riskLabels = RISK_LABELS;
  readonly tone = accountStatusTone;
  readonly keys = Object.keys;

  accounts: CustomerAccount[] = [];
  products: AccountProduct[] = [];
  affiliations: PartyAffiliation[] = [];
  compliance: ComplianceProfile | null = null;
  error = ''; busy = false;
  opening = { productId: '', reason: '', key: '' };
  affiliation = { startedOn: '', memberReference: '' };
  profileForm: ComplianceProfileInput | null = null;
  profileError = '';

  get canViewAccounts() { return this.session.hasPermission('accounts.view'); }
  get canOpen() { return this.session.hasPermission('accounts.open'); }
  get canManage() { return this.session.hasPermission('accounts.manage'); }
  get canViewCompliance() { return this.session.hasPermission('clients.compliance.view'); }
  get canEditCompliance() { return this.session.hasPermission('clients.compliance.edit'); }
  get canReviewCompliance() { return this.session.hasPermission('clients.compliance.review'); }
  get openableProducts() { return this.products.filter(product => product.status === 'ACTIVE'); }
  get activeAffiliation() { return this.affiliations.find(item => item.status === 'ACTIVE') ?? null; }

  ngOnChanges() { if (this.clientId) this.load(); }

  load() {
    this.error = '';
    const done = () => this.cdr.markForCheck();
    if (this.canViewAccounts) {
      this.api.clientAccounts(this.clientId).pipe(finalize(done), takeUntilDestroyed(this.destroy))
        .subscribe({ next: data => this.accounts = data.items, error: e => this.error = apiErrorMessage(e, 'No pudimos consultar las cuentas.') });
      this.api.products().pipe(finalize(done), takeUntilDestroyed(this.destroy))
        .subscribe({ next: data => this.products = data.items, error: () => this.products = [] });
    }
    this.api.affiliations(this.clientId).pipe(finalize(done), takeUntilDestroyed(this.destroy))
      .subscribe({ next: data => this.affiliations = data.items, error: () => this.affiliations = [] });
    if (this.canViewCompliance) {
      this.api.compliance(this.clientId).pipe(finalize(done), takeUntilDestroyed(this.destroy))
        .subscribe({ next: data => this.compliance = data, error: e => this.error = apiErrorMessage(e, 'No pudimos consultar el cumplimiento.') });
    }
  }

  // --- Cuentas ------------------------------------------------------------------
  requestOpening() {
    if (this.busy || !this.opening.productId) return;
    if (!this.opening.key) this.opening.key = newIdempotencyKey();
    this.busy = true;
    this.api.requestOpening(this.opening.productId, this.clientId, this.opening.key, this.opening.reason.trim() || null)
      .pipe(finalize(() => { this.busy = false; this.cdr.markForCheck(); }), takeUntilDestroyed(this.destroy))
      .subscribe({
        next: account => {
          this.toast.success(account.status === 'ACTIVE' ? `Cuenta ${account.accountNumber} activada.`
            : 'Solicitud registrada. Otra persona debe aprobarla.');
          this.opening = { productId: '', reason: '', key: '' };
          void this.router.navigate(['/cuentas', account.id]);
        },
        error: e => this.toast.error(apiErrorMessage(e, 'No pudimos registrar la solicitud.'))
      });
  }

  // --- Afiliaciones --------------------------------------------------------------
  addAffiliation() {
    if (this.busy || !this.affiliation.startedOn) return;
    this.busy = true;
    this.api.createAffiliation(this.clientId, this.affiliation.startedOn, this.affiliation.memberReference.trim() || null)
      .pipe(finalize(() => { this.busy = false; this.cdr.markForCheck(); }), takeUntilDestroyed(this.destroy))
      .subscribe({ next: () => { this.affiliation = { startedOn: '', memberReference: '' }; this.toast.success('Afiliación registrada.'); this.load(); },
        error: e => this.toast.error(apiErrorMessage(e, 'No pudimos registrar la afiliación.')) });
  }
  async endAffiliation(item: PartyAffiliation) {
    const reason = await this.confirmation.askReason({ title: 'Finalizar afiliación',
      message: 'La afiliación quedará finalizada con la fecha de hoy. Un producto que la exija no admitirá aperturas nuevas.',
      confirmLabel: 'Finalizar', tone: 'danger', reason: { label: 'Motivo', minLength: REASON_MIN_LENGTH, maxLength: 1000 } });
    if (reason === null) return;
    const today = new Date().toISOString().slice(0, 10);
    this.api.endAffiliation(this.clientId, item.id, today, reason).pipe(takeUntilDestroyed(this.destroy))
      .subscribe({ next: () => this.load(), error: e => this.toast.error(apiErrorMessage(e, 'No pudimos finalizar la afiliación.')) });
  }

  // --- Cumplimiento ---------------------------------------------------------------
  startProfile() {
    const current = this.compliance?.current;
    this.profileError = '';
    this.profileForm = current ? {
      nationality: current.nationality, residenceCountry: current.residenceCountry, pepStatus: current.pepStatus,
      economicActivity: current.economicActivity, sourceOfFunds: current.sourceOfFunds,
      sourceOfFundsDetail: current.sourceOfFundsDetail, expectedMonthlyBand: current.expectedMonthlyBand,
      riskRating: current.riskRating, dueDiligenceLevel: current.dueDiligenceLevel, notes: null, nextReviewOn: current.nextReviewOn
    } : emptyProfile();
  }
  saveProfile() {
    const form = this.profileForm;
    if (!form || this.busy) return;
    this.busy = true; this.profileError = '';
    this.api.prepareCompliance(this.clientId, { ...form, sourceOfFundsDetail: form.sourceOfFundsDetail?.trim() || null })
      .pipe(finalize(() => { this.busy = false; this.cdr.markForCheck(); }), takeUntilDestroyed(this.destroy))
      .subscribe({ next: profile => { this.compliance = profile; this.profileForm = null; this.toast.success('Perfil preparado. Otra persona debe revisarlo.'); },
        error: e => this.profileError = apiErrorMessage(e, 'No pudimos guardar el perfil.') });
  }
  async review(decision: 'APPROVED' | 'RETURNED') {
    const current = this.compliance?.current;
    if (!current || this.busy) return;
    const reason = await this.confirmation.askReason({
      title: decision === 'APPROVED' ? 'Aprobar perfil de cumplimiento' : 'Devolver perfil para corrección',
      message: decision === 'APPROVED' ? 'El perfil quedará vigente hasta su próxima revisión.' : 'Quien lo preparó deberá registrar una versión corregida.',
      confirmLabel: decision === 'APPROVED' ? 'Aprobar' : 'Devolver', tone: decision === 'APPROVED' ? 'primary' : 'danger',
      reason: { label: 'Motivo', minLength: REASON_MIN_LENGTH, maxLength: 1000 } });
    if (reason === null) return;
    this.busy = true;
    this.api.reviewCompliance(this.clientId, current.id, decision, reason)
      .pipe(finalize(() => { this.busy = false; this.cdr.markForCheck(); }), takeUntilDestroyed(this.destroy))
      .subscribe({ next: profile => { this.compliance = profile; this.toast.success('Revisión registrada.'); },
        error: e => this.toast.error(apiErrorMessage(e, 'No pudimos registrar la revisión.')) });
  }
}
