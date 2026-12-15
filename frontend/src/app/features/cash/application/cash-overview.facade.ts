import { inject, Injectable, Injector } from '@angular/core';
import { IdempotencyKeysService } from '../../../shared/services/idempotency-keys.service';
import { NOTES_MIN_LENGTH, REASON_MIN_LENGTH } from '../../../shared/utils/reason';
import { finalize, forkJoin, Subject } from 'rxjs';
import type { Observable, Subscription } from 'rxjs';
import { SessionService } from '../../../core/session.service';
import { ToastService } from '../../../core/toast.service';
import { ConfirmationService } from '../../../core/confirmation.service';
import { BrowserFileService } from '../../../shared/services/browser-file.service';
import { apiErrorMessage } from '../../../shared/utils/ui-error';
import { AuthApiService } from '../../auth/data-access/auth-api.service';
import { OrganizationApiService } from '../../organization/data-access/organization-api.service';
import type { BranchContextResponse } from '../../organization/models/organization.models';
import { CashViewReads } from './cash-view-reads';
import { CashApiService } from '../data-access/cash-api.service';
import {
  activeCashRegisters,
  cashLimitPolicyFormError,
  cashLimitPolicyPayload,
  createCashCashierAssignForm,
  createCashCashierCodeForm,
  createCashLimitExceptionDecisionForm,
  createCashLimitExceptionRequestForm,
  createCashLimitPolicyForm,
  createCashOfficerAssignForm,
  createCashOpeningForm,
  cashRegisterFormReady,
  createCashRegisterForm,
  normalizeRegisterReason,
  editCashRegisterForm,
  createCashSettingsForm,
  createCashTransferRequestForm,
  createCashAuditRequestForm,
  createCashAuditResolutionForm,
  isCashLimitSelfApprovalError,
  isCashOwner
} from '../domain/cash-page.logic';
import { denominationEntries } from '../domain/cash-page.types';
import type {
  CashCashierAssignForm,
  CashCashierCodeForm,
  CashLimitExceptionDecisionForm,
  CashLimitExceptionRequestForm,
  CashLimitPolicyForm,
  CashOfficerAssignForm,
  CashOpeningForm,
  CashPaymentMethodForm,
  CashDenominationEntry,
  CashCashierTransferForm,
  CashRegisterForm,
  CashSettingsForm,
  CashTransferRequestForm,
  CashAuditRequestForm,
  CashAuditResolutionForm
} from '../domain/cash-page.types';
import type {
  CashCashierAssignment,
  CashDailySummary,
  CashEffectiveLimits,
  CashLimitExceededDetails,
  CashLimitExceptionRequest,
  CashLimitPolicy,
  CashOfficerAssignment,
  CashDenomination,
  CashRegister,
  CashSession,
  CashTransfer,
  CashTransferReceipt,
  CashAudit,
  CashAuditView,
  CashHistoryFilters,
  CashDifference,
  CashDifferenceClassification,
  CashDifferenceDetail,
  CashDifferenceReport,
  CashDifferenceTolerancePolicy
} from '../models/cash.models';

/** Origen de una operación bloqueada por un tope configurado. */
export interface CashLimitBlockedOperation {
  branchId: string;
  vaultId?: string | null;
  details: CashLimitExceededDetails;
  /**
   * Recibe el identificador de la solicitud creada para que la operación que
   * quedó bloqueada la reenvíe como `limitExceptionId` una vez aprobada.
   */
  onRequested?: (exceptionId: string) => void;
}

@Injectable()
export class CashOverviewFacade {
  private readonly cashApi = inject(CashApiService);
  private readonly keys = inject(IdempotencyKeysService);
  private readonly organizationApi = inject(OrganizationApiService);
  private readonly session = inject(SessionService);
  private readonly toast = inject(ToastService);
  private readonly confirmation = inject(ConfirmationService);
  private readonly browserFiles = inject(BrowserFileService);
  // El estado de MFA solo se consulta cuando alguien va a decidir una
  // excepción, así que el servicio se resuelve en ese momento.
  private readonly injector = inject(Injector);

  readonly viewChanges = new Subject<void>();
  readonly sessionsLoaded = new Subject<void>();
  private readonly reads = new CashViewReads();
  private summaryRequest?: Subscription;
  private exportingDailyReport = false;
  private summaryRequestDate = '';
  private transfersRequest?: Subscription;
  private differenceDetailRequest?: Subscription;
  private differenceReportRequest?: Subscription;
  private cashierProfileRequest?: Subscription;

  summary: CashDailySummary | null = null;
  registers: CashRegister[] = [];
  paymentMethods: CashPaymentMethodForm[] = [];
  sessions: CashSession[] = [];
  cashiers: CashCashierAssignment[] = [];
  cashierHistory: CashCashierAssignment[] = [];
  officers: CashOfficerAssignment[] = [];
  denominations: CashDenomination[] = [];
  branchContext: BranchContextResponse | null = null;
  private loadingSummary = false;
  get loading(): boolean { return this.loadingSummary || this.exportingDailyReport; }
  loadingReferenceData = false;
  loadingSessions = false;
  private loadingCurrentCashiers = false;
  private loadingCashierHistory = false;
  get loadingCashiers(): boolean { return this.loadingCurrentCashiers || this.loadingCashierHistory; }
  loadingOfficers = false;
  saving = false;
  error = '';
  modalError = '';
  statusFilter = '';
  private sessionsRequest?: Subscription;
  sessionHistory: CashSession[] = [];
  sessionHistoryTotal = 0;
  sessionHistoryPage = 1;
  readonly sessionHistoryPageSize = 25;
  sessionHistoryFilters: CashHistoryFilters = {};
  loadingSessionHistory = false;
  sessionHistoryError = '';
  private sessionHistoryLoaded = false;
  private sessionHistoryRequest?: Subscription;
  administrationBranchId = '';
  summaryDate = '';
  showOpening = false;
  showRegisterForm = false;
  showSettings = false;
  showCashierAssign = false;
  showCashierCode = false;
  showOfficerAssign = false;
  opening: CashOpeningForm = createCashOpeningForm();
  fundingForCashierName = '';
  registerDraft: CashRegisterForm = createCashRegisterForm();
  settingsDraft: CashSettingsForm = createCashSettingsForm();
  settingsReason = '';
  cashierAssignDraft: CashCashierAssignForm = createCashCashierAssignForm();
  cashierCodeDraft: CashCashierCodeForm = createCashCashierCodeForm();
  cashierCodeName = '';
  /** Código vigente según el backend; null mientras se consulta. */
  cashierCodeCurrent: string | null = null;
  officerAssignDraft: CashOfficerAssignForm = createCashOfficerAssignForm();

  // --- Límites operativos y excepciones autorizadas ---------------------

  limitPolicies: CashLimitPolicy[] = [];
  limitExceptions: CashLimitExceptionRequest[] = [];
  effectiveLimits: CashEffectiveLimits | null = null;
  loadingLimitPolicies = false;
  private limitPoliciesRequest?: Subscription;
  loadingLimitExceptions = false;
  private limitExceptionsRequest?: Subscription;
  loadingEffectiveLimits = false;
  private effectiveLimitsRequest?: Subscription;
  limitScopeFilter = '';
  limitStatusFilter = 'ACTIVE';
  limitExceptionStatusFilter = '';
  limitsError = '';

  showLimitPolicy = false;
  limitPolicyDraft: CashLimitPolicyForm = createCashLimitPolicyForm();

  showLimitExceptionRequest = false;
  limitExceptionDraft: CashLimitExceptionRequestForm | null = null;

  decidingLimitException: CashLimitExceptionRequest | null = null;
  limitDecisionDraft: CashLimitExceptionDecisionForm =
    createCashLimitExceptionDecisionForm();
  /** Solo informativo: marca el código TOTP como obligatorio en el diálogo. */
  mfaEnabled = false;

  private limitExceptionRequested: ((exceptionId: string) => void) | null = null;

  get isOwner(): boolean {
    return isCashOwner(this.session.session()?.isTenantOwner);
  }

  get canWriteCash(): boolean {
    return this.session.canWriteModule('cash');
  }

  /**
   * Identifica al usuario en sesión para ocultar acciones imposibles, como
   * autorizar una excepción propia. La prohibición real vive en el backend y
   * en un CHECK de PostgreSQL.
   */
  get currentUserId(): string {
    return this.session.session()?.user.id ?? '';
  }

  get canOpen(): boolean {
    return this.session.hasPermission('cash.sessions.open');
  }

  get canCreatePayments(): boolean {
    return this.canWriteCash && this.session.hasPermission('payments.create');
  }

  get canCreateMovements(): boolean {
    return this.session.hasPermission('cash.movements.create');
  }

  get canOperateSessions(): boolean {
    return this.canWriteCash
      && (this.isOwner || this.session.hasPermission('cash.sessions.operate'));
  }

  get canManage(): boolean {
    return this.session.hasPermission('cash.registers.manage');
  }

  get canManageCashiers(): boolean {
    return this.canWriteCash
      && (this.isOwner || this.session.hasPermission('cash.cashiers.manage'));
  }

  get canManageOfficers(): boolean {
    return this.canWriteCash
      && (this.isOwner || this.session.hasPermission('cash.officers.manage'));
  }

  get canFund(): boolean {
    return this.canWriteCash
      && (this.isOwner || this.session.hasPermission('cash.sessions.fund'));
  }

  get canManageLimits(): boolean {
    return this.canWriteCash
      && (this.isOwner || this.session.hasPermission('cash.limits.manage'));
  }

  get canApproveLimitExceptions(): boolean {
    return this.canWriteCash && (this.isOwner
      || this.session.hasPermission('cash.limits.approve-exception'));
  }

  // --- Transferencias formales de efectivo -----------------------------

  transfers: CashTransfer[] = [];
  loadingTransfers = false;
  transfersError = '';
  transferStatusFilter = '';
  showTransferRequest = false;
  transferRequestDraft: CashTransferRequestForm = createCashTransferRequestForm();
  countingTransfer: CashTransfer | null = null;
  countingMode: 'DISPATCH' | 'RECEIVE' = 'DISPATCH';
  transferCountLines: CashDenominationEntry[] = [];

  get canRequestTransfers(): boolean {
    return this.canWriteCash
      && (this.isOwner || this.session.hasPermission('cash.transfers.request'));
  }

  get canApproveTransfers(): boolean {
    return this.canWriteCash
      && (this.isOwner || this.session.hasPermission('cash.transfers.approve'));
  }

  get canAuthorizeExtraordinaryTransfers(): boolean {
    return this.canWriteCash
      && (this.isOwner || this.session.hasPermission('cash.transfers.extraordinary'));
  }

  loadTransfers(): void {
    this.transfersRequest?.unsubscribe();
    this.loadingTransfers = true;
    this.transfersError = '';
    this.transfersRequest = this.cashApi.cashTransfers({
      status: this.transferStatusFilter || undefined
    }).pipe(this.reads.untilExit(), finalize(() => {
      this.loadingTransfers = false;
      this.notifyViewChange();
    })).subscribe({
      next: (rows) => { this.transfers = rows; },
      error: (error) => {
        this.transfersError = apiErrorMessage(
          error, 'No fue posible cargar las transferencias.'
        );
      }
    });
  }

  openTransferRequest(): void {
    this.transferRequestDraft = createCashTransferRequestForm(
      this.branchContext?.branchId ?? this.branchContext?.branches[0]?.id ?? ''
    );
    this.modalError = '';
    this.showTransferRequest = true;
  }

  saveTransferRequest(): void {
    if (this.saving) return;
    const draft = this.transferRequestDraft;
    this.saving = true;
    this.modalError = '';
    const transferScope = `transfer-request:${draft.transferType}:${draft.sourceBranchId}:${draft.destinationBranchId}:${draft.recoverySessionId ?? ''}`;
    this.cashApi.requestCashTransfer({
      recoverySessionId: draft.recoverySessionId,
      transferType: draft.transferType,
      sourceBranchId: draft.sourceBranchId,
      destinationBranchId: draft.destinationBranchId,
      senderUserId: draft.senderUserId || undefined,
      receiverUserId: draft.receiverUserId || undefined,
      cashRegisterId: draft.cashRegisterId || undefined,
      amount: draft.amount,
      reason: draft.reason.trim(),
      evidenceUrls: [],
      isExtraordinary: draft.isExtraordinary,
      extraordinaryReason: draft.isExtraordinary
        ? draft.extraordinaryReason.trim()
        : undefined,
      idempotencyKey: this.keys.keyFor(transferScope)
    }).pipe(finalize(() => {
      this.saving = false;
      this.notifyViewChange();
    })).subscribe({
      next: () => {
        this.keys.release(transferScope);
        this.showTransferRequest = false;
        this.toast.success('Transferencia solicitada. Queda pendiente del circuito de control.');
        this.loadTransfers();
      },
      error: (error) => {
        this.modalError = apiErrorMessage(
          error, 'No fue posible solicitar la transferencia.'
        );
      }
    });
  }

  decideTransfer(transfer: CashTransfer, decision: 'APPROVE' | 'REJECT', reason: string): void {
    if (this.saving) return;
    this.saving = true;
    this.cashApi.decideCashTransfer(transfer.id, decision, reason).pipe(
      finalize(() => {
        this.saving = false;
        this.notifyViewChange();
      })
    ).subscribe({
      next: () => {
        this.toast.success(
          decision === 'APPROVE' ? 'Transferencia aprobada.' : 'Transferencia rechazada.'
        );
        this.loadTransfers();
      },
      error: (error) => {
        this.transfersError = apiErrorMessage(error, 'No fue posible resolver la transferencia.');
      }
    });
  }

  /**
   * Abre el conteo físico. Despachar declara lo que sale; recibir declara lo
   * que se contó. El backend compara ambas listas.
   */
  openTransferCount(transfer: CashTransfer, mode: 'DISPATCH' | 'RECEIVE'): void {
    this.countingTransfer = transfer;
    this.countingMode = mode;
    this.transferCountLines = denominationEntries(
      this.denominations.filter((item) => item.currency === transfer.currency)
    );
    this.modalError = '';
  }

  closeTransferCount(): void {
    this.countingTransfer = null;
    this.transferCountLines = [];
    this.modalError = '';
  }

  submitTransferCount(): void {
    const transfer = this.countingTransfer;
    if (!transfer || this.saving) return;
    const lines = this.transferCountLines
      .filter((line) => line.quantity > 0)
      .map((line) => ({ denominationId: line.denominationId, quantity: line.quantity }));
    if (!lines.length) {
      this.modalError = 'Indica al menos una denominación.';
      this.notifyViewChange();
      return;
    }
    this.saving = true;
    this.modalError = '';
    const dispatching = this.countingMode === 'DISPATCH';
    const request: Observable<unknown> = dispatching
      ? this.cashApi.dispatchCashTransfer(transfer.id, lines)
      : this.cashApi.receiveCashTransfer(transfer.id, lines);
    request.pipe(finalize(() => {
      this.saving = false;
      this.notifyViewChange();
    })).subscribe({
      next: (result) => {
        // Una recepción que no coincide no es un error de la petición: el
        // rechazo y el expediente de la diferencia quedaron registrados.
        const receipt = result as CashTransferReceipt | null;
        if (!dispatching && receipt && receipt.accepted === false) {
          this.closeTransferCount();
          this.toast.error(
            receipt.message
              ?? 'Lo recibido no coincide con lo despachado. Se abrió el expediente de la diferencia.'
          );
          this.loadTransfers();
          this.loadDifferences();
          return;
        }
        this.closeTransferCount();
        this.toast.success(
          dispatching
            ? 'Transferencia despachada. El efectivo queda en tránsito hasta que se confirme.'
            : 'Recepción confirmada. El efectivo ya está disponible.'
        );
        this.loadTransfers();
      },
      error: (error: unknown) => {
        this.modalError = apiErrorMessage(
          error, 'No fue posible registrar el conteo.'
        );
      }
    });
  }

  reconcileTransfer(transfer: CashTransfer): void {
    if (this.saving) return;
    this.saving = true;
    this.cashApi.reconcileCashTransfer(transfer.id).pipe(finalize(() => {
      this.saving = false;
      this.notifyViewChange();
    })).subscribe({
      next: () => {
        this.toast.success('Transferencia conciliada.');
        this.loadTransfers();
      },
      error: (error) => {
        this.transfersError = apiErrorMessage(error, 'No fue posible conciliar la transferencia.');
      }
    });
  }

  reverseTransfer(transfer: CashTransfer, reason: string): void {
    if (this.saving) return;
    this.saving = true;
    const reverseScope = `transfer-reverse:${transfer.id}`;
    this.cashApi.reverseCashTransfer(transfer.id, reason, this.keys.keyFor(reverseScope)).pipe(
      finalize(() => {
        this.saving = false;
        this.notifyViewChange();
      })
    ).subscribe({
      next: () => {
        this.keys.release(reverseScope);
        this.toast.success('Reverso registrado. La transferencia original se conserva.');
        this.loadTransfers();
      },
      error: (error) => {
        this.transfersError = apiErrorMessage(error, 'No fue posible reversar la transferencia.');
      }
    });
  }

  cancelTransfer(transfer: CashTransfer): void {
    if (this.saving) return;
    this.saving = true;
    this.cashApi.cancelCashTransfer(transfer.id).pipe(finalize(() => {
      this.saving = false;
      this.notifyViewChange();
    })).subscribe({
      next: () => {
        this.toast.success('Transferencia cancelada.');
        this.loadTransfers();
      },
      error: (error) => {
        this.transfersError = apiErrorMessage(error, 'No fue posible cancelar la transferencia.');
      }
    });
  }

  // --- Arqueos sorpresa -------------------------------------------------

  audits: CashAudit[] = [];
  loadingAudits = false;
  auditsError = '';
  auditStatusFilter = '';
  auditTypeFilter = '';
  auditFrom = '';
  auditTo = '';
  auditPage = 1;
  auditPageSize = 25;
  auditTotal = 0;
  auditDetail: CashAuditView | null = null;
  loadingAuditDetail = false;
  private auditsRequest?: Subscription;
  private auditDetailRequest?: Subscription;
  showAuditRequest = false;
  auditRequestDraft: CashAuditRequestForm = createCashAuditRequestForm();
  countingAudit: CashAudit | null = null;
  auditCountLines: CashDenominationEntry[] = [];
  auditObservations = '';
  resolvingAudit: CashAudit | null = null;
  auditResolutionDraft: CashAuditResolutionForm = createCashAuditResolutionForm();

  get canRequestAudits(): boolean {
    return this.canWriteCash
      && (this.isOwner || this.session.hasPermission('cash.audits.request'));
  }

  get canResolveAudits(): boolean {
    return this.canWriteCash
      && (this.isOwner || this.session.hasPermission('cash.audits.resolve'));
  }

  /**
   * Una página del historial de arqueos. Cada consulta cancela la anterior:
   * una respuesta tardía no pinta otro filtro.
   */
  loadAudits(): void {
    this.auditsRequest?.unsubscribe();
    this.loadingAudits = true;
    this.auditsError = '';
    this.auditsRequest = this.cashApi.cashAuditsPage({
      page: this.auditPage,
      pageSize: this.auditPageSize,
      status: this.auditStatusFilter || undefined,
      auditType: this.auditTypeFilter || undefined,
      from: this.auditFrom || undefined,
      to: this.auditTo || undefined
    }).pipe(this.reads.untilExit(), finalize(() => {
      this.loadingAudits = false;
      this.notifyViewChange();
    })).subscribe({
      next: (page) => {
        this.audits = page.items;
        this.auditTotal = page.total;
        const lastPage = Math.max(1, Math.ceil(page.total / this.auditPageSize));
        if (!page.items.length && this.auditPage > lastPage) {
          this.auditPage = lastPage;
          this.loadAudits();
        }
      },
      error: (error) => {
        this.auditsError = apiErrorMessage(error, 'No fue posible cargar los arqueos.');
      }
    });
  }

  applyAuditFilters(filters: CashHistoryFilters): void {
    this.auditStatusFilter = filters.status ?? '';
    this.auditTypeFilter = filters.type ?? '';
    this.auditFrom = filters.from ?? '';
    this.auditTo = filters.to ?? '';
    this.auditPage = 1;
    this.loadAudits();
  }

  setAuditPage(page: number): void {
    this.auditPage = page;
    this.loadAudits();
  }

  /** Detalle: conteo por denominación y firmas de los participantes. */
  openAuditDetail(audit: CashAudit): void {
    this.auditDetailRequest?.unsubscribe();
    this.loadingAuditDetail = true;
    this.auditDetail = { audit, lines: [], participants: [] };
    this.auditDetailRequest = this.cashApi.cashAudit(audit.id).pipe(this.reads.untilExit(), finalize(() => {
      this.loadingAuditDetail = false;
      this.notifyViewChange();
    })).subscribe({
      next: (detail) => {
        this.auditDetail = { audit, lines: detail.lines, participants: detail.participants };
      },
      error: (error) => {
        this.auditDetail = null;
        this.auditsError = apiErrorMessage(error, 'No fue posible cargar el arqueo.');
      }
    });
  }

  closeAuditDetail(): void {
    this.auditDetailRequest?.unsubscribe();
    this.auditDetail = null;
    this.notifyViewChange();
  }

  openAuditRequest(): void {
    this.auditRequestDraft = createCashAuditRequestForm(
      this.branchContext?.branchId ?? this.branchContext?.branches[0]?.id ?? ''
    );
    this.modalError = '';
    this.showAuditRequest = true;
  }

  /**
   * El arqueo empieza en el instante en que el backend lo registra: nadie lo
   * conoce por anticipado y el bloqueo operativo entra en vigor de inmediato.
   */
  saveAuditRequest(): void {
    if (this.saving) return;
    const draft = this.auditRequestDraft;
    this.saving = true;
    this.modalError = '';
    const auditScope = `cash-audit:${draft.auditType}:${draft.branchId}:${draft.cashRegisterId || draft.custodianUserId || ''}`;
    this.cashApi.requestCashAudit({
      auditType: draft.auditType,
      branchId: draft.branchId,
      cashRegisterId: draft.cashRegisterId || undefined,
      custodianUserId: draft.custodianUserId || undefined,
      password: draft.password,
      totpCode: draft.totpCode || undefined,
      idempotencyKey: this.keys.keyFor(auditScope)
    }).pipe(finalize(() => {
      this.saving = false;
      draft.password = '';
      draft.totpCode = '';
      this.notifyViewChange();
    })).subscribe({
      next: () => {
        this.keys.release(auditScope);
        this.showAuditRequest = false;
        this.toast.success('Arqueo iniciado. La caja queda bloqueada mientras se cuenta.');
        this.loadAudits();
      },
      error: (error) => {
        this.modalError = apiErrorMessage(error, 'No fue posible iniciar el arqueo.');
      }
    });
  }

  openAuditCount(audit: CashAudit): void {
    this.countingAudit = audit;
    this.auditObservations = '';
    this.auditCountLines = denominationEntries(
      this.denominations.filter((item) => item.currency === audit.currency)
    );
    this.modalError = '';
  }

  closeAuditCount(): void {
    this.countingAudit = null;
    this.auditCountLines = [];
    this.auditObservations = '';
    this.modalError = '';
  }

  submitAuditCount(): void {
    const audit = this.countingAudit;
    if (!audit || this.saving) return;
    const lines = this.auditCountLines
      .filter((line) => line.quantity > 0)
      .map((line) => ({ denominationId: line.denominationId, quantity: line.quantity }));
    if (!lines.length) {
      this.modalError = 'Indica al menos una denominación contada.';
      this.notifyViewChange();
      return;
    }
    this.saving = true;
    this.modalError = '';
    this.cashApi.declareCashAudit(audit.id, {
      lines,
      observations: this.auditObservations.trim() || undefined,
      evidenceUrls: []
    }).pipe(finalize(() => {
      this.saving = false;
      this.notifyViewChange();
    })).subscribe({
      next: () => {
        this.closeAuditCount();
        this.toast.success('Conteo declarado. El resultado ya no puede editarse.');
        this.loadAudits();
      },
      error: (error) => {
        this.modalError = apiErrorMessage(error, 'No fue posible declarar el conteo.');
      }
    });
  }

  signAudit(audit: CashAudit, note: string): void {
    if (this.saving) return;
    this.saving = true;
    this.cashApi.signCashAudit(audit.id, note || undefined).pipe(
      finalize(() => {
        this.saving = false;
        this.notifyViewChange();
      })
    ).subscribe({
      next: () => {
        this.toast.success('Aceptación registrada.');
        this.loadAudits();
      },
      error: (error) => {
        this.auditsError = apiErrorMessage(error, 'No fue posible registrar tu aceptación.');
      }
    });
  }

  openAuditResolution(audit: CashAudit): void {
    this.resolvingAudit = audit;
    this.auditResolutionDraft = createCashAuditResolutionForm();
    this.modalError = '';
  }

  closeAuditResolution(): void {
    this.resolvingAudit = null;
    this.modalError = '';
  }

  /**
   * Resolver libera el bloqueo. Cualquier diferencia viaja al flujo de
   * sobrantes y faltantes: nunca se corrige un movimiento confirmado.
   */
  submitAuditResolution(): void {
    const audit = this.resolvingAudit;
    if (!audit || this.saving) return;
    const draft = this.auditResolutionDraft;
    this.saving = true;
    this.modalError = '';
    this.cashApi.resolveCashAudit(audit.id, {
      result: draft.result,
      resolutionNotes: draft.resolutionNotes.trim(),
      password: draft.password,
      totpCode: draft.totpCode || undefined
    }).pipe(finalize(() => {
      this.saving = false;
      draft.password = '';
      draft.totpCode = '';
      this.notifyViewChange();
    })).subscribe({
      next: () => {
        this.closeAuditResolution();
        this.toast.success('Arqueo resuelto. El bloqueo operativo quedó liberado.');
        this.loadAudits();
      },
      error: (error) => {
        this.modalError = apiErrorMessage(error, 'No fue posible resolver el arqueo.');
      }
    });
  }

  cancelAudit(audit: CashAudit): void {
    if (this.saving) return;
    this.saving = true;
    this.cashApi.cancelCashAudit(audit.id).pipe(finalize(() => {
      this.saving = false;
      this.notifyViewChange();
    })).subscribe({
      next: () => {
        this.toast.success('Arqueo cancelado. La caja vuelve a operar.');
        this.loadAudits();
      },
      error: (error) => {
        this.auditsError = apiErrorMessage(error, 'No fue posible cancelar el arqueo.');
      }
    });
  }

  // --- Sobrantes y faltantes --------------------------------------------

  differences: CashDifference[] = [];
  loadingDifferences = false;
  differencesError = '';
  differenceStatusFilter = '';
  differenceOriginFilter = '';
  differenceTypeFilter = '';
  differenceFrom = '';
  differenceTo = '';
  differencePage = 1;
  differencePageSize = 25;
  differenceTotal = 0;
  private differencesRequest?: Subscription;
  differenceDetail: CashDifferenceDetail | null = null;
  loadingDifferenceDetail = false;

  explainingDifference: CashDifference | null = null;
  explanationClassification: CashDifferenceClassification = 'COUNTING_ERROR';
  explanationText = '';

  decidingDifference: CashDifference | null = null;
  decisionKind: 'JUSTIFY' | 'APPROVED' | 'REJECTED' | 'ESCALATED' = 'JUSTIFY';
  decisionNotes = '';

  closingDifference: CashDifference | null = null;
  closureResolution = '';
  closureRegisterCompensation = true;

  tolerancePolicies: CashDifferenceTolerancePolicy[] = [];
  differenceReport: CashDifferenceReport | null = null;

  get canReviewDifferences(): boolean {
    return this.canWriteCash
      && (this.isOwner || this.session.hasPermission('cash.differences.review'));
  }

  get canApproveDifferences(): boolean {
    return this.canWriteCash
      && (this.isOwner || this.session.hasPermission('cash.differences.approve'));
  }

  get canCloseDifferences(): boolean {
    return this.canWriteCash
      && (this.isOwner || this.session.hasPermission('cash.differences.close'));
  }

  get canManageTolerance(): boolean {
    return this.canWriteCash && (this.isOwner
      || this.session.hasPermission('cash.differences.tolerance.manage'));
  }

  /** Expedientes que todavía no llegaron a cerrarse. */
  get openDifferences(): CashDifference[] {
    return this.differences.filter(
      (item) => !['CLOSED', 'RESOLVED', 'APPROVED_EXCEPTION'].includes(item.status)
    );
  }

  loadDifferences(): void {
    this.differencesRequest?.unsubscribe();
    this.loadingDifferences = true;
    this.differencesError = '';
    this.differencesRequest = this.cashApi.cashDifferencesPage({
      page: this.differencePage,
      pageSize: this.differencePageSize,
      status: this.differenceStatusFilter || undefined,
      origin: this.differenceOriginFilter || undefined,
      differenceType: this.differenceTypeFilter || undefined,
      from: this.differenceFrom || undefined,
      to: this.differenceTo || undefined
    }).pipe(this.reads.untilExit(), finalize(() => {
      this.loadingDifferences = false;
      this.notifyViewChange();
    })).subscribe({
      next: (page) => {
        this.differences = page.items;
        this.differenceTotal = page.total;
        const lastPage = Math.max(1, Math.ceil(page.total / this.differencePageSize));
        if (!page.items.length && this.differencePage > lastPage) {
          this.differencePage = lastPage;
          this.loadDifferences();
        }
      },
      error: (error) => {
        this.differencesError = apiErrorMessage(
          error, 'No fue posible cargar los sobrantes y faltantes.'
        );
      }
    });
  }

  applyDifferenceFilters(filters: CashHistoryFilters): void {
    this.differenceStatusFilter = filters.status ?? '';
    this.differenceOriginFilter = filters.origin ?? '';
    this.differenceTypeFilter = filters.type ?? '';
    this.differenceFrom = filters.from ?? '';
    this.differenceTo = filters.to ?? '';
    this.differencePage = 1;
    this.loadDifferences();
  }

  setDifferencePage(page: number): void {
    this.differencePage = page;
    this.loadDifferences();
  }

  openDifferenceDetail(difference: CashDifference): void {
    this.differenceDetailRequest?.unsubscribe();
    this.loadingDifferenceDetail = true;
    this.differenceDetail = null;
    this.differenceDetailRequest = this.cashApi.cashDifference(difference.id).pipe(this.reads.untilExit(), finalize(() => {
      this.loadingDifferenceDetail = false;
      this.notifyViewChange();
    })).subscribe({
      next: (detail) => { this.differenceDetail = detail; },
      error: (error) => {
        this.differencesError = apiErrorMessage(
          error, 'No fue posible cargar el expediente.'
        );
      }
    });
  }

  closeDifferenceDetail(): void {
    this.differenceDetailRequest?.unsubscribe();
    this.differenceDetail = null;
    this.notifyViewChange();
  }

  startExplanation(difference: CashDifference): void {
    this.explainingDifference = difference;
    this.explanationClassification = 'COUNTING_ERROR';
    this.explanationText = '';
    this.modalError = '';
    this.notifyViewChange();
  }

  cancelExplanation(): void {
    this.explainingDifference = null;
    this.modalError = '';
    this.notifyViewChange();
  }

  submitExplanation(): void {
    const difference = this.explainingDifference;
    if (!difference || this.saving) return;
    if (this.explanationText.trim().length < NOTES_MIN_LENGTH) {
      this.modalError = `Explica la diferencia con al menos ${REASON_MIN_LENGTH} caracteres.`;
      this.notifyViewChange();
      return;
    }
    this.saving = true;
    this.modalError = '';
    this.cashApi.explainCashDifference(difference.id, {
      classification: this.explanationClassification,
      explanation: this.explanationText.trim()
    }).pipe(finalize(() => {
      this.saving = false;
      this.notifyViewChange();
    })).subscribe({
      next: () => {
        this.explainingDifference = null;
        this.toast.success('Explicación registrada. El expediente pasó a revisión.');
        this.loadDifferences();
      },
      error: (error: unknown) => {
        this.modalError = apiErrorMessage(
          error, 'No fue posible registrar la explicación.'
        );
      }
    });
  }

  startDecision(
    difference: CashDifference,
    decision: 'JUSTIFY' | 'APPROVED' | 'REJECTED' | 'ESCALATED'
  ): void {
    this.decidingDifference = difference;
    this.decisionKind = decision;
    this.decisionNotes = '';
    this.modalError = '';
    this.notifyViewChange();
  }

  cancelDecision(): void {
    this.decidingDifference = null;
    this.modalError = '';
    this.notifyViewChange();
  }

  submitDecision(): void {
    const difference = this.decidingDifference;
    if (!difference || this.saving) return;
    if (this.decisionNotes.trim().length < NOTES_MIN_LENGTH) {
      this.modalError = `Indica el motivo de la decisión con al menos ${REASON_MIN_LENGTH} caracteres.`;
      this.notifyViewChange();
      return;
    }
    this.saving = true;
    this.modalError = '';
    this.cashApi.decideCashDifference(difference.id, {
      decision: this.decisionKind,
      notes: this.decisionNotes.trim()
    }).pipe(finalize(() => {
      this.saving = false;
      this.notifyViewChange();
    })).subscribe({
      next: () => {
        this.decidingDifference = null;
        this.toast.success('Decisión registrada.');
        this.loadDifferences();
      },
      error: (error: unknown) => {
        this.modalError = apiErrorMessage(
          error, 'No fue posible registrar la decisión.'
        );
      }
    });
  }

  approveDifferenceAdditionally(difference: CashDifference): void {
    if (this.saving) return;
    this.saving = true;
    this.cashApi.approveCashDifferenceAdditionally(difference.id).pipe(
      finalize(() => {
        this.saving = false;
        this.notifyViewChange();
      })
    ).subscribe({
      next: () => {
        this.toast.success('Aprobación adicional registrada.');
        this.loadDifferences();
      },
      error: (error: unknown) => {
        this.differencesError = apiErrorMessage(
          error, 'No fue posible registrar la aprobación adicional.'
        );
      }
    });
  }

  startClosure(difference: CashDifference): void {
    this.closingDifference = difference;
    this.closureResolution = '';
    this.closureRegisterCompensation = true;
    this.modalError = '';
    this.notifyViewChange();
  }

  cancelClosure(): void {
    this.closingDifference = null;
    this.modalError = '';
    this.notifyViewChange();
  }

  submitClosure(): void {
    const difference = this.closingDifference;
    if (!difference || this.saving) return;
    if (this.closureResolution.trim().length < NOTES_MIN_LENGTH) {
      this.modalError = `Describe la resolución con al menos ${REASON_MIN_LENGTH} caracteres.`;
      this.notifyViewChange();
      return;
    }
    this.saving = true;
    this.modalError = '';
    this.cashApi.closeCashDifference(difference.id, {
      resolution: this.closureResolution.trim(),
      registerCompensation: this.closureRegisterCompensation
    }).pipe(finalize(() => {
      this.saving = false;
      this.notifyViewChange();
    })).subscribe({
      next: () => {
        this.closingDifference = null;
        this.toast.success(
          'Expediente cerrado con su registro compensatorio.'
        );
        this.loadDifferences();
      },
      error: (error: unknown) => {
        this.modalError = apiErrorMessage(
          error, 'No fue posible cerrar el expediente.'
        );
      }
    });
  }

  loadTolerancePolicies(): void {
    if (!this.canManageTolerance) return;
    this.cashApi.cashDifferenceTolerancePolicies().pipe(this.reads.untilExit()).subscribe({
      next: (rows) => {
        this.tolerancePolicies = rows;
        this.notifyViewChange();
      },
      error: (error: unknown) => {
        this.differencesError = apiErrorMessage(
          error, 'No fue posible cargar las tolerancias.'
        );
        this.notifyViewChange();
      }
    });
  }

  loadDifferenceReport(
    from: string,
    to: string,
    groupBy: 'BRANCH' | 'USER' | 'ORIGIN' | 'TYPE'
  ): void {
    this.differenceReportRequest?.unsubscribe();
    this.differenceReportRequest = this.cashApi.cashDifferenceReport({ from, to, groupBy }).pipe(this.reads.untilExit()).subscribe({
      next: (report) => {
        this.differenceReport = report;
        this.notifyViewChange();
      },
      error: (error: unknown) => {
        this.differencesError = apiErrorMessage(
          error, 'No fue posible generar el reporte.'
        );
        this.notifyViewChange();
      }
    });
  }

  get pendingLimitExceptions(): CashLimitExceptionRequest[] {
    return this.limitExceptions.filter((item) => item.status === 'PENDING');
  }

  get activeRegisters(): CashRegister[] {
    return activeCashRegisters(this.registers);
  }

  /**
   * Sucursales donde se puede operar hoy, deducidas de las cajas activas.
   *
   * Cada sucursal tiene su caja garantizada por la base de datos, así que
   * esta lista equivale a "las sucursales operativas" sin pedir nada más.
   */
  get activeBranches(): { id: string; name: string; currency: string }[] {
    const seen = new Map<string, { id: string; name: string; currency: string }>();
    for (const register of this.activeRegisters) {
      if (seen.has(register.branchId)) continue;
      seen.set(register.branchId, {
        id: register.branchId,
        name: register.branchName,
        currency: register.currency
      });
    }
    return [...seen.values()];
  }

  get activeCashiers(): CashCashierAssignment[] {
    return this.cashiers.filter((cashier) => cashier.status === 'ACTIVE');
  }

  get administrationRegisters(): CashRegister[] {
    return this.administrationBranchId
      ? this.registers.filter((register) => register.branchId === this.administrationBranchId)
      : this.registers;
  }

  get administrationCashiers(): CashCashierAssignment[] {
    return this.administrationBranchId
      ? this.cashiers.filter((assignment) => assignment.branchId === this.administrationBranchId)
      : this.cashiers;
  }

  get administrationCashierHistory(): CashCashierAssignment[] {
    return this.administrationBranchId
      ? this.cashierHistory.filter((assignment) => assignment.branchId === this.administrationBranchId)
      : this.cashierHistory;
  }

  notifyViewChange(): void {
    this.viewChanges.next();
  }

  cancelViewReads(): void {
    this.sessionHistoryLoaded = false;
    this.reads.cancel();
    this.error = '';
    this.summary = null;
    this.sessions = [];
    this.sessionHistory = [];
    this.audits = [];
    this.differences = [];
    this.transfers = [];
    this.registers = [];
    this.branchContext = null;
    this.cashiers = [];
    this.cashierHistory = [];
    this.officers = [];
    this.limitPolicies = [];
    this.limitExceptions = [];
  }

  load(refreshHistory = true): void {
    this.loadSummary();
    this.loadReferenceData();
    this.loadSessions(refreshHistory);
    if (this.canOpen || this.canFund) this.loadCashiers();
  }

  loadReconciliation(): void {
    this.loadAudits();
    this.loadDifferences();
  }

  loadCashManagement(): void {
    this.loadTransfers();
  }

  loadAdministration(): void {
    this.loadReferenceData();
    if (this.canManageCashiers) this.loadCashiers(true);
    if (this.canManageOfficers) this.loadOfficers();
    this.loadLimits();
  }

  refresh(): void {
    this.loadSummary();
    this.loadSessions();
  }

  loadReferenceData(): void {
    if (this.loadingReferenceData) return;
    this.loadingReferenceData = true;
    forkJoin({
      registers: this.cashApi.cashRegisters(),
      context: this.organizationApi.branchContext()
    }).pipe(this.reads.untilExit(), finalize(() => {
      this.loadingReferenceData = false;
      this.notifyViewChange();
    })).subscribe({
      next: ({ registers, context }) => {
        this.registers = registers;
        this.branchContext = context;
        // Las denominaciones alimentan el conteo físico de las
        // transferencias; se piden por la moneda de la sucursal en contexto.
        const currency = registers[0]?.currency
          ?? this.session.session()?.organization.currency;
        if (currency) {
          this.cashApi.cashDenominations(currency).pipe(this.reads.untilExit()).subscribe({
            next: (denominations) => {
              this.denominations = denominations;
              this.notifyViewChange();
            },
            error: () => { this.denominations = []; this.notifyViewChange(); }
          });
        }
      },
      error: (error) => {
        this.error = apiErrorMessage(
          error,
          'No pudimos cargar las cajas y sucursales disponibles.'
        );
      }
    });
  }

  loadSummary(force = false): void {
    if (!force && this.loadingSummary && this.summaryRequestDate === this.summaryDate) return;
    this.summaryRequest?.unsubscribe();
    this.summaryRequestDate = this.summaryDate;
    this.loadingSummary = true;
    this.error = '';
    this.summaryRequest = this.cashApi.cashDailySummary(this.summaryDate || undefined).pipe(
      this.reads.untilExit(),
      finalize(() => {
        this.loadingSummary = false;
        this.notifyViewChange();
      })
    ).subscribe({
      next: (summary) => {
        this.summary = summary;
        if (summary) this.summaryDate = summary.operationalDate;
      },
      error: (error) => {
        this.error = apiErrorMessage(error, 'No pudimos cargar el resumen diario.');
      }
    });
  }

  exportDailyReport(): void {
    if (!this.summary || this.loading) return;
    this.exportingDailyReport = true;
    this.cashApi.cashDailyReportCsv(this.summaryDate || undefined).pipe(
      finalize(() => {
        this.exportingDailyReport = false;
        this.notifyViewChange();
      })
    ).subscribe({
      next: (file) => {
        this.browserFiles.download(file, `caja-${this.summaryDate}.csv`);
      },
      error: (error) => {
        this.error = apiErrorMessage(error, 'No pudimos exportar el reporte.');
      }
    });
  }

  /**
   * Jornadas recientes para la operación (la jornada activa de quien entra).
   * Una consulta nueva cancela la anterior: antes, pedir otra mientras
   * cargaba se descartaba en silencio y la pantalla quedaba desactualizada.
   */
  loadSessions(refreshHistory = true): void {
    this.sessionsRequest?.unsubscribe();
    this.loadingSessions = true;
    this.sessionsRequest = this.cashApi.cashSessions({
      page: 1,
      limit: 50,
      status: this.statusFilter || undefined
    }).pipe(this.reads.untilExit(), finalize(() => {
      this.loadingSessions = false;
      this.notifyViewChange();
    })).subscribe({
      next: (response) => {
        this.sessions = response.items;
        this.sessionsLoaded.next();
      },
      error: (error) => {
        this.error = apiErrorMessage(error, 'No pudimos cargar las jornadas.');
      }
    });
    // Tras abrir, cerrar o reabrir una jornada el historial también cambia.
    if (refreshHistory && this.sessionHistoryLoaded) this.loadSessionHistory();
  }

  /** Historial de jornadas y cierres: paginado y filtrado en el servidor. */
  loadSessionHistory(): void {
    this.sessionHistoryRequest?.unsubscribe();
    this.sessionHistoryLoaded = true;
    this.loadingSessionHistory = true;
    this.sessionHistoryError = '';
    const filters = this.sessionHistoryFilters;
    this.sessionHistoryRequest = this.cashApi.cashSessions({
      page: this.sessionHistoryPage,
      limit: this.sessionHistoryPageSize,
      status: filters.status || undefined,
      from: filters.from || undefined,
      to: filters.to || undefined
    }).pipe(this.reads.untilExit(), finalize(() => {
      this.loadingSessionHistory = false;
      this.notifyViewChange();
    })).subscribe({
      next: (response) => {
        this.sessionHistory = response.items;
        this.sessionHistoryTotal = response.pagination.total;
        const lastPage = Math.max(1, response.pagination.totalPages);
        if (!response.items.length && this.sessionHistoryPage > lastPage) {
          this.sessionHistoryPage = lastPage;
          this.loadSessionHistory();
        }
      },
      error: (error) => {
        this.sessionHistoryError = apiErrorMessage(error, 'No pudimos cargar el historial de jornadas.');
      }
    });
  }

  applySessionHistoryFilters(filters: CashHistoryFilters): void {
    this.sessionHistoryFilters = { ...filters };
    this.sessionHistoryPage = 1;
    this.loadSessionHistory();
  }

  setSessionHistoryPage(page: number): void {
    this.sessionHistoryPage = page;
    this.loadSessionHistory();
  }

  openOpening(): void {
    this.opening = createCashOpeningForm(this.activeBranches[0]?.id ?? '');
    this.fundingForCashierName = '';
    this.modalError = '';
    this.showOpening = true;
  }

  openOpeningFor(cashier: CashCashierAssignment): void {
    this.opening = createCashOpeningForm(
      cashier.branchId,
      cashier.cashierUserId
    );
    this.fundingForCashierName = cashier.cashierName;
    this.modalError = '';
    this.showOpening = true;
  }

  openRegisterForm(): void {
    this.registerDraft = createCashRegisterForm(
      this.branchContext?.branchId
        ?? this.branchContext?.branches[0]?.id
        ?? '',
      this.session.session()?.organization.currency ?? 'DOP'
    );
    this.modalError = '';
    this.showRegisterForm = true;
  }

  /**
   * Abre la edición de una caja existente.
   *
   * La sucursal no se ofrece: mover una caja dejaría sus jornadas, entregas
   * y cuadres colgando de un sitio donde nunca ocurrieron.
   */
  // ---------------------------------------------------------------------
  // Traslado de cajeros
  // ---------------------------------------------------------------------

  showCashierTransfer = false;
  cashierTransferTarget: CashCashierAssignment | null = null;
  cashierTransferDraft: CashCashierTransferForm = {
    assignmentId: '', cashRegisterId: '', reason: ''
  };

  openCashierTransfer(assignment: CashCashierAssignment): void {
    this.cashierTransferTarget = assignment;
    this.cashierTransferDraft = {
      assignmentId: assignment.id,
      cashRegisterId: '',
      reason: ''
    };
    this.modalError = '';
    this.showCashierTransfer = true;
  }

  saveCashierTransfer(): void {
    if (this.saving) return;
    const draft = this.cashierTransferDraft;
    if (!draft.cashRegisterId || draft.reason.trim().length < REASON_MIN_LENGTH) {
      this.modalError = 'Elige la caja de destino y escribe un motivo de al menos cinco caracteres.';
      return;
    }
    this.saving = true;
    this.modalError = '';
    this.cashApi.transferCashier(draft.assignmentId, {
      cashRegisterId: draft.cashRegisterId,
      reason: draft.reason.trim()
    }).pipe(finalize(() => {
      this.saving = false;
      this.notifyViewChange();
    })).subscribe({
      next: () => {
        this.showCashierTransfer = false;
        this.toast.success('Cajero asignado a su nueva caja.');
        this.loadReferenceData();
        this.loadCashiers(true);
      },
      error: (error) => {
        this.modalError = apiErrorMessage(
          error, 'No fue posible trasladar al cajero.'
        );
      }
    });
  }

  openRegisterEdit(register: CashRegister): void {
    this.registerDraft = editCashRegisterForm({
      id: register.id,
      branchId: register.branchId,
      code: register.code,
      name: register.name,
      registerType: register.registerType,
      currency: register.currency,
      isDefault: register.isDefault
    });
    this.modalError = '';
    this.showRegisterForm = true;
  }

  saveRegister(): void {
    if (this.saving) return;
    if (!cashRegisterFormReady(this.registerDraft)) {
      this.modalError = this.registerDraft.registerId
        ? 'Explica el motivo del cambio con al menos cinco caracteres.'
        : 'Revisa los campos obligatorios de la caja.';
      return;
    }
    this.saving = true;
    this.modalError = '';
    const registerId = this.registerDraft.registerId;
    const payload = {
      code: this.registerDraft.code.trim().toUpperCase(),
      name: this.registerDraft.name.trim(),
      registerType: this.registerDraft.registerType,
      currency: this.registerDraft.currency.trim().toUpperCase(),
      isDefault: this.registerDraft.isDefault
    };
    const request = registerId
      ? this.cashApi.updateCashRegister(registerId, {
        ...payload,
        reason: (this.registerDraft.reason ?? '').trim()
      })
      : this.cashApi.createCashRegister({
        ...payload,
        branchId: this.registerDraft.branchId
      });
    request.pipe(finalize(() => {
      this.saving = false;
      this.notifyViewChange();
    })).subscribe({
      next: () => {
        this.showRegisterForm = false;
        this.toast.success(
          registerId ? 'Caja actualizada.' : 'Caja creada correctamente.'
        );
        this.load();
      },
      error: (error) => {
        this.modalError = apiErrorMessage(
          error,
          registerId
            ? 'No fue posible actualizar la caja.'
            : 'No fue posible crear la caja.'
        );
      }
    });
  }

  /**
   * Ejecuta la acción elegida en el menú de una caja.
   *
   * Desactivar y archivar piden motivo y confirmación: retiran una caja de
   * la operación y el backend guarda ambos en la auditoría. Archivar no
   * borra nada; la caja conserva sus jornadas y cuadres.
   */
  async runRegisterAction(action: string, register: CashRegister): Promise<void> {
    if (action === 'edit') {
      this.openRegisterEdit(register);
      return;
    }
    if (action === 'default') {
      this.applyRegisterUpdate(
        register,
        { isDefault: true, reason: 'Se marca como caja predeterminada de la sucursal.' },
        `${register.name} es ahora la caja predeterminada.`
      );
      return;
    }
    const plan = {
      activate: {
        title: 'Reactivar la caja',
        message: `${register.name} vuelve a estar disponible para abrir jornadas.`,
        confirmLabel: 'Reactivar',
        api: 'ACTIVATE' as const,
        success: 'Caja reactivada.'
      },
      deactivate: {
        title: 'Desactivar la caja',
        message: `No se podrán abrir jornadas nuevas en ${register.name}. Su historial se conserva.`,
        confirmLabel: 'Desactivar',
        api: 'DEACTIVATE' as const,
        success: 'Caja desactivada.'
      },
      archive: {
        title: 'Archivar la caja',
        message: `${register.name} sale de la operación de forma definitiva. `
          + 'Sus jornadas, movimientos y cuadres se conservan íntegros.',
        confirmLabel: 'Archivar',
        api: 'ARCHIVE' as const,
        success: 'Caja archivada.'
      }
    }[action];
    if (!plan) return;

    const reason = normalizeRegisterReason(
      window.prompt(`Motivo (${plan.confirmLabel.toLowerCase()}):`)
    );
    if (reason.length < REASON_MIN_LENGTH) {
      if (reason.length) {
        this.toast.error('El motivo necesita al menos cinco caracteres.');
        this.notifyViewChange();
      }
      return;
    }
    const confirmed = await this.confirmation.ask({
      title: plan.title,
      message: plan.message,
      detail: reason,
      confirmLabel: plan.confirmLabel
    });
    if (!confirmed) return;

    this.saving = true;
    this.cashApi.changeCashRegisterStatus(register.id, plan.api, reason).pipe(
      finalize(() => {
        this.saving = false;
        this.notifyViewChange();
      })
    ).subscribe({
      next: () => {
        this.toast.success(plan.success);
        this.load();
      },
      error: (error) => {
        this.toast.error(
          apiErrorMessage(error, 'No fue posible cambiar el estado de la caja.')
        );
      }
    });
  }

  private applyRegisterUpdate(
    register: CashRegister,
    changes: Record<string, unknown>,
    success: string
  ): void {
    if (this.saving) return;
    this.saving = true;
    this.cashApi.updateCashRegister(register.id, changes).pipe(
      finalize(() => {
        this.saving = false;
        this.notifyViewChange();
      })
    ).subscribe({
      next: () => {
        this.toast.success(success);
        this.load();
      },
      error: (error) => {
        this.toast.error(
          apiErrorMessage(error, 'No fue posible actualizar la caja.')
        );
      }
    });
  }

  openSettings(): void {
    if (this.saving) return;
    this.modalError = '';
    this.settingsReason = '';
    this.saving = true;
    forkJoin({
      settings: this.cashApi.cashSettings(),
      methods: this.cashApi.cashPaymentMethods()
    }).pipe(this.reads.untilExit(), finalize(() => {
      this.saving = false;
      this.notifyViewChange();
    })).subscribe({
      next: ({ settings, methods }) => {
        this.settingsDraft = createCashSettingsForm(settings);
        this.paymentMethods = methods.map((method) => ({ ...method }));
        this.showSettings = true;
      },
      error: (error) => {
        this.error = apiErrorMessage(error, 'No pudimos cargar la configuración de caja.');
      }
    });
  }

  saveSettings(): void {
    if (this.saving) return;
    this.saving = true;
    const reason = this.settingsReason.trim();
    this.cashApi.updateCashConfiguration({
      settings: this.settingsDraft,
      paymentMethods: this.paymentMethods.map((method) => ({
        code: method.code,
        name: method.name,
        requiresReference: method.requiresReference,
        requiresEvidence: method.requiresEvidence,
        producesPhysicalCash: method.producesPhysicalCash,
        requiresBankReconciliation: method.requiresBankReconciliation,
        allowsDeferredConfirmation: method.allowsDeferredConfirmation,
        isActive: method.code === 'CASH' ? true : method.isActive
      })),
      reason
    }).pipe(finalize(() => {
      this.saving = false;
      this.notifyViewChange();
    })).subscribe({
      next: () => {
        this.showSettings = false;
        this.toast.success('Configuración de caja actualizada.');
        this.load();
      },
      error: (error) => {
        this.modalError = apiErrorMessage(error, 'No fue posible guardar la configuración.');
      }
    });
  }

  saveOpening(): void {
    if (this.saving) return;
    this.saving = true;
    this.modalError = '';
    const openingScope = `session-open:${this.opening.branchId}:${this.opening.responsibleUserId || 'self'}`;
    this.cashApi.openCashSession({
      branchId: this.opening.branchId,
      responsibleUserId: this.opening.responsibleUserId || undefined,
      // La jornada abre en cero: el fondo entra como movimiento con billetes.
      openingAmount: 0,
      idempotencyKey: this.keys.keyFor(openingScope)
    }).pipe(finalize(() => {
      this.saving = false;
      this.notifyViewChange();
    })).subscribe({
      next: () => {
        this.keys.release(openingScope);
        this.showOpening = false;
        this.toast.success('Jornada abierta correctamente.');
        this.load();
      },
      error: (error) => {
        this.modalError = apiErrorMessage(error, 'No fue posible abrir la jornada.');
      }
    });
  }

  loadCashiers(includeHistory = false): void {
    if (!this.loadingCurrentCashiers) {
      this.loadingCurrentCashiers = true;
      this.cashApi.cashiers({ status: 'ACTIVE' }).pipe(this.reads.untilExit(), finalize(() => {
        this.loadingCurrentCashiers = false;
        this.notifyViewChange();
      })).subscribe({
        next: (rows) => { this.cashiers = rows; },
        error: (error) => {
          this.error = apiErrorMessage(error, 'No pudimos cargar los cajeros de la sucursal.');
        }
      });
    }
    if (includeHistory && !this.loadingCashierHistory) {
      this.loadingCashierHistory = true;
      this.cashApi.cashiers({ status: 'INACTIVE' }).pipe(this.reads.untilExit(), finalize(() => {
        this.loadingCashierHistory = false;
        this.notifyViewChange();
      })).subscribe({
        next: (rows) => { this.cashierHistory = rows; },
        error: (error) => {
          this.error = apiErrorMessage(error, 'No pudimos cargar el historial de cajeros.');
        }
      });
    }
  }

  openCashierAssign(): void {
    this.cashierAssignDraft = createCashCashierAssignForm(
      this.activeBranches[0]?.id ?? ''
    );
    this.modalError = '';
    this.showCashierAssign = true;
  }

  saveCashierAssign(): void {
    if (this.saving) return;
    if (!this.cashierAssignDraft.branchId || !this.cashierAssignDraft.cashRegisterId
        || !this.cashierAssignDraft.cashierUserId
        || this.cashierAssignDraft.reason.trim().length < REASON_MIN_LENGTH) {
      this.modalError = 'Selecciona sucursal, caja y cajero, y escribe un motivo válido.';
      return;
    }
    this.saving = true;
    this.modalError = '';
    this.cashApi.assignCashier({
      branchId: this.cashierAssignDraft.branchId,
      cashRegisterId: this.cashierAssignDraft.cashRegisterId,
      cashierUserId: this.cashierAssignDraft.cashierUserId,
      reason: this.cashierAssignDraft.reason,
      effectiveFrom: this.cashierAssignDraft.effectiveFrom || undefined,
      effectiveUntil: this.cashierAssignDraft.effectiveUntil || undefined
    }).pipe(finalize(() => {
      this.saving = false;
      this.notifyViewChange();
    })).subscribe({
      next: () => {
        this.showCashierAssign = false;
        this.toast.success('Caja asignada al cajero.');
        this.loadReferenceData();
        this.loadCashiers(true);
      },
      error: (error) => {
        this.modalError = apiErrorMessage(error, 'No fue posible asignar la caja.');
      }
    });
  }

  changeCashierStatus(
    assignment: CashCashierAssignment,
    action: 'DISABLE',
    reason: string
  ): void {
    if (this.saving) return;
    this.saving = true;
    this.cashApi.changeCashierStatus(assignment.id, action, reason).pipe(
      finalize(() => {
        this.saving = false;
        this.notifyViewChange();
      })
    ).subscribe({
      next: () => {
        this.toast.success('Asignación finalizada; la caja ya está disponible.');
        this.loadReferenceData();
        this.loadCashiers(true);
      },
      error: (error) => {
        this.error = apiErrorMessage(error, 'No fue posible actualizar al cajero.');
      }
    });
  }

  /**
   * Código administrativo del cajero. Identifica a la persona; los números de
   * ingreso (CJ) y egreso (EG) son series de la empresa en Numeraciones.
   */
  openCashierCode(assignment: CashCashierAssignment): void {
    this.cashierCodeDraft = createCashCashierCodeForm(assignment.cashierUserId);
    this.cashierCodeName = assignment.cashierName;
    this.cashierCodeCurrent = null;
    this.modalError = '';
    this.showCashierCode = true;
    this.cashierProfileRequest?.unsubscribe();
    this.cashierProfileRequest = this.cashApi.cashierProfile(assignment.cashierUserId).pipe(this.reads.untilExit()).subscribe({
      next: (profile) => {
        this.cashierCodeCurrent = profile.cashierCode;
        this.cashierCodeDraft.code = profile.cashierCode ?? '';
        this.notifyViewChange();
      },
      error: (error) => {
        this.modalError = apiErrorMessage(error, 'No pudimos cargar el código actual del cajero.');
        this.notifyViewChange();
      }
    });
  }

  saveCashierCode(): void {
    if (this.saving) return;
    this.saving = true;
    this.modalError = '';
    this.cashApi.updateCashierCode(this.cashierCodeDraft.cashierUserId, {
      code: this.cashierCodeDraft.code.trim().toUpperCase(),
      reason: this.cashierCodeDraft.reason.trim()
    }).pipe(finalize(() => {
      this.saving = false;
      this.notifyViewChange();
    })).subscribe({
      next: (result) => {
        this.showCashierCode = false;
        this.cashierCodeCurrent = result.cashierCode;
        this.toast.success(result.changed
          ? `Código de cajero actualizado a ${result.cashierCode}.`
          : 'El código de cajero no cambió.');
        this.loadCashiers(true);
      },
      error: (error) => {
        this.modalError = apiErrorMessage(error, 'No fue posible actualizar el código de cajero.');
      }
    });
  }

  // --- Oficial de caja (asignación operativa, independiente de RBAC) -----

  loadOfficers(): void {
    if (this.loadingOfficers) return;
    this.loadingOfficers = true;
    this.cashApi.officers().pipe(this.reads.untilExit(), finalize(() => {
      this.loadingOfficers = false;
      this.notifyViewChange();
    })).subscribe({
      next: (officers) => { this.officers = officers; },
      error: (error) => {
        this.error = apiErrorMessage(error, 'No pudimos cargar los oficiales de la bóveda.');
      }
    });
  }

  openOfficerAssign(): void {
    this.officerAssignDraft = createCashOfficerAssignForm(
      this.branchContext?.branchId ?? this.branchContext?.branches[0]?.id ?? '',
      this.session.session()?.organization.currency ?? ''
    );
    this.modalError = '';
    this.showOfficerAssign = true;
  }

  saveOfficerAssign(): void {
    if (this.saving) return;
    this.saving = true;
    this.modalError = '';
    this.cashApi.assignOfficer({
      branchId: this.officerAssignDraft.branchId,
      currency: this.officerAssignDraft.currency,
      officerUserId: this.officerAssignDraft.officerUserId,
      reason: this.officerAssignDraft.reason,
      effectiveFrom: this.officerAssignDraft.effectiveFrom || undefined,
      effectiveUntil: this.officerAssignDraft.effectiveUntil || undefined
    }).pipe(finalize(() => {
      this.saving = false;
      this.notifyViewChange();
    })).subscribe({
      next: () => {
        this.showOfficerAssign = false;
        this.toast.success('Oficial de caja habilitado en su bóveda.');
        this.loadOfficers();
      },
      error: (error) => {
        this.modalError = apiErrorMessage(error, 'No fue posible habilitar al oficial.');
      }
    });
  }

  changeOfficerStatus(
    assignment: CashOfficerAssignment,
    action: 'ENABLE' | 'DISABLE',
    reason: string
  ): void {
    if (this.saving) return;
    this.saving = true;
    this.cashApi.changeOfficerStatus(assignment.id, action, reason).pipe(
      finalize(() => {
        this.saving = false;
        this.notifyViewChange();
      })
    ).subscribe({
      next: () => {
        this.toast.success(
          action === 'ENABLE' ? 'Oficial habilitado nuevamente.' : 'Oficial deshabilitado.'
        );
        this.loadOfficers();
      },
      error: (error) => {
        this.error = apiErrorMessage(error, 'No fue posible actualizar al oficial.');
      }
    });
  }

  // --- Límites operativos y excepciones autorizadas ---------------------

  /**
   * Carga la configuración de límites. Se invoca aparte del resumen porque
   * cualquiera con `cash.view` puede consultarla, incluso sin permisos de
   * administración: quien no gestiona la ve en modo lectura.
   */
  loadLimits(): void {
    this.loadLimitPolicies();
    this.loadLimitExceptions();
  }

  loadLimitPolicies(): void {
    this.limitPoliciesRequest?.unsubscribe();
    this.loadingLimitPolicies = true;
    this.limitPoliciesRequest = this.cashApi.cashLimitPolicies({
      scopeType: this.limitScopeFilter || undefined,
      status: this.limitStatusFilter || undefined
    }).pipe(this.reads.untilExit(), finalize(() => {
      this.loadingLimitPolicies = false;
      this.notifyViewChange();
    })).subscribe({
      next: (policies) => { this.limitPolicies = policies; },
      error: (error) => {
        this.limitsError = apiErrorMessage(
          error,
          'No pudimos cargar los límites configurados.'
        );
      }
    });
  }

  loadLimitExceptions(): void {
    this.limitExceptionsRequest?.unsubscribe();
    this.loadingLimitExceptions = true;
    this.limitExceptionsRequest = this.cashApi.cashLimitExceptions({
      status: this.limitExceptionStatusFilter || undefined
    }).pipe(this.reads.untilExit(), finalize(() => {
      this.loadingLimitExceptions = false;
      this.notifyViewChange();
    })).subscribe({
      next: (requests) => { this.limitExceptions = requests; },
      error: (error) => {
        this.limitsError = apiErrorMessage(
          error,
          'No pudimos cargar las solicitudes de excepción.'
        );
      }
    });
  }

  /**
   * Límites vigentes del contexto operativo. Solo se muestran como
   * advertencia: la validación que decide ocurre siempre en el backend.
   */
  loadEffectiveLimits(branchId: string, currency: string, vaultId?: string): void {
    if (!branchId || !currency) return;
    this.effectiveLimitsRequest?.unsubscribe();
    this.loadingEffectiveLimits = true;
    this.effectiveLimitsRequest = this.cashApi.cashEffectiveLimits({ branchId, currency, vaultId }).pipe(
      this.reads.untilExit(),
      finalize(() => {
        this.loadingEffectiveLimits = false;
        this.notifyViewChange();
      })
    ).subscribe({
      next: (limits) => { this.effectiveLimits = limits; },
      error: () => { this.effectiveLimits = null; }
    });
  }

  openLimitPolicyForm(): void {
    this.limitPolicyDraft = createCashLimitPolicyForm(
      this.branchContext?.branchId ?? this.branchContext?.branches[0]?.id ?? '',
      this.session.session()?.organization.currency ?? 'DOP'
    );
    this.modalError = '';
    this.showLimitPolicy = true;
  }

  saveLimitPolicy(): void {
    if (this.saving) return;
    const invalid = cashLimitPolicyFormError(this.limitPolicyDraft);
    if (invalid) {
      this.modalError = invalid;
      this.notifyViewChange();
      return;
    }
    this.saving = true;
    this.modalError = '';
    this.cashApi.saveCashLimitPolicy(
      cashLimitPolicyPayload(this.limitPolicyDraft)
    ).pipe(finalize(() => {
      this.saving = false;
      this.notifyViewChange();
    })).subscribe({
      next: () => {
        this.showLimitPolicy = false;
        this.toast.success(
          'Límite guardado. La versión anterior quedó retirada con su historial completo.'
        );
        this.loadLimitPolicies();
      },
      error: (error) => {
        this.modalError = apiErrorMessage(error, 'No fue posible guardar el límite.');
      }
    });
  }

  retireLimitPolicy(policy: CashLimitPolicy, reason: string): void {
    if (this.saving) return;
    this.saving = true;
    this.cashApi.retireCashLimitPolicy(policy.id, reason).pipe(finalize(() => {
      this.saving = false;
      this.notifyViewChange();
    })).subscribe({
      next: () => {
        this.toast.success('Límite retirado. Su historial se conserva.');
        this.loadLimitPolicies();
      },
      error: (error) => {
        this.limitsError = apiErrorMessage(error, 'No fue posible retirar el límite.');
      }
    });
  }

  /**
   * Abre la solicitud de excepción con los montos que devolvió el backend al
   * bloquear la operación. Solicitar no aprueba nada: hace falta que otro
   * usuario autorizado la apruebe y se reautentique.
   */
  beginLimitExceptionRequest(blocked: CashLimitBlockedOperation): void {
    this.limitExceptionDraft = createCashLimitExceptionRequestForm(
      blocked.branchId,
      blocked.details,
      blocked.vaultId ?? ''
    );
    this.limitExceptionRequested = blocked.onRequested ?? null;
    this.modalError = '';
    this.showLimitExceptionRequest = true;
    this.notifyViewChange();
  }

  closeLimitExceptionRequest(): void {
    this.showLimitExceptionRequest = false;
    this.limitExceptionDraft = null;
    this.limitExceptionRequested = null;
    this.modalError = '';
  }

  requestLimitException(): void {
    const draft = this.limitExceptionDraft;
    if (!draft || this.saving) return;
    if (draft.reason.trim().length < REASON_MIN_LENGTH) {
      this.modalError = `Explica el motivo con al menos ${REASON_MIN_LENGTH} caracteres.`;
      this.notifyViewChange();
      return;
    }
    this.saving = true;
    this.modalError = '';
    const applyRequested = this.limitExceptionRequested;
    const exceptionScope = `limit-exception:${draft.branchId}:${draft.operationType}:${draft.limitKind}`;
    this.cashApi.requestCashLimitException({
      branchId: draft.branchId,
      vaultId: draft.vaultId || undefined,
      currency: draft.currency,
      operationType: draft.operationType,
      limitKind: draft.limitKind,
      requestedAmount: draft.requestedAmount,
      reason: draft.reason.trim(),
      idempotencyKey: this.keys.keyFor(exceptionScope)
    }).pipe(finalize(() => {
      this.saving = false;
      this.notifyViewChange();
    })).subscribe({
      next: (created) => {
        this.keys.release(exceptionScope);
        this.showLimitExceptionRequest = false;
        this.limitExceptionDraft = null;
        this.limitExceptionRequested = null;
        applyRequested?.(created.id);
        this.toast.success(
          'Solicitud enviada. La operación sigue sin aprobarse hasta que otro '
          + 'usuario autorizado apruebe la excepción.'
        );
        this.loadLimitExceptions();
      },
      error: (error) => {
        this.modalError = apiErrorMessage(
          error,
          'No fue posible registrar la solicitud de excepción.'
        );
      }
    });
  }

  beginLimitExceptionDecision(
    request: CashLimitExceptionRequest,
    decision: 'APPROVED' | 'REJECTED'
  ): void {
    this.decidingLimitException = request;
    this.limitDecisionDraft = createCashLimitExceptionDecisionForm(decision);
    this.modalError = '';
    this.mfaEnabled = false;
    this.injector.get(AuthApiService).mfaStatus().subscribe({
      next: (status) => {
        this.mfaEnabled = status.enabled;
        this.notifyViewChange();
      },
      error: () => { this.mfaEnabled = false; }
    });
  }

  closeLimitExceptionDecision(): void {
    this.decidingLimitException = null;
    // La contraseña nunca sobrevive al cierre del diálogo.
    this.limitDecisionDraft = createCashLimitExceptionDecisionForm();
    this.modalError = '';
  }

  decideLimitException(): void {
    const request = this.decidingLimitException;
    if (!request || this.saving) return;
    const draft = this.limitDecisionDraft;
    if (draft.reason.trim().length < REASON_MIN_LENGTH) {
      this.modalError = `Explica el motivo con al menos ${REASON_MIN_LENGTH} caracteres.`;
      this.notifyViewChange();
      return;
    }
    if (!draft.password) {
      this.modalError = 'Confirma tu contraseña para autorizar esta decisión.';
      this.notifyViewChange();
      return;
    }
    this.saving = true;
    this.modalError = '';
    const body = {
      decision: draft.decision,
      reason: draft.reason.trim(),
      password: draft.password,
      totpCode: draft.totpCode.trim() || undefined
    };
    // La contraseña sale del formulario en cuanto se envía: no queda en el
    // estado del diálogo ni en ningún registro.
    draft.password = '';
    draft.totpCode = '';
    this.cashApi.decideCashLimitException(request.id, body).pipe(finalize(() => {
      this.saving = false;
      this.notifyViewChange();
    })).subscribe({
      next: () => {
        this.decidingLimitException = null;
        this.limitDecisionDraft = createCashLimitExceptionDecisionForm();
        this.toast.success(
          body.decision === 'APPROVED'
            ? 'Excepción aprobada. Quien solicitó puede reintentar la operación.'
            : 'Excepción rechazada.'
        );
        this.loadLimitExceptions();
      },
      error: (error) => {
        this.modalError = isCashLimitSelfApprovalError(error)
          ? apiErrorMessage(
            error,
            'No puedes aprobar ni rechazar una excepción que tú mismo solicitaste '
            + 'o que autoriza una operación que tú ejecutarás.'
          )
          : apiErrorMessage(error, 'No fue posible registrar la decisión.');
      }
    });
  }

  cancelLimitException(request: CashLimitExceptionRequest): void {
    if (this.saving) return;
    this.saving = true;
    this.cashApi.cancelCashLimitException(request.id).pipe(finalize(() => {
      this.saving = false;
      this.notifyViewChange();
    })).subscribe({
      next: () => {
        this.toast.success('Solicitud de excepción cancelada.');
        this.loadLimitExceptions();
      },
      error: (error) => {
        this.limitsError = apiErrorMessage(
          error,
          'No fue posible cancelar la solicitud.'
        );
      }
    });
  }

  refreshSummaryAfterMutation(): void {
    this.summary = null;
    this.loadSummary(true);
  }
}
