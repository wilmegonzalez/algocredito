import { ComplianceEvidenceComponent } from '../../compliance/components/compliance-evidence.component';
import type { EvidenceTarget } from '../../compliance/data-access/compliance-api.service';
import { OpeningNavigationService } from '../../../shared/services/opening-navigation.service';
import { COUNTRIES,countryName } from '../../../shared/utils/countries';
import { UnsavedChangesService } from '../../../shared/services/unsaved-changes.service';
import type { AccountOpeningNavigation } from '../../../shared/utils/account-opening-navigation';
import { CommonModule } from '@angular/common';
import { ChangeDetectorRef, Component, DestroyRef, ElementRef, EventEmitter, HostListener, inject, Input, OnChanges, Output, SimpleChanges, ViewChild } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule, NgForm } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { finalize } from 'rxjs';
import { UnsavedChangesDirective } from '../../../shared/ui/unsaved-changes.directive';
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
import type { AccountOpeningContext, AccountProduct, ComplianceProfile, ComplianceProfileInput, CustomerAccount, PartyAffiliation } from '../accounts.models';

export type ClientAccountsSection = 'accounts' | 'affiliations' | 'compliance';

type ProfileDraft=Omit<ComplianceProfileInput,'dueDiligenceLevel'>&{dueDiligenceLevel:ComplianceProfileInput['dueDiligenceLevel']|''};
function emptyProfile(): ProfileDraft {
  return { nationality: 'DO', residenceCountry: 'DO', pepStatus: '', economicActivity: '', sourceOfFunds: '',
    sourceOfFundsDetail: null, expectedMonthlyBand: '', riskRating: '', dueDiligenceLevel: '',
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
  imports: [ComplianceEvidenceComponent, UnsavedChangesDirective, CommonModule, FormsModule, RouterLink, StatusBadgeComponent],
  templateUrl: './client-accounts-panel.component.html',
  styleUrl: './client-accounts-panel.component.scss'
})
export class ClientAccountsPanelComponent implements OnChanges {
  readonly openingNavigation=inject(OpeningNavigationService);

  @Input({ required: true }) clientId = '';
  @Input() clientApproved = false;
  /** K5-B: una empresa abre con un contrato aprobado por sus firmantes. */
  @Input() isCompany = false;
  businessContracts: { id: string; title: string }[] = [];
  businessContractId = '';
  businessOperationsEnabled = false;
  @Input() openingReturn:AccountOpeningNavigation|null=null;
  @Input() section: ClientAccountsSection | null = null;
  /** Dentro de la bandeja de revisión no se ofrece volver a ella. */
  @Input() inQueue = false;
  @Output() readonly requirementsChanged = new EventEmitter<void>();
  /** Nombre del cliente cuando el expediente carga, para que la vista de detalle lo use de título. */
  @Output() readonly clientLoaded = new EventEmitter<string>();
  private readonly unsaved=inject(UnsavedChangesService);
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
  readonly countries=COUNTRIES;readonly countryName=countryName;
  showComplianceHistory=false;

  accounts: CustomerAccount[] = [];
  products: AccountProduct[] = [];
  affiliations: PartyAffiliation[] = [];
  compliance: ComplianceProfile | null = null;
  error = ''; busy = false;
  openingAffiliationError = '';
  openingContext: AccountOpeningContext | null = null;
  openingChecking = false;
  openingCheckError = '';
  private openingCheckVersion = 0;
  private loadVersion=0;
  @ViewChild('memberRegistrationDate') memberRegistrationDate?: ElementRef<HTMLInputElement>;
  opening = { productId: '', reason: '', key: '' };
  affiliation = { startedOn: '', memberReference: '' };
  private memberRegistrationKey='';
  profileForm: ProfileDraft | null = null;
  profileError = '';


  /**
   * Una sola explicación y una sola acción principal según el estado real del expediente.
   * Los permisos de administración solo se mencionan a quien puede ejercerlos.
   */
  get nextStep(): { tone: 'info'|'warning'|'success'|'neutral'; title: string; text: string; reviewers: NonNullable<ComplianceProfile['reviewers']>;
    profileLink: boolean; canRefresh: boolean; preparePrimary: boolean; selfReview: boolean } {
    const c = this.compliance;
    const base = { text: '', reviewers: [] as NonNullable<ComplianceProfile['reviewers']>, profileLink: false, canRefresh: false, preparePrimary: false, selfReview: false };
    if (!c) return { tone: 'neutral', title: '', ...base };
    switch (c.state) {
      case 'MISSING':
        return { tone: 'info', title: 'Falta preparar el perfil de cumplimiento', ...base, preparePrimary: true,
          text: this.canEditCompliance ? 'Registra la evaluación con la información del expediente; luego otra persona la revisa.' : 'Una persona con permiso para preparar evaluaciones debe registrarla.' };
      case 'RETURNED':
        return { tone: 'warning', title: 'Devuelto para corrección', ...base, preparePrimary: true,
          text: this.canEditCompliance ? 'Revisa las observaciones y registra una versión corregida.' : 'Quien lo preparó debe registrar una versión corregida.' };
      case 'EXPIRED':
        return { tone: 'warning', title: 'La evaluación venció', ...base, preparePrimary: true,
          text: this.canEditCompliance ? 'Prepara una nueva versión para que vuelva a revisarse.' : 'Una persona con permiso para preparar evaluaciones debe renovarla.' };
      case 'CURRENT':
        return { tone: 'success', title: 'Perfil vigente', ...base, text: 'Próxima revisión: ' + (c.current?.nextReviewOn ?? '—') + '.' };
      default: {
        const title = 'Esta evaluación espera una revisión independiente';
        if (this.canReviewCompliance && c.canReviewLatest) return { tone: 'info', title, ...base, text: 'Comprueba el expediente y registra tu decisión.' };
        const out = { tone: 'info' as const, title, ...base, canRefresh: true };
        const reviewers = c.reviewers ?? [];
        // Sin otro revisor habilitado solo se informa el estado: administrar permisos pertenece a Administración.
        const none = 'No hay otra persona habilitada para revisarla por ahora; queda en espera.';
        if (c.reviewBlockReason === 'DECLARATION') return { ...out, text: 'Para poder revisarla debes tener vigente tu declaración de conflictos.', profileLink: true };
        if (c.reviewBlockReason === 'CONFLICT_OR_BRANCH') return { ...out, text: 'Por tu relación con el cliente o tu alcance de sucursales, debe revisarla otra persona.', reviewers };
        if (c.reviewBlockReason === 'PREPARER' || c.selfReviewPolicy || (this.canReviewCompliance && !c.reviewBlockReason)) {
          const policyNotice = c.selfReviewPolicy?.status === 'NO_APPROVED_PROCEDURE'
            ? ' La autorrevisión no está habilitada para este procedimiento. Hace falta una autorización formal e independiente.' : '';
          return { ...out, selfReview: true, reviewers,
            text: 'Preparaste esta versión: debe revisarla otra persona.' + policyNotice + (reviewers.length ? '' : ' ' + none) };
        }
        if (reviewers.length) return { ...out, text: 'Puede revisarla:', reviewers };
        return { ...out, text: none };
      }
    }
  }
  /** Al volver a esta ventana tras completar algo en otra parte, el estado se actualiza solo. */
  @HostListener('window:focus')
  refreshOnFocus() {
    if (!this.busy && !this.profileForm && this.compliance?.state === 'PENDING_REVIEW' && !this.compliance.canReviewLatest) this.load();
  }

  get profileRequiresEnhanced(){return this.profileForm?.riskRating==='HIGH'||['PEP','PEP_RELATED'].includes(this.profileForm?.pepStatus??'');}
  get canViewAccounts() { return this.session.hasPermission('accounts.view'); }
  get canUploadIdentityDocuments(){return this.session.hasPermission('clients.documents.upload');}
  get canOpen() { return this.session.hasPermission('accounts.open'); }
  get canManageNumbering(){return this.session.hasPermission('organization.manage');}
  get canManage() { return this.session.hasPermission('accounts.manage'); }
  get canViewCompliance() { return this.session.hasPermission('clients.compliance.view'); }
  evidenceType: EvidenceTarget = 'KYC_INCOME';
  get canViewComplianceDocuments() { return this.session.hasPermission('clients.documents.view'); }
  get canEditCompliance() { return this.session.hasPermission('clients.compliance.edit'); }
  get canReviewCompliance() { return this.session.hasPermission('clients.compliance.review'); }
  get openableProducts() { return this.products.filter(product => product.status === 'ACTIVE'); }
  get activeAffiliation() { return this.affiliations.find(item => item.status === 'ACTIVE') ?? null; }

  get selectedOpeningRequirement() { return this.openingContext?.items.find(item=>item.productId===this.opening.productId) ?? null; }
  get openingAllowed() { return !this.openingChecking && !this.openingCheckError && this.openingContext?.capacity.canRequest===true && this.selectedOpeningRequirement?.eligible===true; }
  ngOnChanges(changes:SimpleChanges) { if(!changes['clientId']&&!changes['clientApproved']&&!changes['section'])return; this.openingAffiliationError=''; if(changes['clientId']){this.compliance=null;this.affiliations=[];this.accounts=[];this.profileForm=null;} if (this.clientId) this.load(); }
  checkOpeningRequirements() {
    if(!this.canOpen || !this.clientApproved || this.section)return;
    const clientId=this.clientId, version=++this.openingCheckVersion;
    this.openingChecking=true;this.openingCheckError='';this.openingContext=null;
    this.api.openingContext(clientId).pipe(takeUntilDestroyed(this.destroy)).subscribe({
      next: context=>{if(this.clientId!==clientId||version!==this.openingCheckVersion)return;this.openingContext=context;this.openingChecking=false;this.cdr.markForCheck();},
      error: e=>{if(this.clientId!==clientId||version!==this.openingCheckVersion)return;this.openingCheckError=apiErrorMessage(e,'No pudimos comprobar los requisitos. Reintenta antes de solicitar.');this.openingChecking=false;this.cdr.markForCheck();}
    });
  }
  openingProductChanged() { this.opening.key='';this.openingAffiliationError='';this.checkOpeningRequirements(); }


  load() {
    this.error = '';
    const clientId=this.clientId,version=++this.loadVersion,current=()=>clientId===this.clientId&&version===this.loadVersion;
    const done = () => this.cdr.markForCheck();
    if (this.canViewAccounts && !this.section) {
      this.api.clientAccounts(this.clientId).pipe(finalize(done), takeUntilDestroyed(this.destroy))
        .subscribe({ next: data => {if(current())this.accounts = data.items;}, error: e => {if(current())this.error = apiErrorMessage(e, 'No pudimos consultar las cuentas.');} });
      this.api.products().pipe(finalize(done), takeUntilDestroyed(this.destroy))
        .subscribe({ next: data => {if(current())this.products = data.items;}, error: () => {if(current())this.products = [];} });
    }
    this.api.affiliations(this.clientId).pipe(finalize(done), takeUntilDestroyed(this.destroy))
      .subscribe({ next: data => {if(current())this.affiliations = data.items;}, error: () => {if(current())this.error = 'No pudimos consultar la afiliación. Reintenta antes de registrar otra.';} });
    if (this.canViewCompliance && (!this.section || this.section==='compliance')) {
      this.api.compliance(this.clientId).pipe(finalize(done), takeUntilDestroyed(this.destroy))
        .subscribe({ next: data => {if(current()){this.compliance = data;if(data.clientName)this.clientLoaded.emit(data.clientName);}}, error: e => {if(current())this.error = apiErrorMessage(e, 'No pudimos consultar el cumplimiento.');} });
    }
    this.checkOpeningRequirements();
    if (this.isCompany) {
      this.api.businessContracts(this.clientId).pipe(takeUntilDestroyed(this.destroy)).subscribe({
        next: data => {
          if (!current()) return;
          this.businessOperationsEnabled = data.financialOperationsEnabled;
          this.businessContracts = data.items.filter(item => item.kind === 'CONTRACT' && item.status === 'APPROVED'
            && !item.suspended && !item.accountId).map(item => ({ id: item.id, title: item.title }));
          this.cdr.markForCheck();
        },
        error: () => { if (current()) this.businessContracts = []; }
      });
    }
  }

  // --- Cuentas ------------------------------------------------------------------
  requestOpening() {
    if (this.busy || !this.opening.productId || !this.openingAllowed || (this.isCompany && !this.businessContractId)) return;
    if (!this.opening.key) this.opening.key = newIdempotencyKey();
    this.busy = true;
    this.api.requestOpening(this.opening.productId, this.clientId, this.opening.key, this.opening.reason.trim() || null,
      this.isCompany ? this.businessContractId : null)
      .pipe(finalize(() => { this.busy = false; this.cdr.markForCheck(); }), takeUntilDestroyed(this.destroy))
      .subscribe({
        next: account => {
          this.toast.success(account.status === 'ACTIVE' ? `Cuenta ${account.accountNumber} activada.`
            : 'Solicitud registrada. Otra persona debe aprobarla.');
          this.opening = { productId: '', reason: '', key: '' };
          void this.router.navigate(['/cuentas', account.id]);
        },
        error: e => {
          const message=apiErrorMessage(e, 'No pudimos registrar la solicitud.');
          if(['ACCOUNT_AFFILIATION_REQUIRED','ACCOUNT_COOPERATIVE_MEMBERSHIP_REQUIRED'].includes(e?.error?.code)){
            this.openingAffiliationError=message;
          }else this.toast.error(message);
        }
      });
  }

  focusMemberRegistration() {
    const input=this.memberRegistrationDate?.nativeElement;
    input?.scrollIntoView({block:'center'});
    input?.focus({preventScroll:true});
  }

  // --- Afiliaciones --------------------------------------------------------------
  addAffiliation(form?: NgForm) {
    if (this.busy || !this.affiliation.startedOn) return;
    this.memberRegistrationKey ||= newIdempotencyKey();
    this.busy = true;
    this.api.createAffiliation(this.clientId, this.affiliation.startedOn, null,this.memberRegistrationKey)
      .pipe(finalize(() => { this.busy = false; this.cdr.markForCheck(); }), takeUntilDestroyed(this.destroy))
      .subscribe({ next: () => { this.memberRegistrationKey=''; this.affiliation = { startedOn: '', memberReference: '' }; this.openingAffiliationError=''; form?.resetForm(this.affiliation); this.requirementsChanged.emit(); this.toast.success('Cliente registrado como socio. Vuelve a solicitar la apertura para comprobar los demás requisitos.'); this.load(); },
        error: e => this.toast.error(apiErrorMessage(e, 'No pudimos registrar la afiliación.')) });
  }
  async endAffiliation(item: PartyAffiliation) {
    const reason = await this.confirmation.askReason({ title: 'Finalizar afiliación',
      message: 'La afiliación quedará finalizada con la fecha de hoy. Un producto que la exija no admitirá aperturas nuevas.',
      confirmLabel: 'Finalizar', tone: 'danger', reason: { label: 'Motivo', minLength: REASON_MIN_LENGTH, maxLength: 1000 } });
    if (reason === null) return;
    const today = new Date().toISOString().slice(0, 10);
    this.api.endAffiliation(this.clientId, item.id, today, reason).pipe(takeUntilDestroyed(this.destroy))
      .subscribe({ next: () => {this.requirementsChanged.emit();this.load();}, error: e => this.toast.error(apiErrorMessage(e, 'No pudimos finalizar la afiliación.')) });
  }

  // --- Cumplimiento ---------------------------------------------------------------
  startProfile() {
    const current = this.compliance?.current;
    this.profileError = '';
    this.profileForm = current ? {
      nationality: current.nationality, residenceCountry: current.residenceCountry, pepStatus: current.pepStatus,
      economicActivity: current.economicActivity, sourceOfFunds: current.sourceOfFunds,
      sourceOfFundsDetail: current.sourceOfFundsDetail, expectedMonthlyBand: current.expectedMonthlyBand,
      relationshipPurpose: current.relationshipPurpose, economicProfile: current.economicProfile, expectedActivity: current.expectedActivity,
      riskRating: current.riskRating, dueDiligenceLevel: current.dueDiligenceLevel, identityDocumentId:current.identityDocumentId??null, notes: null, nextReviewOn: current.nextReviewOn
    } : {...emptyProfile(),economicActivity:this.compliance?.defaults?.economicActivity??''};
  }
  async cancelProfile(){if(!this.busy && await this.unsaved.confirmDiscard('la evaluación sin guardar')){this.profileForm=null;this.cdr.markForCheck();}}
  saveProfile() {
    const form = this.profileForm;
    if (!form || this.busy || !form.dueDiligenceLevel || !form.riskRating || !form.pepStatus || (form.notes?.trim().length??0)<10 || (this.profileRequiresEnhanced && form.dueDiligenceLevel!=='ENHANCED')) return;
    this.busy = true; this.profileError = '';
    this.api.prepareCompliance(this.clientId, { ...form, dueDiligenceLevel:form.dueDiligenceLevel, sourceOfFundsDetail: form.sourceOfFundsDetail?.trim() || null })
      .pipe(finalize(() => { this.busy = false; this.cdr.markForCheck(); }), takeUntilDestroyed(this.destroy))
      .subscribe({ next: profile => { this.compliance = profile; this.profileForm = null; this.requirementsChanged.emit(); this.checkOpeningRequirements(); this.toast.success('Perfil preparado. Otra persona debe revisarlo.'); },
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
      .subscribe({ next: profile => { this.compliance = profile; this.requirementsChanged.emit(); this.checkOpeningRequirements(); this.toast.success('Revisión registrada.'); },
        error: e => this.toast.error(apiErrorMessage(e, 'No pudimos registrar la revisión.')) });
  }
}
