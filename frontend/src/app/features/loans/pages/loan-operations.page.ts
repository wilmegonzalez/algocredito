import { CollectionHistoryComponent } from '../../collections/components/collection-history.component';
import { UnsavedChangesDirective } from '../../../shared/ui/unsaved-changes.directive';
import { IdempotencyKeysService } from '../../../shared/services/idempotency-keys.service';
import { PageHeaderComponent } from '../../../shared/ui/page-header.component';
import { StatusBadgeComponent } from '../../../shared/ui/status-badge.component';
import { AppDatePipe } from '../../../shared/format/format.pipes';
import { LabelPipe } from '../../../shared/format/format.pipes';
import { CommonModule } from '@angular/common';
import { NOTES_MIN_LENGTH, SENSITIVE_REASON_MIN_LENGTH } from '../../../shared/utils/reason';
import { AWAITING_OTHER_REVIEWER, selfReviewBlocked } from '../../../shared/utils/self-review';
import { ChangeDetectorRef, Component, inject, OnInit } from '@angular/core';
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
import { finalize, firstValueFrom, forkJoin } from 'rxjs';
import { AuthApiService } from '../../auth/data-access/auth-api.service';
import { BrowserFileService } from '../../../shared/services/browser-file.service';
import { formatMoney } from '../../../shared/utils/currency';
import { IconComponent } from '../../../shared/ui/icon.component';
import { GeolocationCaptureComponent } from '../../geolocation/components/geolocation-capture.component';
import type { CollectionHistory } from '../../collections/models/collections.models';
import type { LoanDetail, LoanDocument, LoanGuarantees, LoanInterestRateChange, LoanWorkout } from '../models/loans.models';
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
  loanOperationReason,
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
  imports: [CollectionHistoryComponent, UnsavedChangesDirective, PageHeaderComponent, StatusBadgeComponent,  AppDatePipe, LabelPipe,CommonModule, FormsModule, RouterLink, IconComponent, GeolocationCaptureComponent],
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
  private readonly browserFiles = inject(BrowserFileService);
  readonly icons = {
    ArrowLeft, FileCheck2, History, Percent, RefreshCcw, ShieldCheck, Upload
  };
  readonly loanId = this.route.snapshot.paramMap.get('id')!;
  loan: LoanDetail | null = null;
  guarantees: LoanGuarantees | null = null;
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

  get canCreateGuarantees(): boolean { return this.session.hasPermission('guarantees.create'); }
  get canCaptureGeolocation(): boolean { return this.session.hasPermission('geolocation.capture'); }
  get canValidate(): boolean { return this.session.hasPermission('guarantees.validate'); }
  get canArchiveGuarantees(): boolean { return this.session.hasPermission('guarantees.archive'); }
  get canCreateCollections(): boolean { return this.session.hasPermission('collections.create'); }
  get canCreateWorkout(): boolean { return this.session.hasPermission('workouts.create'); }
  get canApproveWorkout(): boolean { return this.session.hasPermission('workouts.approve'); }
  readonly awaitingOtherReviewer = AWAITING_OTHER_REVIEWER;
  /** Quien solicitó el workout no lo revisa (salvo el propietario); el backend lo exige. */
  workoutSelfReviewBlocked(item: LoanWorkout): boolean {
    const current = this.session.session();
    return selfReviewBlocked(item.requestedById, { role: current?.role, userId: current?.user.id });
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

  ngOnInit(): void { this.load(); }

  load(): void {
    this.loading = true;
    this.error = '';
    forkJoin({
      loan: this.loansApi.loanDetail(this.loanId),
      guarantees: this.loansApi.loanGuarantees(this.loanId),
      collections: this.collectionsApi.loanCollectionHistory(this.loanId),
      workouts: this.loansApi.loanWorkouts(this.loanId),
      rateChanges: this.loansApi.interestRateChanges(this.loanId),
      documents: this.loansApi.loanDocuments(this.loanId)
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
        if (!this.documentTarget && this.guaranteeTargets.length) {
          this.documentTarget = this.guaranteeTargets[0].value;
        }
      },
      error: (error) => this.error = loanOperationErrorMessage(
        error,
        'No pudimos cargar las operaciones.'
      )
    });
  }

  saveGuarantor(form: NgForm): void {
    if (!this.loan || form.invalid || this.saving) { form.control.markAllAsTouched(); return; }
    this.saving = true;
    this.loansApi.createGuarantor(
      this.loan.clientId,
      loanGuarantorCreatePayload(this.guarantor)
    ).subscribe({
      next: ({ id }) => this.loansApi.linkLoanGuarantor(
        this.loanId,
        id,
        loanGuarantorLinkPayload(this.guarantor)
      ).pipe(finalize(() => this.finish())).subscribe({
        next: () => { this.guarantor = createEmptyLoanGuarantorForm(); this.toast.success('Garante vinculado.'); this.load(); },
        error: (error) => this.fail(error)
      }),
      error: (error) => { this.finish(); this.fail(error); }
    });
  }

  saveCollateral(form: NgForm): void {
    if (!this.loan || form.invalid || this.saving) { form.control.markAllAsTouched(); return; }
    this.saving = true;
    this.loansApi.createCollateral(
      this.loan.clientId,
      loanCollateralCreatePayload(this.collateral, this.collateralLocation)
    ).subscribe({
      next: ({ id }) => this.loansApi.linkLoanCollateral(
        this.loanId,
        id,
        loanCollateralLinkPayload()
      ).pipe(finalize(() => this.finish())).subscribe({
        next: () => {
          this.collateral = createEmptyLoanCollateralForm();
          this.collateralLocation = null;
          this.toast.success('Bien vinculado.');
          this.load();
        },
        error: (error) => this.fail(error)
      }),
      error: (error) => { this.finish(); this.fail(error); }
    });
  }

  validateGuarantor(id: string, status: 'VALIDATED'|'REJECTED'): void {
    this.loansApi.validateGuarantor(id, status, 'Validación realizada desde expediente del préstamo.')
      .subscribe({ next: () => { this.toast.success('Validación registrada.'); this.load(); }, error: (error) => this.fail(error) });
  }
  validateCollateral(id: string, status: 'VALIDATED'|'REJECTED'): void {
    this.loansApi.validateCollateral(id, status, 'Validación realizada desde expediente del préstamo.')
      .subscribe({ next: () => { this.toast.success('Validación registrada.'); this.load(); }, error: (error) => this.fail(error) });
  }
  async archiveGuarantor(id: string): Promise<void> {
    const confirmado = await this.confirmation.ask({
      title: 'Confirmar archivado',
      message: 'Se archivará el garante.',
      detail: 'No se elimina: deja de contar para el expediente y para los '
        + 'requisitos de desembolso, y sigue en el historial.',
      confirmLabel: 'Archivar',
      tone: 'danger'
    });
    if (!confirmado) return;
    const reason = this.archiveReason();
    if (!reason) return;
    this.loansApi.archiveLoanGuarantor(id, reason).subscribe({
      next: () => { this.toast.success('Vínculo archivado.'); this.load(); },
      error: (error) => this.fail(error)
    });
  }
  async archiveCollateral(id: string): Promise<void> {
    const confirmado = await this.confirmation.ask({
      title: 'Confirmar archivado',
      message: 'Se archivará la garantía.',
      detail: 'No se elimina: deja de contar para el expediente y para los '
        + 'requisitos de desembolso, y sigue en el historial.',
      confirmLabel: 'Archivar',
      tone: 'danger'
    });
    if (!confirmado) return;
    const reason = this.archiveReason();
    if (!reason) return;
    this.loansApi.archiveLoanCollateral(id, reason).subscribe({
      next: () => { this.toast.success('Garantía archivada.'); this.load(); },
      error: (error) => this.fail(error)
    });
  }
  async archiveDocument(id: string): Promise<void> {
    const confirmado = await this.confirmation.ask({
      title: 'Confirmar archivado',
      message: 'Se archivará el documento.',
      detail: 'No se elimina: deja de contar para el expediente y para los '
        + 'requisitos de desembolso, y sigue en el historial.',
      confirmLabel: 'Archivar',
      tone: 'danger'
    });
    if (!confirmado) return;
    const reason = this.archiveReason();
    if (!reason) return;
    this.loansApi.archiveGuaranteeDocument(id, reason).subscribe({
      next: () => { this.toast.success('Documento archivado con historial.'); this.load(); },
      error: (error) => this.fail(error)
    });
  }
  pickFile(event: Event): void {
    this.documentFile = (event.target as HTMLInputElement).files?.[0] ?? null;
  }
  uploadDocument(): void {
    if (!canUploadLoanGuaranteeDocument(
      this.documentFile,
      this.documentTarget,
      this.documentTitle
    )) return;
    const documentFile = this.documentFile;
    if (!documentFile) return;
    this.saving = true;
    this.loansApi.uploadGuaranteeDocument(
      documentFile,
      loanGuaranteeDocumentMetadata(
        this.documentTarget,
        this.documentType,
        this.documentTitle
      )
    ).pipe(finalize(() => this.finish())).subscribe({
      next: () => {
        this.documentFile = null; this.documentTitle = '';
        this.toast.success('Documento almacenado y versionado.'); this.load();
      },
      error: (error) => this.fail(error)
    });
  }
  downloadGuaranteeDocument(id: string, name: string): void {
    this.loansApi.guaranteeDocumentContent(id, true).subscribe({
      next: (blob) => this.browserFiles.download(blob, name),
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
  private archiveReason(): string | null {
    return loanOperationReason(
      window.prompt('Motivo obligatorio del archivado:')
    );
  }
}
