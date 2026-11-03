import {FinancialOperatorSummaryComponent} from '../../../shared/ui/financial-operator-summary.component';
import {ChangeDetectorRef, Component, DestroyRef, EventEmitter, HostListener, inject, OnDestroy, OnInit, Output, ViewChild} from '@angular/core';
import {CommonModule} from '@angular/common';
import {FormsModule} from '@angular/forms';
import {RouterLink} from '@angular/router';
import {finalize} from 'rxjs';
import {takeUntilDestroyed} from '@angular/core/rxjs-interop';
import {AccountsApi} from '../accounts-api.service';
import type {EnablementRevision, EnablementView, EnablementType, InstitutionIdentityProblem, InstitutionLink} from '../account-enablement.models';

/** Situación de la solicitud tal como la ve la empresa; nunca se muestra el código. */
export type RequestStatus = 'NONE'|'DRAFT'|'IN_REVIEW'|'NEEDS_INFO'|'REJECTED'|'APPROVED'|'SUSPENDED'|'REVOKED'|'EXPIRED'|'ATTENTION';
import {apiErrorMessage} from '../../../shared/utils/ui-error';
import {UnsavedChangesDirective} from '../../../shared/ui/unsaved-changes.directive';
import {UnsavedChangesService} from '../../../shared/services/unsaved-changes.service';
import {newIdempotencyKey} from '../accounts.labels';

@Component({selector: 'app-account-enablement', standalone: true, imports: [FinancialOperatorSummaryComponent,CommonModule, FormsModule, RouterLink, UnsavedChangesDirective],
  templateUrl: './account-enablement.component.html', styleUrl: './account-enablement.component.scss'})
export class AccountEnablementComponent implements OnInit, OnDestroy {
  private readonly api = inject(AccountsApi);
  get canReviewFiscal() { return Boolean(this.view?.canReviewFiscal); }
  private readonly unsaved = inject(UnsavedChangesService);
  @ViewChild('editorForm', {read: UnsavedChangesDirective}) private formChanges?: UnsavedChangesDirective;
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly destroy = inject(DestroyRef);
  @Output() changed = new EventEmitter<void>();
  view: EnablementView | null = null;
  busy = false; refreshing = false; error = ''; notice = '';
  editor: EnablementType | null = null; history: EnablementType | null = null;
  readonly steps = ['Institución', 'Respaldo legal', 'Documentos', 'Condiciones fiscales', 'Revisión y habilitación'];
  readonly labels: Record<string, string> = {
    SIGNED_ENABLED: 'Habilitado mediante documento firmado', NOT_ENABLED: 'No habilitado', INCOMPLETE: 'Documentación incompleta',
    DECLARED_ENABLED: 'Aprobado para configurar ahorro', SUSPENDED: 'Suspendido', EXPIRED: 'Vencido', PLATFORM_BLOCKED: 'Revisión independiente requerida',
    REPRESENTATION_REQUIRED:'Representación no vigente', FISCAL_PROFILE_REQUIRED:'Perfil tributario pendiente', DECLARATION_RENEWAL_REQUIRED:'Confirma la nueva representación',
    INSTITUTION_CHANGED: 'Habilitación de otra entidad: nuevas aperturas detenidas',
    PLATFORM_REVIEW_PENDING: 'Solicitud enviada: pendiente de aprobación de AlgoCrédito', PLATFORM_SUSPENDED: 'Suspendido por AlgoCrédito',
    PLATFORM_REVOKED: 'Elegibilidad revocada por AlgoCrédito', PLATFORM_EXPIRED: 'Elegibilidad vencida', LEGACY_TRANSITION: 'Habilitado en transición: revisión de AlgoCrédito pendiente'
  };
  readonly activities: Record<string, string> = {OTHER: 'Pendiente de indicar', SUPERVISED_DEPOSIT: 'Entidad facultada para captar depósitos',
    COOPERATIVE: 'Cooperativa de ahorro y crédito', CREDIT_ONLY: 'Financiera dedicada solo a créditos'};
  readonly fiscalLabels: Record<string, string> = {NON_REMUNERATED: 'Cuentas sin intereses', WITHHOLDING_REQUIRED: 'Intereses con retención: todavía no disponible',
    NO_WITHHOLDING_DOCUMENTED: 'Tratamiento sin retención respaldado documentalmente'};
  suspending = false;
  draft = this.empty(); reference = ''; documentKind = 'LEGAL_BASIS'; step = 0;
  private submission: {payload: string; key: string} | null = null;
  private uploadAttempt: {payload: string; key: string} | null = null;
  private empty() { return {institutionKind: 'OTHER', country: 'DO', legalReference: '', authority: '', fiscalMode: 'NON_REMUNERATED',
    validFrom: '', validUntil: '', documentIds: [] as string[], reason: '', accepted: false, identityConfirmed: false, password: '', totpCode: ''}; }
  get availableTypes() { return this.view?.types.filter(t => t.isAvailable) ?? []; }
  get upcomingTypes() { return this.view?.types.filter(t => !t.isAvailable) ?? []; }
  get identityIssues() {
    const institution = this.view?.institution;
    if (!institution) return ['No pudimos consultar los datos de la institución.'];
    // Detailed validation comes from the backend; fallback supports an older running API.
    return institution.identityIssues ?? [
      ...(institution.legalName?.trim().length >= 3 ? [] : ['Completa la razón social de la institución.']),
      ...(institution.entityType === 'COMPANY' ? [] : ['La habilitación requiere una empresa con RNC registrado.']),
      ...(/^\d{9}$/.test(institution.taxId ?? '') ? [] : ['Completa o corrige el RNC de la empresa.'])
    ];
  }
  /**
   * Problemas de identidad institucional, tal como los clasifica el servidor. Con una API
   * anterior (solo mensajes) ninguno se presenta como editable: sin saber si la identidad
   * está vinculada a la facturación no se ofrece un enlace que prometa corregirla.
   */
  get identityProblems(): InstitutionIdentityProblem[] {
    const institution = this.view?.institution;
    if (institution?.identityProblems) return institution.identityProblems;
    return this.identityIssues.map(message => ({code: institution?.entityType === 'PERSON' ? 'SUBSCRIBER_IS_PERSON' as const : 'INSTITUTION_DATA_INCOMPLETE' as const,
      field: 'taxId' as const, editable: false, message}));
  }
  get identityProblem() { return this.identityProblems[0] ?? null; }
  get otherIdentityProblems() { return this.identityProblems.slice(1); }
  get canEditInstitution() { return this.identityProblems.some(p => p.editable); }
  readonly identityTitles: Record<string, string> = {SUBSCRIBER_IS_PERSON: 'Falta una institución jurídica',
    PROTECTED_FISCAL_ID: 'Identificación fiscal protegida', INSTITUTION_DATA_INCOMPLETE: 'Faltan datos de la institución',
    INSTITUTION_LINK_PENDING: 'Institución en revisión', OPERATOR_REVIEW_REQUIRED:'Revisión del alcance de la operadora pendiente', OPERATOR_IDENTITY_INCOMPLETE:'Identidad institucional incompleta', OPERATOR_FIXED:'Identidad operadora fijada', REPRESENTATION_REQUIRED:'Representación no vigente'};
  readonly documentKinds: Record<string, string> = {LEGAL_BASIS: 'Facultades legales', TAX_BASIS: 'Fundamento fiscal',
    REPRESENTATION: 'Representación legal', OTHER: 'Otro respaldo'};
  readonly linkStatus: Record<string, string> = {PENDING_REVIEW: 'En revisión', APPROVED: 'Aprobada', REJECTED: 'Rechazada',
    WITHDRAWN: 'Retirada', REVOKED: 'Representación revocada'};
  /** Institución que ofrece las cuentas: la propia empresa o la representada aprobada. */
  get operator() { return this.view?.institution.operator ?? null; }
  get billing() { return this.view?.institution.billing ?? null; }
  get links() { return this.view?.institutionLinks ?? null; }
  get lastRejected() { const last = this.links?.history[0]; return !this.links?.current && last?.status === 'REJECTED' ? last : null; }
  get operatorRequirementsPending() { return this.operator?.source === 'REPRESENTED' && !this.view?.institution.financialOperator?.current?.accountsReady; }
  get representationDocuments() { return this.view?.documents.filter(d => d.kind === 'REPRESENTATION') ?? []; }
  linkOpen = false; linkEnding: {link: InstitutionLink; kind: 'withdraw' | 'revoke'} | null = null;
  link = this.emptyLink(); linkReference = ''; endReason = ''; endPassword = ''; endTotp = '';
  private linkSubmission: {payload: string; key: string} | null = null;
  private emptyLink() { return {legalName: '', taxId: '', representativeRole: '', representationValidUntil: null as string|null, documentIds: [] as string[], ownerConfirmed: false, password: '', totpCode: ''}; }
  get linkTaxIdValid() { return validRnc(this.link.taxId); }
  get canSubmitLink() { return this.link.legalName.trim().length >= 3 && this.linkTaxIdValid && this.link.representativeRole.trim().length >= 3
    && this.link.documentIds.some(id => this.representationDocuments.some(d => d.id === id)) && this.link.ownerConfirmed && !!this.link.password; }
  /** Regreso a esta sección desde Empresa y políticas, dentro de AlgoCrédito. */
  readonly companyReturn = {returnTo: '/configuracion/cuentas?seccion=habilitacion'};
  get selectedDocuments() { return this.view?.documents.filter(d => this.draft.documentIds.includes(d.id)) ?? []; }
  get hasLegalEvidence() { return this.selectedDocuments.some(d => d.kind === 'LEGAL_BASIS'); }
  get hasTaxEvidence() { return this.selectedDocuments.some(d => d.kind === 'TAX_BASIS'); }
  get datesValid() { return /^\d{4}-\d{2}-\d{2}$/.test(this.draft.validFrom) && (!this.draft.validUntil || this.draft.validUntil >= this.draft.validFrom); }
  get legalComplete() { return ['SUPERVISED_DEPOSIT', 'COOPERATIVE'].includes(this.draft.institutionKind)
    && this.draft.authority.trim().length >= 3 && this.draft.legalReference.trim().length >= 3 && this.datesValid; }
  get fiscalComplete() { if(this.operator?.source==='REPRESENTED'&&this.draft.fiscalMode==='WITHHOLDING_REQUIRED')return false; return this.draft.fiscalMode !== 'NO_WITHHOLDING_DOCUMENTED' || this.hasTaxEvidence; }
  get institutionDocumentLabel() {
    const i=this.view?.institution;
    const type=i?.taxIdType??i?.financialOperator?.current?.taxIdType;
    return type==='CEDULA'?'Cédula':type==='RNC'?'RNC':i?.entityType==='PERSON'?'Identificación del titular':'Identificación registrada';
  }
  get stepProblems():string[] {
    if(this.busy)return ['Espera a que termine la operación en curso.'];
    if(this.step===0)return [...this.identityIssues,...(!['SUPERVISED_DEPOSIT','COOPERATIVE'].includes(this.draft.institutionKind)?['Selecciona una actividad facultada para ofrecer ahorro.']:[])];
    if(this.step===1)return [...(!this.draft.authority.trim()||this.draft.authority.trim().length<3?['Indica la entidad que autoriza o supervisa (al menos 3 caracteres).']:[]),...(this.draft.legalReference.trim().length<3?['Indica la referencia del respaldo legal (al menos 3 caracteres).']:[]),...(!this.datesValid?['Revisa las fechas de vigencia.']:[])];
    if(this.step===2)return this.hasLegalEvidence?[]:['Adjunta y selecciona un documento de facultades legales.'];
    if(this.step===3)return this.fiscalComplete?[]:['Completa el respaldo fiscal requerido. Las retenciones de instituciones representadas requieren un perfil fiscal compatible.'];
    return [];
  }
  get canContinue() {
    return this.step === 0 ? !this.identityIssues.length && ['SUPERVISED_DEPOSIT', 'COOPERATIVE'].includes(this.draft.institutionKind)
      : this.step === 1 ? this.legalComplete : this.step === 2 ? this.hasLegalEvidence : this.fiscalComplete;
  }
  get canActivate() { return this.editor?.canDeclare && !this.operatorRequirementsPending && !this.identityIssues.length && this.legalComplete && this.hasLegalEvidence
    && this.fiscalComplete && this.draft.accepted && this.draft.identityConfirmed && this.draft.reason.trim().length >= 3 && !!this.draft.password; }
  /** Solicitud abierta en modo consulta: los datos enviados, sin campos editables. */
  viewing: EnablementType | null = null;
  private poll: ReturnType<typeof setInterval> | null = null;
  ngOnInit() { this.load(); }
  ngOnDestroy() { if (this.poll) clearInterval(this.poll); }
  @HostListener('window:focus') onFocus() { if (!this.busy) this.load(); }
  /** Mientras AlgoCrédito revisa, el estado se consulta solo (con la pestaña visible) para reflejar su respuesta. */
  private syncPolling() {
    const waiting = this.view?.types.some(t => this.underReview(t)) ?? false;
    if (waiting && !this.poll) this.poll = setInterval(() => { if (document.visibilityState === 'visible' && !this.busy && !this.editor) this.load(); }, 30_000);
    if (!waiting && this.poll) { clearInterval(this.poll); this.poll = null; }
  }
  /** Revisión abierta según el servidor; con una API anterior se deduce del mismo estado y observación. */
  underReview(t: EnablementType) {
    return t.request ? t.request.underReview : t.state === 'PLATFORM_REVIEW_PENDING' && !['NEEDS_INFO', 'REJECTED', 'CANCELED'].includes(t.review?.state ?? '');
  }
  /** Suspender una solicitud que se muestra en revisión es retirarla (suspensión voluntaria canónica). */
  withdrawal(t: EnablementType) { return this.status(t) === 'IN_REVIEW'; }
  canEdit(t: EnablementType) { return Boolean(this.view?.canManage) && t.isAvailable && (t.request ? t.request.canEdit : t.canDeclare && !this.underReview(t)); }
  status(t: EnablementType): RequestStatus {
    if (this.underReview(t)) return 'IN_REVIEW';
    if (t.state === 'PLATFORM_REVIEW_PENDING' && t.review?.state === 'NEEDS_INFO') return 'NEEDS_INFO';
    if (t.state === 'PLATFORM_REVIEW_PENDING' && t.review?.state === 'REJECTED') return 'REJECTED';
    if (['DECLARED_ENABLED', 'SIGNED_ENABLED', 'LEGACY_TRANSITION'].includes(t.state)) return 'APPROVED';
    if (t.state === 'PLATFORM_SUSPENDED' || t.state === 'SUSPENDED') return 'SUSPENDED';
    if (t.state === 'PLATFORM_REVOKED') return 'REVOKED';
    if (t.state === 'PLATFORM_EXPIRED' || t.state === 'EXPIRED') return 'EXPIRED';
    // Renovación presentada (concesión anterior en revisión): en revisión, pero el contrato 174 permite actualizarla.
    if (t.state === 'PLATFORM_REVIEW_PENDING' && t.current?.action === 'ENABLED' && !['NEEDS_INFO', 'REJECTED', 'CANCELED'].includes(t.review?.state ?? '')) return 'IN_REVIEW';
    if (t.hasDraft) return 'DRAFT';
    if (['NOT_ENABLED', 'INCOMPLETE'].includes(t.state) || t.state === 'PLATFORM_REVIEW_PENDING') return 'NONE';
    return 'ATTENTION';
  }
  readonly statusTitles: Record<RequestStatus, string> = {NONE: 'No habilitado', DRAFT: 'Borrador guardado', IN_REVIEW: 'Solicitud en revisión',
    NEEDS_INFO: 'Información adicional requerida', REJECTED: 'Solicitud no aprobada', APPROVED: 'Solicitud aprobada', SUSPENDED: 'Suspendida',
    REVOKED: 'Elegibilidad revocada', EXPIRED: 'Autorización vencida', ATTENTION: 'Requiere atención'};
  statusMessage(t: EnablementType): string {
    switch (this.status(t)) {
      case 'NONE': return 'Solicita la habilitación con los datos y documentos que respaldan las facultades de tu institución.';
      case 'DRAFT': return 'Tienes un borrador guardado. Complétalo y envíalo cuando tengas la documentación.';
      case 'IN_REVIEW': return 'Recibimos tu solicitud. Estamos revisando la información presentada.';
      case 'NEEDS_INFO': return 'Necesitamos información adicional para continuar con tu solicitud.';
      case 'REJECTED': return 'Tu solicitud no fue aprobada. Revisa la observación y presenta una nueva solicitud si corresponde.';
      case 'APPROVED': return t.state === 'LEGACY_TRANSITION' ? 'Tu habilitación anterior continúa mientras AlgoCrédito completa su revisión. Puedes configurar tus productos de ahorro.'
        : 'Tu solicitud fue aprobada. Ya puedes configurar tus productos de ahorro.';
      case 'SUSPENDED': return t.state === 'SUSPENDED' ? 'Suspendiste las nuevas aperturas. Las cuentas existentes, sus saldos y su historial se conservan.'
        : 'AlgoCrédito suspendió la elegibilidad. No se admiten nuevas aperturas ni depósitos; las cuentas existentes, sus saldos y las devoluciones autorizadas se conservan.';
      case 'REVOKED': return 'AlgoCrédito revocó la elegibilidad. No se admiten nuevas aperturas ni depósitos; las cuentas existentes, sus saldos y las devoluciones autorizadas se conservan.';
      case 'EXPIRED': return 'La autorización venció. Presenta documentación vigente para solicitar una nueva revisión.';
      default: return this.attentionMessage(t.state);
    }
  }
  nextStep(t: EnablementType): string {
    switch (this.status(t)) {
      case 'IN_REVIEW': return 'No necesitas realizar ninguna acción por ahora. Te mostraremos aquí la respuesta de AlgoCrédito.';
      case 'NEEDS_INFO': return 'Completa la información indicada y envía la solicitud actualizada. La versión anterior se conserva en el historial.';
      case 'REJECTED': return 'Puedes presentar una nueva solicitud con la documentación corregida.';
      case 'APPROVED': return 'Configura los productos de ahorro que ofrecerás. Cada apertura mantiene sus requisitos y aprobación.';
      case 'SUSPENDED': return t.state === 'SUSPENDED' ? 'Cuando corresponda, presenta una nueva solicitud.' : 'Solo AlgoCrédito puede levantar la suspensión.';
      case 'REVOKED': return 'Una nueva revisión requiere una declaración posterior.';
      case 'DRAFT': return 'Completa los pasos pendientes y envía la solicitud.';
      default: return '';
    }
  }
  private attentionMessage(state: string): string {
    return ({PLATFORM_BLOCKED: 'Existe una suspensión o revocación de AlgoCrédito. Solicita su revisión; una nueva declaración no la levanta.',
      REPRESENTATION_REQUIRED: 'Renueva la representación de la misma institución. La operadora, las obligaciones y las devoluciones autorizadas se conservan.',
      FISCAL_PROFILE_REQUIRED: 'Actualiza el perfil tributario de la operadora en Contabilidad, sección Fiscal DGII.',
      DECLARATION_RENEWAL_REQUIRED: 'La representación ya fue revisada. Confirma una nueva solicitud; aprobar la representación no habilita ahorro por sí solo.',
      INSTITUTION_CHANGED: 'La institución de esta habilitación ya no es la que ofrece las cuentas. Las nuevas aperturas están detenidas; las cuentas existentes se conservan.'} as Record<string, string>)[state]
      ?? 'Revisa los requisitos de habilitación.';
  }
  /** Acción principal: solo cuando el servidor autoriza crear, completar o subsanar una declaración. */
  primaryEditLabel(t: EnablementType): string | null {
    if (!this.canEdit(t)) return null;
    switch (this.status(t)) {
      case 'NONE': return 'Solicitar habilitación';
      case 'DRAFT': return 'Completar solicitud';
      case 'NEEDS_INFO': return 'Completar información';
      case 'REJECTED': return 'Presentar una nueva solicitud';
      case 'EXPIRED': return 'Presentar documentación vigente';
      case 'SUSPENDED': return t.state === 'SUSPENDED' ? 'Presentar una nueva solicitud' : null;
      case 'ATTENTION': return ['DECLARATION_RENEWAL_REQUIRED', 'REPRESENTATION_REQUIRED', 'INSTITUTION_CHANGED'].includes(t.state) ? 'Revisar y confirmar solicitud' : null;
      default: return null;
    }
  }
  /** Fecha y hora en la zona de la empresa, sin alterar el instante guardado. */
  when(value: string | null | undefined): string {
    if (!value) return '';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '';
    try { return new Intl.DateTimeFormat('es-DO', {dateStyle: 'medium', timeStyle: 'short', timeZone: this.view?.institution.timezone || undefined}).format(date); }
    catch { return new Intl.DateTimeFormat('es-DO', {dateStyle: 'medium', timeStyle: 'short'}).format(date); }
  }
  submitted(t: EnablementType): EnablementRevision | null { return t.current?.action === 'ENABLED' ? t.current : null; }
  documentsOf(revision: EnablementRevision) { return this.view?.documents.filter(d => revision.document_ids.includes(d.id)) ?? []; }
  openRequest(t: EnablementType) { this.viewing = this.viewing === t ? null : t; this.cdr.markForCheck(); }
  /** Retiro voluntario de una solicitud presentada: se registra como suspensión, con motivo, contraseña y auditoría. */
  withdraw(t: EnablementType) {
    if (!this.view?.canManage || !t.isAvailable || this.busy) return;
    this.edit(t, true); this.suspending = true; this.step = 4; this.cdr.markForCheck();
  }
  load() {
    if (this.refreshing) return;
    this.refreshing = true;
    this.api.enablementOverview().pipe(takeUntilDestroyed(this.destroy), finalize(() => {this.refreshing = false; this.cdr.markForCheck();})).subscribe({
      next: v => {
        if (this.view && this.view.identityFingerprint !== v.identityFingerprint && this.editor) {
          this.draft.accepted = false; this.draft.identityConfirmed = false; this.draft.password = ''; this.draft.totpCode = '';
          this.step = 0; this.notice = 'Los datos de la empresa se actualizaron. Revísalos antes de confirmar la habilitación.';
        }
        const capabilitiesChanged = this.view && JSON.stringify(this.view.types.map(t=>[t.code,t.state,t.isAvailable,t.canDeclare]))
          !== JSON.stringify(v.types.map(t=>[t.code,t.state,t.isAvailable,t.canDeclare]));
        this.view = v;
        if (this.viewing) this.viewing = v.types.find(t => t.code === this.viewing!.code) ?? null;
        this.syncPolling();
        if(capabilitiesChanged)this.changed.emit();
      }, error: e => this.error = apiErrorMessage(e, 'No se pudo consultar la habilitación.')
    });
  }
  reviewLabel(state:string):string{return ({NEEDS_INFO:'Se requiere información adicional',REJECTED:'Solicitud rechazada',APPROVED:'Revisión aprobada',CANCELED:'Revisión cancelada',PENDING:'Pendiente de revisión',IN_REVIEW:'En revisión'} as Record<string,string>)[state]??'Revisión registrada';}
  edit(type: EnablementType, forWithdrawal = false) {
    if (!this.view?.canManage || !type.isAvailable || (!forWithdrawal && !this.canEdit(type))) return;
    this.editor = type; this.history = null; this.viewing = null; this.error = ''; this.notice = ''; this.step = 0; this.suspending = false; this.submission = null;
    const revision = type.history[0] ?? type.current;
    this.draft = this.empty(); this.draft.validFrom = this.view.institution.today;
    if (revision) Object.assign(this.draft, {institutionKind: revision.institution_kind, country: revision.country,
      legalReference: revision.legal_reference, authority: revision.authority, fiscalMode: revision.fiscal_mode,
      validFrom: revision.valid_from, validUntil: revision.valid_until ?? '', documentIds: [...revision.document_ids]});
    this.cdr.markForCheck();
  }
  async close() { if (this.busy || !await this.unsaved.confirmDiscard('los datos de la habilitación')) return; this.editor = null; this.draft = this.empty(); this.error = ''; this.notice = ''; this.cdr.markForCheck(); }
  goToStep(step: number) {
    if (this.busy || step < 0 || step >= this.steps.length || (step > this.step && (!this.canContinue || step !== this.step + 1))) return;
    this.step = step;
    this.cdr.detectChanges();
    document.getElementById('enablement-step-title')?.focus();
  }
  toggle(id: string, selected: boolean) {
    this.draft.documentIds = selected ? [...new Set([...this.draft.documentIds, id])] : this.draft.documentIds.filter(x => x !== id);
  }
  upload(event: Event) {
    const input = event.target as HTMLInputElement, file = input.files?.[0];
    if (!file || this.reference.trim().length < 3 || this.busy || !this.view?.canManage) return;
    const payload = JSON.stringify([file.name, file.size, file.lastModified, file.type, this.documentKind, this.reference.trim()]);
    if (payload !== this.uploadAttempt?.payload) this.uploadAttempt = {payload, key: newIdempotencyKey()};
    this.busy = true; this.error = '';
    this.api.uploadEnablementDocument(file, this.documentKind, this.reference.trim(), this.uploadAttempt!.key)
      .pipe(takeUntilDestroyed(this.destroy), finalize(() => {this.busy = false; input.value = ''; this.cdr.markForCheck();})).subscribe({
        next: d => {this.toggle(d.id, true); this.reference = ''; this.uploadAttempt = null; this.load();},
        error: e => this.error = apiErrorMessage(e, 'No se pudo guardar el documento. Revisa el formato y vuelve a intentarlo.')
      });
  }
  save(action: 'DRAFT' | 'ENABLED' | 'SUSPENDED') {
    if (!this.view?.canManage || !this.editor || this.busy || (action === 'ENABLED' && !this.canActivate) || (action==='DRAFT'&&this.identityIssues.length>0)) return;
    if (this.draft.reason.trim().length < 3 || !this.datesValid) { this.error = 'Indica el motivo y revisa las fechas de vigencia antes de guardar.'; return; }
    this.error = ''; this.busy = true;
    const body = {...this.draft, validUntil: this.draft.validUntil || null, action, expectedVersion: this.editor.version,
      identityFingerprint: this.view.identityFingerprint, termsVersion: this.view.termsVersion};
    const {password: _password, totpCode: _totp, ...safe} = body;
    const payload = JSON.stringify(safe);
    if (payload !== this.submission?.payload) this.submission = {payload, key: newIdempotencyKey()};
    const withdrawing = action === 'SUSPENDED' && this.withdrawal(this.editor);
    this.api.saveEnablement(this.editor.code, {...body, idempotencyKey: this.submission!.key})
      .pipe(takeUntilDestroyed(this.destroy), finalize(() => {this.busy = false; this.cdr.markForCheck();})).subscribe({
        next: () => {this.formChanges?.markSaved(); this.editor = null; this.draft = this.empty(); this.submission = null; this.notice = action === 'DRAFT' ? 'Borrador guardado. Puedes continuar más adelante.' : action === 'SUSPENDED' ? (withdrawing ? 'Solicitud retirada. El historial y los documentos se conservan.' : 'Habilitación suspendida. El historial se conserva.') : 'Solicitud enviada. AlgoCrédito revisará la información antes de que puedas abrir cuentas de ahorro.'; this.load(); this.changed.emit();},
        error: e => {this.draft.password = ''; this.draft.totpCode = ''; this.error = apiErrorMessage(e, 'No se pudo registrar la declaración.');
          // Si AlgoCrédito ya tiene la solicitud, el formulario se cierra y se muestra su estado.
          if (e?.error?.code === 'ACCOUNT_DECLARATION_UNDER_REVIEW') { this.formChanges?.markSaved(); this.editor = null; this.draft = this.empty(); this.submission = null; this.load(); }}
      });
  }
  openLink() { if (!this.links?.canRequest || this.busy) return; this.link = this.emptyLink(); const fixed=this.view?.institution.financialOperator?.current; if(fixed?.source==='REPRESENTED'){this.link.legalName=fixed.legalName;this.link.taxId=fixed.taxId??'';} this.linkSubmission = null; this.linkOpen = true; this.error = ''; this.notice = ''; this.cdr.markForCheck(); }
  async closeLink() { if (this.busy || !await this.unsaved.confirmDiscard('los datos de la institución')) return; this.linkOpen = false; this.link = this.emptyLink(); this.cdr.markForCheck(); }
  toggleLinkDocument(id: string, selected: boolean) {
    this.link.documentIds = selected ? [...new Set([...this.link.documentIds, id])] : this.link.documentIds.filter(x => x !== id);
  }
  uploadRepresentation(event: Event) {
    const input = event.target as HTMLInputElement, file = input.files?.[0];
    if (!file || this.linkReference.trim().length < 3 || this.busy || !this.view?.canManage) return;
    const payload = JSON.stringify([file.name, file.size, file.lastModified, file.type, 'REPRESENTATION', this.linkReference.trim()]);
    if (payload !== this.uploadAttempt?.payload) this.uploadAttempt = {payload, key: newIdempotencyKey()};
    this.busy = true; this.error = '';
    this.api.uploadEnablementDocument(file, 'REPRESENTATION', this.linkReference.trim(), this.uploadAttempt!.key)
      .pipe(takeUntilDestroyed(this.destroy), finalize(() => {this.busy = false; input.value = ''; this.cdr.markForCheck();})).subscribe({
        next: d => {this.toggleLinkDocument(d.id, true); this.linkReference = ''; this.uploadAttempt = null; this.load();},
        error: e => this.error = apiErrorMessage(e, 'No se pudo guardar el documento. Revisa el formato y vuelve a intentarlo.')
      });
  }
  submitLink() {
    if (!this.canSubmitLink || this.busy || !this.links) return;
    const body = {...this.link, legalName: this.link.legalName.trim(), taxId: this.link.taxId.replace(/\D/g, ''),
      representativeRole: this.link.representativeRole.trim(),representationValidUntil:this.link.representationValidUntil||null, termsVersion: this.links.termsVersion};
    const {password: _p, totpCode: _t, ...safe} = body;
    const payload = JSON.stringify(safe);
    if (payload !== this.linkSubmission?.payload) this.linkSubmission = {payload, key: newIdempotencyKey()};
    this.busy = true; this.error = '';
    this.api.requestInstitutionLink({...body, totpCode: body.totpCode || undefined, idempotencyKey: this.linkSubmission!.key})
      .pipe(takeUntilDestroyed(this.destroy), finalize(() => {this.busy = false; this.cdr.markForCheck();})).subscribe({
        next: () => {this.linkOpen = false; this.link = this.emptyLink(); this.linkSubmission = null;
          this.notice = 'Institución registrada. La revisará el equipo de AlgoCrédito antes de que puedas utilizarla.'; this.load();},
        error: e => {this.link.password = ''; this.link.totpCode = ''; this.error = apiErrorMessage(e, 'No se pudo registrar la institución.');}
      });
  }
  startEnding(link: InstitutionLink, kind: 'withdraw' | 'revoke') { this.linkEnding = {link, kind}; this.endReason = ''; this.endPassword = ''; this.endTotp = ''; this.error = ''; this.cdr.markForCheck(); }
  confirmEnding() {
    const ending = this.linkEnding;
    if (!ending || this.busy || this.endReason.trim().length < 3 || !this.endPassword) return;
    this.busy = true; this.error = '';
    this.api.endInstitutionLink(ending.link.id, ending.kind, {reason: this.endReason.trim(), expectedVersion: ending.link.version,
      password: this.endPassword, totpCode: this.endTotp || undefined})
      .pipe(takeUntilDestroyed(this.destroy), finalize(() => {this.busy = false; this.cdr.markForCheck();})).subscribe({
        next: () => {this.linkEnding = null; this.notice = ending.kind === 'withdraw' ? 'Solicitud retirada. El historial se conserva.'
          : 'Representación revocada. La operadora se conserva; se restringen nuevas operaciones y se mantienen las devoluciones autorizadas.'; this.load(); this.changed.emit();},
        error: e => {this.endPassword = ''; this.endTotp = ''; this.error = apiErrorMessage(e, 'No se pudo completar la acción.');}
      });
  }
  nameOpen=false;
  operatorName={legalName:'',reason:'',documentIds:[] as string[],password:'',totpCode:'',reference:''};
  private nameAttempt:{payload:string;key:string}|null=null;
  get nameDocuments(){return this.view?.documents.filter(d=>d.kind==='LEGAL_BASIS')??[];}
  get canSaveName(){return this.operatorName.legalName.trim().length>=3 && this.operatorName.reason.trim().length>=3
    && this.operatorName.documentIds.length>0 && Boolean(this.operatorName.password);}
  openName(){this.nameOpen=true;this.operatorName={legalName:this.view?.institution.financialOperator?.current?.legalName??'',reason:'',documentIds:[],password:'',totpCode:'',reference:''};this.nameAttempt=null;}
  async closeName(){if(this.busy||!await this.unsaved.confirmDiscard('el cambio de nombre de la operadora'))return;this.nameOpen=false;this.operatorName.password='';this.operatorName.totpCode='';this.cdr.markForCheck();}
  toggleNameDocument(id:string,selected:boolean){this.operatorName.documentIds=selected?[...new Set([...this.operatorName.documentIds,id])]:this.operatorName.documentIds.filter(x=>x!==id);}
  uploadNameEvidence(event:Event){
    const input=event.target as HTMLInputElement,file=input.files?.[0];if(!file||this.busy||this.operatorName.reference.trim().length<3)return;
    this.busy=true;this.error='';
    this.api.uploadEnablementDocument(file,'LEGAL_BASIS',this.operatorName.reference.trim(),newIdempotencyKey())
      .pipe(takeUntilDestroyed(this.destroy),finalize(()=>{this.busy=false;input.value='';this.cdr.markForCheck();})).subscribe({
       next:d=>{this.toggleNameDocument(d.id,true);this.operatorName.reference='';this.load();},error:e=>this.error=apiErrorMessage(e,'No se pudo guardar el respaldo legal.')});
  }
  saveName(){
    const current=this.view?.institution.financialOperator?.current;if(this.busy||!current||!this.canSaveName)return;
    const safe={legalName:this.operatorName.legalName.trim(),reason:this.operatorName.reason.trim(),documentIds:[...this.operatorName.documentIds].sort(),expectedVersion:current.version};
    const payload=JSON.stringify(safe);if(this.nameAttempt?.payload!==payload)this.nameAttempt={payload,key:newIdempotencyKey()};
    this.busy=true;this.error='';
    this.api.updateOperatorName({...safe,idempotencyKey:this.nameAttempt.key,password:this.operatorName.password,totpCode:this.operatorName.totpCode||undefined})
     .pipe(takeUntilDestroyed(this.destroy),finalize(()=>{this.busy=false;this.operatorName.password='';this.operatorName.totpCode='';this.cdr.markForCheck();})).subscribe({
      next:()=>{this.nameOpen=false;this.notice='Nombre de la misma entidad actualizado. Los préstamos y documentos anteriores conservan su identidad original.';this.load();this.changed.emit();},
      error:e=>this.error=apiErrorMessage(e,'No se pudo actualizar el nombre de la operadora.')});
  }
  download(id: string) {
    this.api.enablementDocument(id).pipe(takeUntilDestroyed(this.destroy)).subscribe({next: blob => {
      const url = URL.createObjectURL(blob), a = document.createElement('a'); a.href = url; a.download = 'documento-institucional'; a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }, error: e => {this.error = apiErrorMessage(e, 'No se pudo recuperar el documento.'); this.cdr.markForCheck();}});
  }
}

/** Misma regla del RNC dominicano que valida el servidor (dígito verificador). */
export function validRnc(value: string) {
  const digits = (value ?? '').replace(/\D/g, '');
  if (!/^\d{9}$/.test(digits) || /^(\d)\1{8}$/.test(digits)) return false;
  const weights = [7, 9, 8, 6, 5, 4, 3, 2];
  const remainder = weights.reduce((sum, w, i) => sum + Number(digits[i]) * w, 0) % 11;
  const check = remainder === 0 ? 2 : remainder === 1 ? 1 : 11 - remainder;
  return check === Number(digits[8]);
}
