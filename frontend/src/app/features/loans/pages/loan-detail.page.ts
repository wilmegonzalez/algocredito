import { EconomicGroupLinkComponent } from '../../../shared/components/economic-group-link.component';
import { formatMoney } from '../../../shared/utils/currency';
import { IdempotencyKeysService } from '../../../shared/services/idempotency-keys.service';
import type { ConfirmationSummaryRow } from '../../../core/confirmation.service';
import { HttpErrorResponse } from '@angular/common/http';
import { REASON_MIN_LENGTH } from '../../../shared/utils/reason';
import { ChangeDetectorRef, Component, DestroyRef, inject, OnInit } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router } from '@angular/router';
import { finalize, forkJoin, Observable } from 'rxjs';
import { ConfirmationService } from '../../../core/confirmation.service';
import type { AuditLog } from '../../../shared/models/audit.models';
import { EntityTimelineComponent } from '../../timeline/components/entity-timeline.component';
import { LoanOverviewPanelComponent } from '../components/loan-overview-panel.component';
import type { Branch } from '../../organization/models/organization.models';
import type { LoanContract, LoanDetail, LoanDocument, LoanReviewRestriction } from '../models/loans.models';
import { loanReviewNotice } from '../domain/loan-review-notice';
import { apiErrorMessage } from '../../../shared/utils/ui-error';
import { SessionService } from '../../../core/session.service';
import { ToastService } from '../../../core/toast.service';
import { LoansApiService } from '../data-access/loans-api.service';
import { OrganizationApiService } from '../../organization/data-access/organization-api.service';
import {
  AmortizationScheduleComponent
} from '../components/amortization-schedule.component';
import { requirementLabel as localizedRequirementLabel } from '../../../shared/utils/ui-language';
import { BrowserFileService } from '../../../shared/services/browser-file.service';
import {
  approvalProgress,
  isApprovableLoanStatus,
  isEditableLoanStatus,
  type LoanActionMode
} from '../domain/loan-detail.presenter';
import {
  LoanDetailHeaderComponent,
  type LoanHeaderAction
} from '../components/loan-detail-header.component';
import { LoanSummaryComponent } from '../components/loan-summary.component';
import { LoanHistoryComponent } from '../components/loan-history.component';
import { LoanDocumentsComponent } from '../components/loan-documents.component';
import { LoanAuditComponent } from '../components/loan-audit.component';
import { AutoDebitMandatesComponent } from '../../accounts/components/autodebit-mandates.component';
import {
  LoanActionDialogComponent,
  type LoanActionSubmission
} from '../components/loan-action-dialog.component';
import { LoanArchiveDialogComponent } from '../components/loan-archive-dialog.component';
import {
  LoanBranchTransferDialogComponent,
  type LoanBranchTransferRequest
} from '../components/loan-branch-transfer-dialog.component';

import { QuickActionsComponent, type QuickAction } from '../../../shared/ui/quick-actions.component';
import { allowedActions, loanQuickActions } from '../../../shared/utils/quick-actions';
import { selfReviewBlocked } from '../../../shared/utils/self-review';
import { FavoriteToggleComponent } from '../../../shared/ui/favorite-toggle.component';
import { RecentItemsService } from '../../../shared/services/recent-items.service';
import { UnsavedChangesService } from '../../../shared/services/unsaved-changes.service';

import { CreditAssessmentHistoryComponent } from '../components/credit-assessment-history.component';

import { LoanBusinessSignaturesComponent } from '../components/loan-business-signatures.component';

/** Pestañas del expediente y el valor que cada una lleva en `?vista=`. */
export type LoanFileTab = 'resumen' | 'pagos' | 'cronograma' | 'evaluacion' | 'documentos' | 'actividad' | 'administracion';
const TAB_BY_VIEW: Record<string, LoanFileTab> = {
  resumen: 'resumen', pagos: 'pagos', amortizacion: 'cronograma', cronograma: 'cronograma',
  evaluacion: 'evaluacion', contrato: 'documentos', documentos: 'documentos', actividad: 'actividad', administracion: 'administracion'
};
const VIEW_BY_TAB: Record<LoanFileTab, string> = {
  resumen: 'resumen', pagos: 'pagos', cronograma: 'amortizacion', evaluacion: 'evaluacion', documentos: 'contrato',
  actividad: 'actividad', administracion: 'administracion'
};
export interface LoanFileTabItem { id: LoanFileTab; label: string; hint: string; count?: number; pending?: boolean; }

@Component({
  standalone: true,
  imports: [EconomicGroupLinkComponent,
    AmortizationScheduleComponent,
    LoanDetailHeaderComponent,
    LoanSummaryComponent,
    LoanHistoryComponent,
    LoanDocumentsComponent,
    LoanAuditComponent,
    CreditAssessmentHistoryComponent,
    LoanActionDialogComponent,
    LoanArchiveDialogComponent, QuickActionsComponent,
    EntityTimelineComponent,
    FavoriteToggleComponent,
    LoanOverviewPanelComponent, AutoDebitMandatesComponent, LoanBranchTransferDialogComponent, LoanBusinessSignaturesComponent],
  templateUrl: './loan-detail.page.html',
  styleUrl: './loan-detail.page.scss'
})
export class LoanDetailPage implements OnInit {

  /**
   * Acciones rápidas de la ficha. Solo llevan a la pantalla autoritativa: la
   * lógica financiera no se duplica aquí.
   */
  get quickActions(): QuickAction[] {
    if (!this.loan) return [];
    return allowedActions(
      loanQuickActions({
        loanId: this.loan.id,
        clientId: this.loan.clientId,
        status: this.loan.status
      }),
      (permission) => this.session.hasPermission(permission)
    // «Registrar pago» ya es el botón principal de la cabecera y el siguiente paso lo explica: aquí se repetía.
    ).filter((action) => action.label !== 'Registrar pago');
  }
  private readonly loansApi = inject(LoansApiService);
  private readonly organizationApi = inject(OrganizationApiService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly destroyRef = inject(DestroyRef);
  private readonly unsaved = inject(UnsavedChangesService);
  private readonly unsavedToken = Symbol('loan-attachment');
  private readonly session = inject(SessionService);
  private readonly confirmation = inject(ConfirmationService);
  private readonly toast = inject(ToastService);
  private readonly browserFiles = inject(BrowserFileService);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly recents = inject(RecentItemsService);
  private readonly recentLease = this.recents.capture();
  loan: LoanDetail | null = null;
  contracts: LoanContract[] = [];
  /** K4-B: contrato vigente pendiente de firmas de los representantes de la empresa. */
  get currentBusinessContract(): LoanContract | null {
    return this.contracts.find((c) => c.status === 'GENERATED') ?? this.contracts.find((c) => c.status === 'SIGNED') ?? null;
  }
  reloadAfterBusinessSignature(): void { this.load(); }
  documents: LoanDocument[] = [];
  /** `null` mientras se consulta la plantilla de contrato de la empresa. */
  hasContractTemplate: boolean | null = null;
  auditEvents: AuditLog[] = [];
  branches: Branch[] = [];
  auditTotal = 0;
  auditPage = 1;
  auditTotalPages = 1;
  loading = true;
  loadError = '';
  actionMode: LoanActionMode | null = null;
  actionError = '';
  acting = false;
  selectedContract: LoanContract | null = null;
  documentType: 'ADDENDUM' | 'ADDITIONAL' = 'ADDITIONAL';
  documentTitle = '';
  documentFile: File | null = null;
  uploadingDocument = false;
  archiveTarget: {
    kind: 'CONTRACT' | 'DOCUMENT';
    id: string;
    label: string;
  } | null = null;
  archiveError = '';
  archiving = false;
  transferOpen = false;
  transferringBranch = false;
  tab: LoanFileTab = 'resumen';

  ngOnInit(): void {
    // Un anexo elegido y no enviado sobrevive al cambio de pestaña (vive aquí, no en el campo de archivo), pero se
    // perdería al salir de la ficha o recargar: el guardián de rutas y el aviso del navegador preguntan antes.
    this.unsaved.register(this.unsavedToken, () => this.hasPendingAttachment);
    this.destroyRef.onDestroy(() => this.unsaved.unregister(this.unsavedToken));
    // La pestaña sigue a la URL: un enlace «Ver amortización» de la propia ficha cambia la vista sin recargar.
    this.route.queryParamMap.pipe(takeUntilDestroyed(this.destroyRef)).subscribe((params) => {
      this.tab = this.allowedTab(TAB_BY_VIEW[params.get('vista') ?? ''] ?? 'resumen');
      this.cdr.markForCheck();
    });
    this.load();
  }

  get canViewClient(): boolean { return this.session.hasPermission('clients.view'); }

  /** Pestañas que la persona puede abrir. Las cifras son conteos de lo ya cargado, no dinero. */
  get tabs(): LoanFileTabItem[] {
    const loan = this.loan;
    const items: LoanFileTabItem[] = [
      { id: 'resumen', label: 'Resumen', hint: loan?.disbursementDate ? 'Condiciones pactadas' : 'Requisitos y condiciones' },
      { id: 'pagos', label: 'Pagos', hint: this.canViewAutoDebit ? 'Abonos, recibos y débitos' : 'Abonos y recibos',
        count: loan?.payments.length ?? 0 },
      { id: 'cronograma', label: 'Cronograma', hint: 'Cuotas y amortización' },
      { id: 'evaluacion', label: 'Evaluación', hint: 'Capacidad de pago y versiones' }
    ];
    if (this.canViewContracts) {
      items.push({ id: 'documentos', label: 'Documentos',
        hint: this.documentFile ? 'Anexo sin adjuntar' : 'Contrato, firmas y anexos', pending: Boolean(this.documentFile),
        count: this.contracts.length + this.documents.length });
    }
    items.push(
      { id: 'actividad', label: 'Actividad', hint: this.canViewAudit ? 'Historia y auditoría' : 'Historia del préstamo' },
      { id: 'administracion', label: 'Administración', hint: 'Sucursal y traslado' }
    );
    return items;
  }

  private allowedTab(tab: LoanFileTab): LoanFileTab {
    return tab === 'documentos' && !this.canViewContracts ? 'resumen' : tab;
  }

  selectTab(tab: LoanFileTab, focus = false): void {
    this.tab = this.allowedTab(tab);
    void this.router.navigate([], {
      relativeTo: this.route,
      queryParams: { vista: this.tab === 'resumen' ? null : VIEW_BY_TAB[this.tab] },
      queryParamsHandling: 'merge',
      replaceUrl: true
    });
    if (focus) globalThis.document?.getElementById(`loan-tab-${this.tab}`)?.focus();
  }

  /** Flechas, Inicio y Fin recorren las pestañas, como en cualquier lista de pestañas. */
  onTabKeydown(event: KeyboardEvent): void {
    const ids = this.tabs.map((item) => item.id);
    const index = ids.indexOf(this.tab);
    const next = event.key === 'ArrowRight' ? ids[(index + 1) % ids.length]
      : event.key === 'ArrowLeft' ? ids[(index - 1 + ids.length) % ids.length]
        : event.key === 'Home' ? ids[0]
          : event.key === 'End' ? ids[ids.length - 1]
            : null;
    if (!next) return;
    event.preventDefault();
    this.selectTab(next, true);
  }

  get canRegisterPayment(): boolean { return this.session.hasPermission('payments.create'); }
  get canEdit(): boolean { return this.session.hasPermission('loans.edit'); }
  get canApprove(): boolean {
    return this.session.hasPermission('loans.approve') && !this.reviewRestriction;
  }
  /** Rechazar solo le está vedado a quien creó la solicitud. */
  get canReject(): boolean {
    return this.session.hasPermission('loans.approve') && this.reviewRestriction !== 'CREATOR';
  }
  /** Quien creó la solicitud no la revisa (salvo el propietario); el backend lo exige. */
  get selfReviewBlocked(): boolean {
    return this.session.hasPermission('loans.approve') && this.reviewRestriction === 'CREATOR';
  }
  /**
   * El motivo lo da el backend con la misma regla que aplica al revisar; si
   * una respuesta antigua no lo trae, se conserva la regla del creador.
   */
  get reviewRestriction(): LoanReviewRestriction | null {
    if (this.loan?.reviewRestriction !== undefined) return this.loan.reviewRestriction;
    const current = this.session.session();
    return selfReviewBlocked(this.loan?.createdById, { isTenantOwner: current?.isTenantOwner, userId: current?.user.id })
      ? 'CREATOR' : null;
  }
  /** Lo que se explica en lugar de ofrecer Aprobar. */
  get reviewNotice(): string {
    if (!this.session.hasPermission('loans.approve')) return '';
    return loanReviewNotice(this.reviewRestriction);
  }
  get canDisburse(): boolean { return this.session.hasPermission('loans.disburse'); }
  get canViewContracts(): boolean { return this.session.hasPermission('loans.contracts.view'); }
  /** 171: débitos automáticos de cuotas desde una cuenta del titular (sección opcional). */
  get canViewAutoDebit(): boolean { return this.session.hasPermission('accounts.view'); }
  get canManageContracts(): boolean { return this.session.hasPermission('loans.contracts.manage'); }
  get canArchiveContracts(): boolean { return this.session.hasPermission('loans.contracts.archive'); }
  get canViewAudit(): boolean { return this.session.hasPermission('loans.audit.view'); }
  get canTransferBranch(): boolean {
    return this.session.hasPermission('branches.loans.transfer');
  }
  get canViewOperations(): boolean {
    return this.session.hasPermission('guarantees.view')
      || this.session.hasPermission('collections.view')
      || this.session.hasPermission('workouts.view');
  }
  get editable(): boolean {
    return isEditableLoanStatus(this.loan?.status);
  }
  get reviewable(): boolean {
    return isEditableLoanStatus(this.loan?.status);
  }
  get approvable(): boolean {
    return isApprovableLoanStatus(this.loan?.status);
  }
  load(): void {
    const loanId = this.route.snapshot.paramMap.get('id');
    if (!loanId) {
      this.loading = false;
      this.loadError = 'El identificador del préstamo no es válido.';
      return;
    }
    this.loading = true;
    this.loadError = '';
    this.loansApi.loanDetail(loanId).pipe(
      finalize(() => {
        this.loading = false;
        this.cdr.detectChanges();
      })
    ).subscribe({
      next: (loan) => {
        this.loan = loan;
        // Con el préstamo ya cargado: una entrada en recientes que apunte a
        // algo inaccesible sería peor que no tenerla.
        this.recents.visit({
          kind: 'LOAN',
          id: loan.id,
          label: `Préstamo ${loan.loanNumber}`,
          caption: loan.clientName,
          route: `/prestamos/${loan.id}`
        }, this.recentLease);
        this.loadRelated(loan.id);
        if (this.canTransferBranch) this.loadBranches();
      },
      error: (error) => {
        this.loan = null;
        this.loadError = apiErrorMessage(error, 'No pudimos cargar el detalle del préstamo.');
      }
    });
  }

  private loadBranches(): void {
    this.organizationApi.branches(false, 1, 100).subscribe({
      next: (response) => {
        this.branches = response.items.filter((branch) => branch.status === 'ACTIVE');
        this.cdr.detectChanges();
      },
      error: () => this.toast.error('No pudimos cargar las sucursales disponibles.')
    });
  }

  openTransfer(event?: Event): void {
    if (!this.canTransferBranch) return;
    // Safari no enfoca un botón al hacer clic: sin esto, al cerrar el diálogo el foco no vuelve a su origen.
    if (event?.currentTarget instanceof HTMLElement) event.currentTarget.focus({ preventScroll: true });
    this.transferOpen = true;
  }

  closeTransfer(): void {
    if (this.transferringBranch) return;
    this.transferOpen = false;
  }

  async transferBranch(request: LoanBranchTransferRequest): Promise<void> {
    if (!this.loan || !this.canTransferBranch || this.transferringBranch) return;
    const reason = request.reason.trim();
    if (!request.branchId) {
      this.toast.error('Selecciona la nueva sucursal administradora.');
      return;
    }
    if (reason.length < REASON_MIN_LENGTH) {
      this.toast.error(`Indica un motivo de al menos ${REASON_MIN_LENGTH} caracteres.`);
      return;
    }
    const target = this.branches.find((branch) => branch.id === request.branchId);
    if (!target) return;
    const confirmed = await this.confirmation.ask({
      title: 'Transferir préstamo',
      message: `La administración de este préstamo pasará a ${target.name}.`,
      detail: 'No cambiarán el saldo, cronograma, contratos ni pagos históricos.',
      confirmLabel: 'Transferir'
    });
    if (!confirmed) return;
    this.transferringBranch = true;
    this.organizationApi.transferLoanBranch(this.loan.id, target.id, reason).pipe(
      finalize(() => {
        this.transferringBranch = false;
        this.cdr.detectChanges();
      })
    ).subscribe({
      next: () => {
        this.transferOpen = false;
        this.toast.success('Préstamo transferido correctamente.');
        this.load();
      },
      error: (error) => this.toast.error(
        apiErrorMessage(error, 'No pudimos transferir el préstamo.')
      )
    });
  }

  private loadRelated(loanId: string): void {
    const requests: Record<string, Observable<unknown>> = {};
    if (this.canViewContracts) {
      requests['contracts'] = this.loansApi.loanContracts(loanId);
      requests['documents'] = this.loansApi.loanDocuments(loanId);
      // Se consulta aquí para poder explicar el vacío por su causa: sin
      // plantilla publicada el backend rechaza cualquier generación, y el
      // botón fallaba una y otra vez sin decir dónde crearla.
      requests['contractTemplate'] = this.loansApi.contractTemplate();
    }
    if (this.canViewAudit) {
      requests['audit'] = this.loansApi.loanAuditLogs(loanId, { page: 1, limit: 30 });
    }
    if (!Object.keys(requests).length) return;
    forkJoin(requests).subscribe({
      next: (result) => {
        if ('contracts' in result) this.contracts = result['contracts'] as LoanContract[];
        if ('contractTemplate' in result) {
          this.hasContractTemplate = Boolean(result['contractTemplate']);
        }
        if ('documents' in result) this.documents = result['documents'] as LoanDocument[];
        if ('audit' in result) {
          const audit = result['audit'] as {
            items: AuditLog[];
            pagination: { page: number; total: number; totalPages: number };
          };
          this.auditEvents = audit.items;
          this.auditTotal = audit.pagination.total;
          this.auditPage = audit.pagination.page;
          this.auditTotalPages = audit.pagination.totalPages;
        }
        this.cdr.detectChanges();
      },
      error: () => this.toast.error('Parte del expediente no pudo cargarse.')
    });
  }

  loadAuditPage(page: number): void {
    if (!this.loan || !this.canViewAudit) return;
    this.loansApi.loanAuditLogs(this.loan.id, { page, limit: 30 }).subscribe({
      next: (audit) => {
        this.auditEvents = audit.items;
        this.auditTotal = audit.pagination.total;
        this.auditPage = audit.pagination.page;
        this.auditTotalPages = audit.pagination.totalPages;
        this.cdr.detectChanges();
      },
      error: () => this.toast.error('No pudimos cargar la auditoría del préstamo.')
    });
  }

  openAction(mode: 'APPROVE' | 'REJECT' | 'DISBURSE'): void {
    this.actionMode = mode;
    this.actionError = '';
  }

  handleHeaderAction(action: LoanHeaderAction): void {
    if (action === 'EDIT') {
      this.openEdit();
      return;
    }
    this.openAction(action);
  }

  openSign(contract: LoanContract): void {
    this.selectedContract = contract;
    this.actionMode = 'SIGN';
    this.actionError = '';
  }

  openEdit(): void {
    if (!this.loan) return;
    this.actionMode = 'EDIT';
    this.actionError = '';
  }

  closeAction(): void {
    if (this.acting) return;
    this.actionMode = null;
    this.selectedContract = null;
  }

  /*
   * Un solo punto de entrada para aprobar, rechazar, desembolsar, firmar y
   * editar. Cada uno tiene su propio aviso porque no pesan lo mismo:
   * desembolsar entrega dinero, editar rehace el cuadro y anula la
   * aprobación, firmar cierra el contrato.
   */
  private readonly keys = inject(IdempotencyKeysService);

  /** Lo que se entrega y lo que arranca, con cifras: cliente, monto, método, cuotas. */
  private disbursementSummary(submission: { disbursementMethod?: string }): ConfirmationSummaryRow[] {
    const loan = this.loan;
    if (!loan) return [];
    const method = ({ CASH: 'Efectivo', TRANSFER: 'Transferencia', CHECK: 'Cheque' } as Record<string, string>)[submission.disbursementMethod ?? 'TRANSFER'] ?? 'Transferencia';
    return [
      { label: 'Cliente', value: loan.clientName },
      { label: 'Préstamo', value: loan.loanNumber },
      { label: 'Monto a entregar', value: formatMoney(loan.principal, loan.currency), emphasis: true },
      { label: 'Método', value: method },
      { label: 'Cuotas', value: `${loan.installmentCount} · ${formatMoney(loan.totalPayable, loan.currency)} en total` },
      ...(loan.plannedFirstPaymentDate ? [{ label: 'Primera cuota', value: loan.plannedFirstPaymentDate }] : [])
    ];
  }

  private readonly avisoAccion: Record<string, {
    title: string; message: string; detail: string; confirmLabel: string;
    tone: 'primary' | 'danger';
  }> = {
    APPROVE: {
      title: 'Confirmar aprobación',
      message: 'El préstamo quedará aprobado y listo para desembolsar.',
      detail: 'Cualquier cambio posterior en el monto o las condiciones anula '
        + 'esta aprobación.',
      confirmLabel: 'Aprobar', tone: 'primary'
    },
    REJECT: {
      title: 'Confirmar rechazo',
      message: 'El préstamo quedará rechazado.',
      detail: 'El motivo queda en el expediente y en la auditoría.',
      confirmLabel: 'Rechazar', tone: 'danger'
    },
    DISBURSE: {
      title: 'Confirmar desembolso',
      message: 'Se entregará el dinero y arrancará el calendario de cuotas.',
      detail: 'Revertirlo exige un asiento compensatorio: no se borra.',
      confirmLabel: 'Desembolsar', tone: 'danger'
    },
    SIGN: {
      title: 'Confirmar firma del contrato',
      message: 'El contrato quedará firmado con los datos indicados.',
      detail: 'La firma se registra con autor, método y fecha, y no se edita.',
      confirmLabel: 'Firmar contrato', tone: 'primary'
    },
    EDIT: {
      title: 'Confirmar cambio de condiciones',
      message: 'Se recalcularán el cuadro de cuotas y los intereses.',
      detail: 'El cambio invalida la aprobación vigente y sustituye el '
        + 'contrato actual.',
      confirmLabel: 'Guardar condiciones', tone: 'danger'
    }
  };

  async submitAction(submission: LoanActionSubmission): Promise<void> {
    if (!this.loan || !this.actionMode || submission.mode !== this.actionMode) return;
    const mode = submission.mode;
    const aviso = this.avisoAccion[mode];
    if (aviso && !(await this.confirmation.ask({
      ...aviso,
      // Resumen preciso de lo que va a pasar; el «¿estás seguro?» sin datos no sirve.
      summary: mode === 'DISBURSE' ? this.disbursementSummary(submission) : undefined
    }))) return;
    let request: Observable<unknown>;
    if (mode === 'APPROVE' || mode === 'REJECT') {
      request = this.loansApi.reviewLoan(this.loan.id, mode, submission.reason);
    } else if (mode === 'DISBURSE') {
      request = this.loansApi.disburseLoan(this.loan.id, submission.reason, {
        method: submission.disbursementMethod,
        denominationLines: submission.denominationLines,
        // Misma clave si se reintenta tras perder la respuesta: un solo desembolso.
        idempotencyKey: this.keys.keyFor(`disburse:${this.loan.id}`)
      });
    } else if (mode === 'SIGN' && this.selectedContract) {
      request = this.loansApi.signLoanContract(this.selectedContract.id, {
        signedByName: submission.signedByName ?? '',
        method: submission.signatureMethod ?? '',
        reason: submission.reason
      });
    } else if (mode === 'EDIT' && submission.edit) {
      request = this.loansApi.updateLoan(this.loan.id, {
        principal: submission.edit.principal,
        annualInterestRate: submission.edit.annualInterestRate,
        installmentCount: submission.edit.installmentCount,
        frequency: submission.edit.frequency,
        firstPaymentDate: submission.edit.firstPaymentDate,
        purpose: submission.edit.purpose || null,
        guarantees: submission.edit.guarantees,
        reason: submission.reason
      });
    } else {
      this.actionError = 'No pudimos validar los datos de la operación.';
      return;
    }
    this.acting = true;
    this.actionError = '';
    request.pipe(finalize(() => {
      this.acting = false;
      this.cdr.detectChanges();
    })).subscribe({
      next: (result: unknown) => {
        if (mode === 'DISBURSE' && this.loan) this.keys.release(`disburse:${this.loan.id}`);
        const progress = approvalProgress(result);
        this.toast.success(mode === 'DISBURSE'
          ? 'Desembolso confirmado.'
          : progress
            ? `Aprobación registrada: ${progress.approvals} de ${progress.required}.`
            : 'Operación guardada y auditada.');
        this.actionMode = null;
        this.selectedContract = null;
        this.load();
      },
      error: (error: HttpErrorResponse) => {
        const missing = error.error?.missingRequirements as string[] | undefined;
        const message = apiErrorMessage(error, 'No pudimos completar la operación.');
        this.actionError = missing?.length
          ? `${message} Faltan: ${missing.map((item) => this.requirementLabel(item)).join(', ')}.`
          : message;
        // Otra persona pudo cambiar las condiciones: se vuelve a leer el
        // préstamo para que la ficha muestre lo que el backend decidió.
        if ((mode === 'APPROVE' || mode === 'REJECT') && (error.status === 403 || error.status === 409)) {
          this.load();
        }
      }
    });
  }

  async generateContract(): Promise<void> {
    if (!this.loan) return;
    const confirmed = await this.confirmation.ask({
      title: 'Generar contrato',
      message: 'Se guardará una nueva versión inmutable con los términos actuales.',
      detail: 'Las versiones anteriores permanecerán disponibles.',
      confirmLabel: 'Generar contrato'
    });
    if (!confirmed) return;
    this.loansApi.generateLoanContract(this.loan.id).subscribe({
      next: () => {
        this.toast.success('Contrato generado.');
        this.load();
      },
      error: (error) => this.toast.error(apiErrorMessage(error, 'No pudimos generar el contrato.'))
    });
  }

  contractPdf(contract: LoanContract, download: boolean): void {
    this.loansApi.loanContractPdf(contract.id, download).subscribe({
      next: (blob) => download
        ? this.browserFiles.download(
          blob,
          `${contract.contractNumber}-v${contract.contractVersion}.pdf`
        )
        : this.browserFiles.open(blob),
      error: (error) => this.toast.error(apiErrorMessage(error, 'No pudimos abrir el contrato.'))
    });
  }

  printContract(contract: LoanContract): void {
    this.loansApi.loanContractPdf(contract.id).subscribe({
      next: (blob) => this.browserFiles.print(blob),
      error: (error) => this.toast.error(
        apiErrorMessage(error, 'No pudimos preparar la impresión.')
      )
    });
  }

  signedContractCopy(contract: LoanContract, download: boolean): void {
    this.loansApi.signedContractCopy(contract.id).subscribe({
      next: (blob) => {
        if (download) {
          this.browserFiles.download(
            blob,
            contract.signedCopy?.originalName
              ?? `${contract.contractNumber}-firmado`
          );
        } else {
          this.browserFiles.open(blob);
        }
      },
      error: (error) => this.toast.error(
        apiErrorMessage(error, 'No pudimos abrir la copia firmada.')
      )
    });
  }

  async uploadSignedCopy(contract: LoanContract, event: Event): Promise<void> {
    const file = (event.target as HTMLInputElement).files?.[0];
    if (!file) return;
    const confirmed = await this.confirmation.ask({
      title: 'Adjuntar copia firmada',
      message: `Se vinculará ${file.name} al contrato ${contract.contractNumber}.`,
      detail: 'La copia quedará protegida, versionada con el contrato y auditada.',
      confirmLabel: 'Adjuntar copia'
    });
    if (!confirmed) {
      (event.target as HTMLInputElement).value = '';
      return;
    }
    this.loansApi.uploadSignedContractCopy(contract.id, file).subscribe({
      next: () => {
        this.toast.success('Copia firmada guardada.');
        this.load();
      },
      error: (error) => this.toast.error(apiErrorMessage(error, 'No pudimos guardar la copia.'))
    });
  }

  /** Hay un anexo elegido que todavía no se ha enviado. */
  get hasPendingAttachment(): boolean { return this.documentFile !== null; }

  selectSupportingDocument(event: Event): void {
    // Cancelar el selector del sistema no descarta lo ya elegido: para eso está «Quitar».
    const file = (event.target as HTMLInputElement).files?.[0];
    if (file) this.documentFile = file;
    this.unsaved.refresh();
  }

  discardAttachment(): void {
    this.documentFile = null;
    this.unsaved.refresh();
  }

  uploadSupportingDocument(): void {
    if (
      !this.loan
      || !this.documentFile
      || this.documentTitle.trim().length < 3
      || this.uploadingDocument
    ) return;
    this.uploadingDocument = true;
    this.loansApi.uploadLoanDocument(this.loan.id, this.documentFile, {
      documentType: this.documentType,
      title: this.documentTitle.trim(),
      signatureStatus: this.documentType === 'ADDENDUM'
        ? 'PENDING'
        : 'NOT_APPLICABLE'
    }).pipe(finalize(() => {
      this.uploadingDocument = false;
      this.cdr.detectChanges();
    })).subscribe({
      next: () => {
        this.documentFile = null;
        this.documentTitle = '';
        this.unsaved.refresh();
        this.toast.success('Documento adjuntado y auditado.');
        this.load();
      },
      error: (error) => this.toast.error(
        apiErrorMessage(error, 'No pudimos adjuntar el documento.')
      )
    });
  }

  openLoanDocument(document: LoanDocument, download: boolean): void {
    if (document.source === 'GENERATED_CONTRACT' && document.contractId) {
      const contract = this.contracts.find(
        (item) => item.id === document.contractId
      );
      if (contract) this.contractPdf(contract, download);
      return;
    }
    if (document.source === 'SIGNED_CONTRACT' && document.contractId) {
      const contract = this.contracts.find(
        (item) => item.id === document.contractId
      );
      if (contract) this.signedContractCopy(contract, download);
      return;
    }
    this.loansApi.loanDocumentContent(document.id, download).subscribe({
      next: (blob) => download
        ? this.browserFiles.download(blob, document.originalName)
        : this.browserFiles.open(blob),
      error: (error) => this.toast.error(
        apiErrorMessage(error, 'No pudimos abrir el documento.')
      )
    });
  }

  printLoanDocument(document: LoanDocument): void {
    if (document.source === 'GENERATED_CONTRACT' && document.contractId) {
      const contract = this.contracts.find(
        (item) => item.id === document.contractId
      );
      if (contract) this.printContract(contract);
      return;
    }
    const request = document.source === 'SIGNED_CONTRACT' && document.contractId
      ? this.loansApi.signedContractCopy(document.contractId)
      : this.loansApi.loanDocumentContent(document.id);
    request.subscribe({
      next: (blob) => this.browserFiles.print(blob),
      error: (error) => this.toast.error(
        apiErrorMessage(error, 'No pudimos preparar la impresión.')
      )
    });
  }

  openArchive(
    kind: 'CONTRACT' | 'DOCUMENT',
    id: string,
    label: string
  ): void {
    this.archiveTarget = { kind, id, label };
    this.archiveError = '';
  }

  closeArchive(): void {
    if (this.archiving) return;
    this.archiveTarget = null;
    this.archiveError = '';
  }

  async archiveDocument(reason: string): Promise<void> {
    const confirmado = await this.confirmation.ask({
      title: 'Confirmar archivado',
      message: 'Se archivará el documento.',
      detail: 'No se elimina: deja de contar para el expediente y para los '
        + 'requisitos de desembolso, y sigue en el historial.',
      confirmLabel: 'Archivar',
      tone: 'danger'
    });
    if (!confirmado) return;
    if (!this.archiveTarget || this.archiving) return;
    const target = this.archiveTarget;
    const request = target.kind === 'CONTRACT'
      ? this.loansApi.archiveLoanContract(target.id, reason)
      : this.loansApi.archiveLoanDocument(target.id, reason);
    this.archiving = true;
    request.pipe(finalize(() => {
      this.archiving = false;
      this.cdr.detectChanges();
    })).subscribe({
      next: () => {
        this.toast.success('Documento archivado sin eliminar su historial.');
        this.archiveTarget = null;
        this.load();
      },
      error: (error) => {
        this.archiveError = apiErrorMessage(error, 'No pudimos archivar el documento.');
      }
    });
  }

  private requirementLabel(value: string): string {
    return localizedRequirementLabel(value).toLowerCase();
  }
}
