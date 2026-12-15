import { CollateralValuationLinkComponent } from '../../../shared/components/collateral-valuation-link.component';
import { CollectionHistoryComponent } from '../../collections/components/collection-history.component';
import { UnsavedChangesDirective } from '../../../shared/ui/unsaved-changes.directive';
import { IdempotencyKeysService } from '../../../shared/services/idempotency-keys.service';
import { PageHeaderComponent } from '../../../shared/ui/page-header.component';
import { StatusBadgeComponent } from '../../../shared/ui/status-badge.component';
import { AppDatePipe, QuantityPipe } from '../../../shared/format/format.pipes';
import { LabelPipe } from '../../../shared/format/format.pipes';
import { CommonModule } from '@angular/common';
import { NOTES_MIN_LENGTH, SENSITIVE_REASON_MIN_LENGTH } from '../../../shared/utils/reason';
import { AWAITING_OTHER_REVIEWER, selfReviewBlocked } from '../../../shared/utils/self-review';
import { ChangeDetectorRef, Component, DestroyRef, inject, OnInit } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule, NgForm } from '@angular/forms';
import { ActivatedRoute, RouterLink } from '@angular/router';
import {
  LucideArrowLeft as ArrowLeft,
  LucideFileCheck2 as FileCheck2,
  LucideHistory as History,
  LucidePercent as Percent,
  LucideRefreshCcw as RefreshCcw,
  LucideShieldCheck as ShieldCheck,
  LucideUpload as Upload
} from '@lucide/angular';
import { catchError, finalize, firstValueFrom, forkJoin, of, switchMap, type Observable } from 'rxjs';
import { AuthApiService } from '../../auth/data-access/auth-api.service';
import { BrowserFileService } from '../../../shared/services/browser-file.service';
import { formatMoney } from '../../../shared/utils/currency';
import { IconComponent } from '../../../shared/ui/icon.component';
import { GeolocationCaptureComponent } from '../../geolocation/components/geolocation-capture.component';
import type { CollectionHistory } from '../../collections/models/collections.models';
import type { GuaranteeKind, GuaranteeOption, LoanDetail, LoanDocument, LoanGuarantees, LoanInterestRateChange, LoanWorkout } from '../models/loans.models';
import { LoanGuaranteeRelatedComponent } from '../components/loan-guarantee-related.component';
import type { GeolocationCaptureDraft } from '../../geolocation/models/geolocation.models';
import { SessionService } from '../../../core/session.service';
import { ToastService } from '../../../core/toast.service';
import { CollectionsApiService } from '../../collections/data-access/collections-api.service';
import { LoansApiService } from '../data-access/loans-api.service';
import { ConfirmationService } from '../../../core/confirmation.service';
import {
  canUploadLoanGuaranteeDocument,
  createEmptyLoanAgreementForm,
  createEmptyLoanCollateralForm,
  createEmptyLoanGuarantorForm,
  createEmptyLoanPromiseForm,
  createEmptyLoanWorkoutForm,
  createLoanWorkoutForm,
  isLoanWorkoutEligible,
  loanAgreementPayload,
  loanCollateralCreatePayload,
  loanCollateralLinkPayload,
  loanGuaranteeDocumentMetadata,
  loanGuaranteeTargets,
  loanGuarantorCreatePayload,
  loanGuarantorLinkPayload,
  loanOperationCodeLabel,
  loanOperationErrorMessage,
  loanOperationStatusLabel,
  loanPromisePayload,
  loanWorkoutPayload,
  loanWorkoutReviewPayload,
  signedLoanDocuments,
  createEmptyRateChangeForm,
  createRateChangeForm,
  loanRateChangeAllowed
} from '../domain/loan-operations-page.logic';
import type {
  LoanAgreementForm,
  LoanCollateralForm,
  LoanGuaranteeTarget,
  LoanGuarantorForm,
  LoanPromiseForm,
  LoanWorkoutForm,
  LoanWorkoutReviewAction
} from '../domain/loan-operations-page.types';

@Component({
  standalone: true,
  imports: [CollateralValuationLinkComponent, CollectionHistoryComponent, UnsavedChangesDirective, PageHeaderComponent, StatusBadgeComponent,
    AppDatePipe, QuantityPipe, LabelPipe, CommonModule, FormsModule, RouterLink, IconComponent,
    GeolocationCaptureComponent, LoanGuaranteeRelatedComponent],
  templateUrl: './loan-operations.page.html',
  styleUrl: './loan-operations.page.scss'
})
export class LoanOperationsPage implements OnInit {
  readonly notesMin = NOTES_MIN_LENGTH;
  private readonly route = inject(ActivatedRoute);
  private readonly collectionsApi = inject(CollectionsApiService);
  private readonly loansApi = inject(LoansApiService);
  private readonly authApi = inject(AuthApiService);
  private readonly session = inject(SessionService);
  private readonly toast = inject(ToastService);
  private readonly confirmation = inject(ConfirmationService);
  private readonly keys = inject(IdempotencyKeysService);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly destroy = inject(DestroyRef);
  private readonly browserFiles = inject(BrowserFileService);
  readonly icons = {
    ArrowLeft, FileCheck2, History, Percent, RefreshCcw, ShieldCheck, Upload
  };
  readonly loanId = this.route.snapshot.paramMap.get('id')!;
  loan: LoanDetail | null = null;
  guarantees: LoanGuarantees | null = null;
  guaranteeError = '';
  guarantorSelection: GuaranteeOption | null = null;
  collateralSelection: GuaranteeOption | null = null;
  savedGuarantorId = '';
  savedCollateralId = '';
  contactEditor: { id: string; phone: string; email: string; address: string; occupation: string } | null = null;
  collections: CollectionHistory | null = null;
  workouts: LoanWorkout[] = [];
  rateChanges: LoanInterestRateChange[] = [];
  rateChange = createEmptyRateChangeForm();
  documents: LoanDocument[] = [];
  loading = true;
  saving = false;
  error = '';
  guarantor: LoanGuarantorForm = createEmptyLoanGuarantorForm();
  collateral: LoanCollateralForm = createEmptyLoanCollateralForm();
  collateralLocation: GeolocationCaptureDraft | null = null;
  promise: LoanPromiseForm = createEmptyLoanPromiseForm();
  agreement: LoanAgreementForm = createEmptyLoanAgreementForm();
  workout: LoanWorkoutForm = createEmptyLoanWorkoutForm();
  documentTarget = '';
  documentTitle = '';
  documentType = 'IDENTITY_OR_OWNERSHIP';
  documentFile: File | null = null;

  get canViewGuarantees(): boolean { return this.session.hasPermission('guarantees.view'); }
  get canCreateGuarantees(): boolean { return this.canViewGuarantees && this.session.hasPermission('guarantees.create'); }
  get canCaptureGeolocation(): boolean { return this.session.hasPermission('geolocation.capture'); }
  get canValidate(): boolean { return this.session.hasPermission('guarantees.validate'); }
  get canArchiveGuarantees(): boolean { return this.session.hasPermission('guarantees.archive'); }
  get canViewCollections(): boolean { return this.session.hasPermission('collections.view'); }
  get canViewWorkouts(): boolean { return this.session.hasPermission('workouts.view'); }
  get canCreateCollections(): boolean { return this.session.hasPermission('collections.create'); }
  get canCreateWorkout(): boolean { return this.session.hasPermission('workouts.create'); }
  get canApproveWorkout(): boolean { return this.session.hasPermission('workouts.approve'); }
  readonly awaitingOtherReviewer = AWAITING_OTHER_REVIEWER;
  /** Quien solicitó el workout no lo revisa (salvo el propietario); el backend lo exige. */
  workoutSelfReviewBlocked(item: LoanWorkout): boolean {
    const current = this.session.session();
    return selfReviewBlocked(item.requestedById, { isTenantOwner: current?.isTenantOwner, userId: current?.user.id });
  }
  get canApplyWorkout(): boolean { return this.session.hasPermission('workouts.apply'); }
  get canReverseDisbursement(): boolean { return this.session.hasPermission('financial.disbursements.reverse'); }
  get canChangeRate(): boolean {
    return this.session.hasPermission('loans.interest-rate.change');
  }
  /** Solo un préstamo vivo tiene calendario futuro que recalcular. */
  get rateChangeAllowed(): boolean {
    return loanRateChangeAllowed(this.loan?.status);
  }
  get operationalDate(): string {
    return this.loan?.operationalDate ?? '';
  }
  get workoutEligible(): boolean {
    return isLoanWorkoutEligible(this.loan);
  }
  get signedDocuments(): LoanDocument[] {
    return signedLoanDocuments(this.documents);
  }
  get guaranteeTargets(): LoanGuaranteeTarget[] {
    return loanGuaranteeTargets(this.guarantees);
  }
  guaranteeName(kind: GuaranteeKind, id: string): string {
    if (kind === 'GUARANTOR') {
      const person = this.guarantees?.guarantors.find(item => item.id === id);
      return person ? `${person.firstName} ${person.lastName}` : 'Garante';
    }
    const asset = this.guarantees?.collateral.find(item => item.id === id);
    return asset ? `${asset.assetType} · ${asset.ownerName}` : 'Bien';
  }
  get activeGuarantors() { return this.guarantees?.guarantors.filter(item => item.isActive) ?? []; }

  ngOnInit(): void { this.load(); }

  load(): void {
    this.loading = true;
    this.error = '';
    this.guaranteeError = '';
    forkJoin({
      loan: this.loansApi.loanDetail(this.loanId),
      guarantees: this.canViewGuarantees ? this.loansApi.loanGuarantees(this.loanId).pipe(
        catchError(cause => {
          this.guaranteeError = loanOperationErrorMessage(cause, 'No pudimos cargar las garantías.');
          return of(null);
        })
      ) : of(null),
      collections: this.canViewCollections ? this.collectionsApi.loanCollectionHistory(this.loanId) : of(null),
      workouts: this.canViewWorkouts ? this.loansApi.loanWorkouts(this.loanId) : of([]),
      rateChanges: this.loansApi.interestRateChanges(this.loanId),
      documents: this.session.hasPermission('loans.contracts.view') ? this.loansApi.loanDocuments(this.loanId) : of([])
    }).pipe(finalize(() => {
      this.loading = false;
      this.cdr.detectChanges();
    })).subscribe({
      next: (response) => {
        this.loan = response.loan;
        this.guarantees = response.guarantees;
        this.collections = response.collections;
        this.workouts = response.workouts;
        this.rateChanges = response.rateChanges.items;
        this.documents = response.documents;
        this.rateChange = createRateChangeForm(response.loan);
        this.workout = createLoanWorkoutForm(response.loan);
        if (!this.guaranteeTargets.some(target => target.value === this.documentTarget)) {
          this.documentTarget = this.guaranteeTargets[0]?.value ?? '';
        }
        if (this.collateral.guarantorId && !this.activeGuarantors.some(item => item.id === this.collateral.guarantorId)) {
          this.collateral.guarantorId = '';
        }
      },
      error: (error) => this.error = loanOperationErrorMessage(
        error,
        'No pudimos cargar las operaciones.'
      )
    });
  }

  /** K4-B (FC-5): empresa garante. Solo aparecen empresas si la política K4 lo habilita. */
  companySearch = '';
  companyOptions: { id: string; name: string; documentNumber: string | null }[] = [];
  companyGuarantorId = '';
  companyRelationship = '';
  searchCompanies(): void {
    const term = this.companySearch.trim();
    if (!this.loan || term.length < 2) { this.companyOptions = []; return; }
    this.loansApi.loanClientOptions(term, 1, 20).subscribe({
      next: (page) => {
        this.companyOptions = page.items.filter((c) => c.partyType === 'COMPANY' && c.id !== this.loan?.clientId)
          .map((c) => ({ id: c.id, name: c.name ?? c.legalName ?? '', documentNumber: c.documentNumber ?? null }));
        this.cdr.markForCheck();
      }
    });
  }
  saveCompanyGuarantor(form: NgForm): void {
    if (!this.loan || !this.canCreateGuarantees || form.invalid || this.saving || !this.companyGuarantorId) {
      form.control.markAllAsTouched();
      return;
    }
    const link = loanGuarantorLinkPayload({ ...createEmptyLoanGuarantorForm(), relationshipToClient: this.companyRelationship });
    this.runGuaranteeAction(this.loansApi.createCompanyGuarantor(this.loan.clientId, this.companyGuarantorId).pipe(
      switchMap(({ id }) => this.loansApi.linkLoanGuarantor(this.loanId, id, link))), 'Empresa garante vinculada.', () => {
      this.companyGuarantorId = '';
      this.companyRelationship = '';
      this.companyOptions = [];
      this.companySearch = '';
    });
  }

  saveGuarantor(form: NgForm): void {
    if (!this.loan || !this.canCreateGuarantees || form.invalid || this.saving) {
      form.control.markAllAsTouched();
      return;
    }
    const existing = this.savedGuarantorId || this.guarantorSelection?.id;
    const link = loanGuarantorLinkPayload(this.guarantor);
    const record = existing ? of({ id: existing })
      : this.loansApi.createGuarantor(this.loan.clientId, loanGuarantorCreatePayload(this.guarantor));
    this.runGuaranteeAction(record.pipe(switchMap(({ id }) => {
      if (!existing) this.savedGuarantorId = id;
      return this.loansApi.linkLoanGuarantor(this.loanId, id, link);
    })), 'Garante vinculado.', () => {
      this.savedGuarantorId = '';
      this.guarantorSelection = null;
      this.guarantor = createEmptyLoanGuarantorForm();
    });
  }

  saveCollateral(form: NgForm): void {
    if (!this.loan || !this.canCreateGuarantees || form.invalid || this.saving) {
      form.control.markAllAsTouched();
      return;
    }
    const existing = this.savedCollateralId || this.collateralSelection?.id;
    const record = existing ? of({ id: existing })
      : this.loansApi.createCollateral(this.loan.clientId, loanCollateralCreatePayload(this.collateral, this.collateralLocation));
    this.runGuaranteeAction(record.pipe(switchMap(({ id }) => {
      if (!existing) this.savedCollateralId = id;
      return this.loansApi.linkLoanCollateral(this.loanId, id, loanCollateralLinkPayload());
    })), 'Bien vinculado.', () => {
      this.savedCollateralId = '';
      this.collateralSelection = null;
      this.collateral = createEmptyLoanCollateralForm();
      this.collateralLocation = null;
    });
  }

  editGuarantorContact(item: LoanGuarantees['guarantors'][number]): void {
    this.contactEditor = { id: item.id, phone: item.phone, email: item.email ?? '',
      address: item.address ?? '', occupation: item.occupation ?? '' };
  }

  saveGuarantorContact(form: NgForm): void {
    if (!this.canCreateGuarantees || !this.contactEditor || form.invalid || this.saving) return;
    const { id, phone, email, address, occupation } = this.contactEditor;
    this.runGuaranteeAction(this.loansApi.updateGuarantorContact(id, {
      phone, email: email.trim() || null, address, occupation
    }), 'Contacto actualizado.', () => this.contactEditor = null);
  }

  async validateGuarantee(kind: GuaranteeKind, id: string, status: 'VALIDATED' | 'REJECTED'): Promise<void> {
    if (!this.canValidate || this.saving) return;
    const note = await this.confirmation.askReason({
      title: status === 'VALIDATED' ? 'Validar registro' : 'Rechazar registro',
      message: 'La decisión se aplica al registro compartido y a los préstamos afectados según tu autorización.',
      confirmLabel: status === 'VALIDATED' ? 'Validar' : 'Rechazar',
      reason: { label: 'Nota de validación', minLength: NOTES_MIN_LENGTH, maxLength: 1000 },
      tone: status === 'REJECTED' ? 'danger' : 'primary'
    });
    if (!note || this.destroy.destroyed || this.saving) return;
    this.runGuaranteeAction(kind === 'GUARANTOR' ? this.loansApi.validateGuarantor(id, status, note)
      : this.loansApi.validateCollateral(id, status, note), 'Validación registrada.');
  }

  async archiveGuarantee(kind: GuaranteeKind | 'DOCUMENT', id: string): Promise<void> {
    if (!this.canArchiveGuarantees || this.saving) return;
    const document = kind === 'DOCUMENT';
    const reason = await this.confirmation.askReason({
      title: document ? 'Archivar documento' : 'Desvincular del préstamo',
      message: document ? 'El documento y sus versiones quedarán en el expediente.'
        : 'El registro quedará disponible en el historial de este préstamo. Se conservarán sus demás vínculos.',
      detail: document ? undefined : 'El vínculo dejará de contar para los requisitos vigentes del préstamo.',
      confirmLabel: document ? 'Archivar' : 'Desvincular',
      reason: { label: 'Motivo', minLength: SENSITIVE_REASON_MIN_LENGTH, maxLength: 1000 },
      tone: 'danger'
    });
    if (!reason || this.destroy.destroyed || this.saving) return;
    const request = kind === 'GUARANTOR' ? this.loansApi.archiveLoanGuarantor(id, reason)
      : kind === 'COLLATERAL' ? this.loansApi.archiveLoanCollateral(id, reason)
      : this.loansApi.archiveGuaranteeDocument(id, reason);
    this.runGuaranteeAction(request, document ? 'Documento archivado.' : 'Vínculo archivado.');
  }

  private runGuaranteeAction(request: Observable<unknown>, message: string, afterSuccess?: () => void): void {
    this.saving = true;
    this.guaranteeError = '';
    request.pipe(takeUntilDestroyed(this.destroy), finalize(() => {
      this.saving = false;
      if (!this.destroy.destroyed) this.cdr.markForCheck();
    })).subscribe({
      next: () => {
        afterSuccess?.();
        this.toast.success(message);
        this.load();
      },
      error: cause => this.guaranteeError = loanOperationErrorMessage(cause)
    });
  }

  pickFile(event: Event): void {
    this.documentFile = (event.target as HTMLInputElement).files?.[0] ?? null;
  }
  uploadDocument(): void {
    if (!this.canCreateGuarantees || this.saving || !canUploadLoanGuaranteeDocument(
      this.documentFile,
      this.documentTarget,
      this.documentTitle
    )) return;
    const documentFile = this.documentFile;
    if (!documentFile) return;
    this.runGuaranteeAction(this.loansApi.uploadGuaranteeDocument(
      documentFile,
      loanGuaranteeDocumentMetadata(
        this.documentTarget,
        this.documentType,
        this.documentTitle
      )
    ), 'Documento almacenado y versionado.', () => {
      this.documentFile = null;
      this.documentTitle = '';
    });
  }
  openGuaranteeDocument(id: string, name: string, download: boolean): void {
    this.loansApi.guaranteeDocumentContent(id, download).pipe(takeUntilDestroyed(this.destroy)).subscribe({
      next: (blob) => {
        if (download) this.browserFiles.download(blob, name);
        else this.browserFiles.open(blob);
      },
      error: (error) => this.fail(error)
    });
  }
  savePromise(form: NgForm): void {
    if (form.invalid || this.saving) { form.control.markAllAsTouched(); return; }
    this.saving = true;
    this.collectionsApi.createPaymentPromise(
      this.loanId,
      loanPromisePayload(this.promise)
    ).pipe(finalize(() => this.finish())).subscribe({
      next: () => { this.promise = createEmptyLoanPromiseForm(); this.toast.success('Promesa registrada.'); this.load(); },
      error: (error) => this.fail(error)
    });
  }
  saveAgreement(form: NgForm): void {
    if (form.invalid || this.saving) { form.control.markAllAsTouched(); return; }
    this.saving = true;
    this.collectionsApi.createPaymentAgreement(
      this.loanId,
      loanAgreementPayload(this.agreement)
    ).pipe(finalize(() => this.finish())).subscribe({
      next: () => {
        this.agreement = createEmptyLoanAgreementForm();
        this.toast.success('Acuerdo registrado.');
        this.load();
      },
      error: (error) => this.fail(error)
    });
  }
  saveRateChange(form: NgForm): void {
    if (form.invalid || this.saving) { form.control.markAllAsTouched(); return; }
    this.saving = true;
    this.loansApi.changeInterestRate(this.loanId, {
      annualInterestRate: Number(this.rateChange.annualInterestRate),
      effectiveFrom: this.rateChange.effectiveFrom,
      reason: this.rateChange.reason,
      // Se genera aquí y no en el servidor, y se conserva entre reintentos:
      // si la respuesta se pierde, la misma clave evita rehacer el calendario.
      idempotencyKey: this.keys.keyFor(`rate:${this.loanId}`)
    }).pipe(finalize(() => this.finish())).subscribe({
      next: (resultado) => {
        this.keys.release(`rate:${this.loanId}`);
        this.toast.success(
          `Tasa cambiada a ${resultado.newRate}% desde ${resultado.effectiveFrom}. `
          + `${resultado.replacedInstallments} cuota(s) recalculada(s).`
        );
        this.load();
      },
      error: (error) => this.fail(error)
    });
  }

  saveWorkout(form: NgForm): void {
    if (form.invalid || this.saving) { form.control.markAllAsTouched(); return; }
    this.saving = true;
    this.loansApi.createLoanWorkout(
      this.loanId,
      loanWorkoutPayload(
        this.workout,
        this.loan?.productId ?? null,
        this.keys.keyFor(`workout:${this.loanId}`)
      )
    ).pipe(finalize(() => this.finish())).subscribe({
      next: () => { this.keys.release(`workout:${this.loanId}`); this.toast.success('Operación enviada a aprobación.'); this.load(); },
      error: (error) => this.fail(error)
    });
  }
  reviewWorkout(item: LoanWorkout, action: LoanWorkoutReviewAction, documentId: string): void {
    // Una revisión en vuelo no se repite con un segundo clic.
    if (this.saving) return;
    this.saving = true;
    this.loansApi.reviewLoanWorkout(
      item.id,
      loanWorkoutReviewPayload(action, documentId)
    ).pipe(finalize(() => this.finish())).subscribe({
      next: () => { this.toast.success('Revisión registrada.'); this.load(); },
      error: (error) => this.fail(error)
    });
  }
  generateWorkoutDocument(item: LoanWorkout): void {
    this.loansApi.generateWorkoutDocument(item.id).subscribe({
      next: () => { this.toast.success('Adenda o contrato generado con hash de integridad.'); this.load(); },
      error: (error) => this.fail(error)
    });
  }
  openWorkoutDocument(item: LoanWorkout): void {
    this.loansApi.workoutDocumentPdf(item.id).subscribe({
      next: (blob) => this.browserFiles.open(blob),
      error: (error) => this.fail(error)
    });
  }
  /** Antes y después, con cifras: es lo que cambia en el crédito. */
  private workoutSummary(item: LoanWorkout) {
    const before = item.previousSnapshot ?? {};
    const after = item.proposedSnapshot ?? {};
    const money = (value: unknown) => typeof value === 'number' || typeof value === 'string' ? this.money(Number(value)) : '—';
    const text = (value: unknown) => value === undefined || value === null ? '—' : String(value);
    return [
      { label: 'Operación', value: item.workoutType === 'REFINANCING' ? 'Refinanciamiento' : 'Reestructuración' },
      { label: 'Capital', value: `${money(before['principal'])} → ${money(after['principal'])}`, emphasis: true },
      { label: 'Tasa anual', value: `${text(before['annualInterestRate'])}% → ${text(after['annualInterestRate'])}%` },
      { label: 'Cuotas', value: `${text(before['installmentCount'])} → ${text(after['installmentCount'])}` },
      { label: 'Calendario nuevo', value: `${item.proposedSchedule?.length ?? 0} cuotas` }
    ];
  }

  async applyWorkout(item: LoanWorkout): Promise<void> {
    const confirmado = await this.confirmation.ask({
      title: 'Aplicar la operación al crédito',
      message: 'El préstamo actual se cancela y se sustituye por las condiciones nuevas.',
      summary: this.workoutSummary(item),
      detail: 'Se hace en una sola transacción y queda en el historial. No se puede deshacer.',
      confirmLabel: 'Aplicar', tone: 'danger'
    });
    if (!confirmado || this.saving) return;
    this.saving = true;
    const scope = `workout-apply:${item.id}`;
    this.loansApi.applyLoanWorkout(item.id, this.keys.keyFor(scope)).pipe(finalize(() => this.finish())).subscribe({
      next: () => { this.keys.release(scope); this.toast.success('Operación aplicada en una transacción.'); this.load(); },
      error: (error) => this.fail(error)
    });
  }
  async reverseDisbursement(): Promise<void> {
    if (!this.loan?.disbursementId) return;
    /*
     * Revertir un desembolso mueve dinero de vuelta y deja un asiento
     * compensatorio permanente. Motivo y reautenticación se piden en la misma
     * confirmación, junto al resumen de lo que no tiene marcha atrás.
     */
    const mfaEnabled = await firstValueFrom(this.authApi.mfaStatus())
      .then((status) => status.enabled)
      .catch(() => false);
    const confirmado = await this.confirmation.askReauthenticated({
      title: 'Confirmar reversión del desembolso',
      message: 'Se revertirá el desembolso de este préstamo.',
      summary: [
        { label: 'Préstamo', value: `${this.loan.loanNumber} · ${this.loan.clientName}` },
        { label: 'Monto que vuelve', value: this.money(this.loan.principal), emphasis: true },
        { label: 'Cuotas que se anulan', value: String(this.loan.installmentCount) },
        ...(this.loan.disbursementDate ? [{ label: 'Desembolsado el', value: this.loan.disbursementDate.slice(0, 10) }] : [])
      ],
      detail: 'No borra el original: se registra un asiento compensatorio que '
        + 'queda en el historial. No se puede deshacer.',
      reason: {
        label: 'Motivo de la reversión',
        minLength: SENSITIVE_REASON_MIN_LENGTH,
        maxLength: 1000,
        hint: `Mínimo ${SENSITIVE_REASON_MIN_LENGTH} caracteres. Queda en la auditoría.`
      },
      reauthentication: {
        username: this.session.session()?.user.username ?? '',
        mfaEnabled
      },
      confirmLabel: 'Revertir desembolso',
      tone: 'danger'
    });
    if (!confirmado || this.saving || !this.loan?.disbursementId) return;
    this.saving = true;
    const { reason, ...credentials } = confirmado;
    this.loansApi.reverseDisbursement(this.loan.disbursementId, reason, credentials).pipe(finalize(() => this.finish())).subscribe({
      next: () => { this.toast.success('Desembolso revertido con registro compensatorio.'); this.load(); },
      error: (error) => this.fail(error)
    });
  }
  money(value: number): string {
    return formatMoney(value, this.loan?.currency ?? 'DOP');
  }
  state(value: string): string {
    return loanOperationStatusLabel(value);
  }
  label(value: string): string {
    return loanOperationCodeLabel(value);
  }
  private finish(): void { this.saving = false; this.cdr.detectChanges(); }
  private fail(error: unknown): void {
    this.toast.error(loanOperationErrorMessage(error));
  }
}
