import { ConfirmationService, type ConfirmationSummaryRow } from '../../../core/confirmation.service';
import { IdempotencyKeysService } from '../../../shared/services/idempotency-keys.service';
import { formatMoney } from '../../../shared/utils/currency';
import { cashSessionWorkflow, type CashSessionWorkflowView } from '../domain/cash-session-workflow';
import { inject, Injectable, NgZone } from '@angular/core';
import { finalize, type Subscription } from 'rxjs';
import { CashViewReads } from './cash-view-reads';
import { SessionService } from '../../../core/session.service';
import { ToastService } from '../../../core/toast.service';
import { BrowserFileService } from '../../../shared/services/browser-file.service';
import { apiErrorMessage } from '../../../shared/utils/ui-error';
import { CashApiService } from '../data-access/cash-api.service';
import {
  canAddCashMovement,
  canApproveCashDetail,
  canCloseCashDetail,
  canReopenCashDetail,
  canReviewCashDetail,
  canSubmitCashDetail,
  cashActionTitle,
  cashDeclarationUploading,
  cashPaymentMethodLabel,
  createCashDeclarationLines,
  createCashMovementForm,
  isOwnerResponsibleForCashDetail,
  latestCashDifference,
  missingCashDeclarationEvidence,
  canFormalAdjust,
  isCashOwner
} from '../domain/cash-page.logic';
import {
  denominationEntries,
  denominationLinesTotal,
  nonZeroDenominationLines
} from '../domain/cash-page.types';
import type {
  CashActionKind,
  CashDenominationEntry,
  CashDeclarationLineForm,
  CashMovementForm
} from '../domain/cash-page.types';
import type {
  CashDenomination,
  CashDifference,
  CashSessionDetail,
  CashSessionSubmissionResult
} from '../models/cash.models';
import { closureOutcome, type ClosureOutcome } from '../domain/cashier-day';
import { CashOverviewFacade } from './cash-overview.facade';

@Injectable()
export class CashSessionWorkflowFacade {
  private readonly cashApi = inject(CashApiService);
  private readonly session = inject(SessionService);
  private readonly toast = inject(ToastService);
  private readonly browserFiles = inject(BrowserFileService);
  private readonly overview = inject(CashOverviewFacade);
  private readonly zone = inject(NgZone);
  private readonly confirmation = inject(ConfirmationService);
  private readonly keys = inject(IdempotencyKeysService);

  detail: CashSessionDetail | null = null;
  /** Diferencias propias sin explicar: se enseñan en la lista previa al cierre. */
  myPendingDifferences: CashDifference[] = [];
  /** Resultado del cierre recién enviado, para leerlo con su siguiente paso. */
  closureResult: ClosureOutcome | null = null;
  /** Entre pulsar y confirmar: un segundo envío no abre otra confirmación. */
  confirming = false;
  operationSnapshot: CashSessionDetail | null = null;
  private readonly reads = new CashViewReads();
  private operationSnapshotRequest?: Subscription;
  private snapshotRequestedFor?: string;
  operationSnapshotError = '';
  loadingOperationSnapshot = false;
  loadingDetail = false;
  saving = false;
  modalError = '';
  showMovement = false;
  movementUploading = false;
  selectedMovementId = '';
  movementDraft: CashMovementForm = createCashMovementForm();
  declarationLines: CashDeclarationLineForm[] = [];
  declarationObservations = '';
  actionKind: CashActionKind | null = null;
  actionReason = '';
  allowDifferenceException = false;
  private denominationsByCurrency: Record<string, CashDenomination[]> = {};

  returnEntries: CashDenominationEntry[] = [];
  showReturn = false;
  returnReason = 'Devolución de efectivo por cierre de jornada';
  get canReturnDetail(): boolean {
    const h = this.detail?.handoff;
    return this.session.canWriteModule('cash') && this.isResponsibleDetail
      && this.session.hasPermission('cash.sessions.operate') && !!h
      && this.detail?.session.status === 'APPROVED' && h.amountDue > 0
      && ['OPEN', 'REOPENED'].includes(h.custodyStatus ?? '') && !h.pendingDelivery && !h.pendingTransfer;
  }
  openReturn(): void {
    if (!this.canReturnDetail || !this.detail) return;
    const id = this.detail.session.id;
    const currency = this.detail.session.currency;
    this.returnEntries = [];
    this.showReturn = true;
    this.returnReason = 'Devolución de efectivo por cierre de jornada';
    this.modalError = '';
    this.cashApi.cashDenominations(currency).pipe(this.reads.untilExit()).subscribe({
      next: rows => {
        if (this.detail?.session.id === id && this.showReturn) {
          this.returnEntries = denominationEntries(rows);
          this.overview.notifyViewChange();
        }
      },
      error: error => {
        this.modalError = apiErrorMessage(error, 'No se pudieron cargar las denominaciones.');
        this.overview.notifyViewChange();
      }
    });
  }
  get returnTotal(): number { return denominationLinesTotal(this.returnEntries); }
  submitReturn(): void {
    const detail = this.detail;
    if (!detail || !this.canReturnDetail || this.saving || this.returnTotal !== detail.handoff?.amountDue
      || this.returnReason.trim().length < 3) return;
    const scope = `cash-return:${detail.session.id}`;
    this.saving = true;
    this.modalError = '';
    this.cashApi.registerReturn({
      cashSessionId: detail.session.id, amount: this.returnTotal,
      lines: nonZeroDenominationLines(this.returnEntries),
      reason: this.returnReason.trim(), idempotencyKey: this.keys.keyFor(scope)
    }).pipe(finalize(() => { this.saving = false; this.overview.notifyViewChange(); })).subscribe({
      next: () => {
        this.keys.release(scope);
        this.showReturn = false;
        this.toast.success('Devolución registrada. El oficial debe contar y confirmar el efectivo.');
        this.reloadDetail();
      },
      error: error => { this.modalError = apiErrorMessage(error, 'No se pudo registrar la devolución.'); }
    });
  }

  get canAddMovementDetail(): boolean {
    return this.session.canWriteModule('cash') && canAddCashMovement(
      this.detail,
      this.session.hasPermission('cash.movements.create'),
      this.isResponsibleDetail,
      this.session.hasPermission('cash.reconciliation.approve-exception')
    );
  }

  private get isResponsibleDetail(): boolean {
    return this.detail?.session.responsibleUserId === this.session.session()?.user.id;
  }

  /** Si este usuario puede registrar un ajuste formal en la caja abierta. */
  get canFormalAdjustDetail(): boolean {
    return canFormalAdjust(
      this.session.hasPermission('cash.reconciliation.approve-exception'),
      this.isResponsibleDetail,
      isCashOwner(this.session.session()?.isTenantOwner)
    );
  }

  /** En la caja de otra persona solo cabe corregir con un ajuste formal. */
  get movementCorrectionOnly(): boolean {
    return !this.isResponsibleDetail;
  }

  get canReverseMovement(): boolean {
    return this.session.canWriteModule('cash')
      && this.session.hasPermission('cash.movements.reverse');
  }

  get canSubmitDetail(): boolean {
    const session = this.session.session();
    return this.session.canWriteModule('cash') && canSubmitCashDetail(
      this.detail,
      session?.isTenantOwner,
      session?.user.id,
      this.session.hasPermission('cash.sessions.operate')
    );
  }

  get canReviewDetail(): boolean {
    const session = this.session.session();
    return this.session.canWriteModule('cash') && canReviewCashDetail(
      this.detail,
      session?.isTenantOwner,
      session?.user.id,
      this.session.hasPermission('cash.sessions.review')
    );
  }

  get canApproveDetail(): boolean {
    const session = this.session.session();
    return this.session.canWriteModule('cash') && canApproveCashDetail(
      this.detail,
      session?.isTenantOwner,
      session?.user.id,
      this.session.hasPermission('cash.sessions.approve')
    );
  }

  get canCloseDetail(): boolean {
    const session = this.session.session();
    return this.session.canWriteModule('cash') && canCloseCashDetail(
      this.detail,
      session?.isTenantOwner,
      session?.user.id,
      this.session.hasPermission('cash.sessions.approve')
    );
  }

  /** Estado, motivo y siguiente paso de la jornada abierta en el detalle. */
  get workflowDetail(): CashSessionWorkflowView | null {
    if (!this.detail) return null;
    const session = this.session.session();
    return cashSessionWorkflow(this.detail.session, {
      isResponsible: this.detail.session.responsibleUserId === session?.user.id,
      hasApprovePermission: this.session.hasPermission('cash.sessions.approve'),
      hasReviewPermission: this.session.hasPermission('cash.sessions.review'),
      hasOperatePermission: this.session.hasPermission('cash.sessions.operate')
    });
  }

  get isOwnerResponsibleDetail(): boolean {
    const session = this.session.session();
    return isOwnerResponsibleForCashDetail(
      this.detail,
      session?.isTenantOwner,
      session?.user.id
    );
  }

  get canReopenDetail(): boolean {
    return this.session.canWriteModule('cash') && canReopenCashDetail(
      this.detail,
      this.session.hasPermission('cash.sessions.reopen')
    );
  }

  get actionTitle(): string {
    return cashActionTitle(this.actionKind, this.isOwnerResponsibleDetail);
  }

  get latestDifference(): number {
    return latestCashDifference(this.detail);
  }

  get declarationUploading(): boolean {
    return cashDeclarationUploading(this.declarationLines);
  }

  get cashDeclarationLine(): CashDeclarationLineForm | undefined {
    return this.declarationLines.find((line) => line.method === 'CASH');
  }

  openDetail(id: string): void {
    if (this.loadingDetail) return;
    this.loadingDetail = true;
    this.modalError = '';
    this.closureResult = null;
    this.showReturn = false;
    this.loadMyPendingDifferences();
    const orgCurrency = this.session.session()?.organization.currency;
    if (orgCurrency) this.ensureDenominationsCached(orgCurrency);
    this.cashApi.cashSessionDetail(id).pipe(this.reads.untilExit(), finalize(() => {
      this.loadingDetail = false;
      this.overview.notifyViewChange();
    })).subscribe({
      next: (detail) => {
        this.detail = detail;
        this.operationSnapshot = detail;
        this.declarationLines = createCashDeclarationLines(detail.summary);
        this.applyDenominationsToDeclaration(detail.session.currency);
      },
      error: (error) => {
        this.overview.error = apiErrorMessage(error, 'No pudimos consultar la jornada.');
      }
    });
  }

  cancelViewReads(): void {
    this.reads.cancel();
    this.operationSnapshot = null;
    this.operationSnapshotError = '';
  }

  loadOperationSnapshot(id?: string): void {
    if (this.loadingOperationSnapshot && this.snapshotRequestedFor === id) return;
    this.operationSnapshotRequest?.unsubscribe();
    this.operationSnapshotError = '';
    if (!id || this.operationSnapshot?.session.id !== id) this.operationSnapshot = null;
    if (!id) return;

    this.snapshotRequestedFor = id;
    this.loadingOperationSnapshot = true;
    this.operationSnapshotRequest = this.cashApi.cashSessionDetail(id).pipe(
      this.reads.untilExit(),
      finalize(() => {
        this.loadingOperationSnapshot = false;
        this.overview.notifyViewChange();
      })
    ).subscribe({
      next: (detail) => { this.operationSnapshot = detail; },
      error: (error) => {
        this.operationSnapshot = null;
        this.operationSnapshotError = apiErrorMessage(error, 'No pudimos cargar el detalle de la jornada actual.');
      }
    });
  }

  openMovementForSession(id: string): void {
    if (this.loadingDetail || this.saving) return;
    this.loadingDetail = true;
    this.modalError = '';
    this.cashApi.cashSessionDetail(id).pipe(this.reads.untilExit(), finalize(() => {
      this.loadingDetail = false;
      this.overview.notifyViewChange();
    })).subscribe({
      next: (detail) => {
        this.detail = detail;
        this.operationSnapshot = detail;
        this.declarationLines = createCashDeclarationLines(detail.summary);
        this.applyDenominationsToDeclaration(detail.session.currency);
        this.openMovementForm('OUTFLOW');
      },
      error: (error) => {
        this.overview.error = apiErrorMessage(error, 'No pudimos preparar el movimiento.');
      }
    });
  }

  private ensureDenominationsCached(currency: string): void {
    if (this.denominationsByCurrency[currency]) return;
    this.zone.run(() => {
      this.cashApi.cashDenominations(currency).pipe(this.reads.untilExit()).subscribe({
        next: (denominations) => {
          this.denominationsByCurrency[currency] = denominations;
        }
      });
    });
  }

  private applyDenominationsToDeclaration(currency: string): void {
    const cashLine = this.cashDeclarationLine;
    if (!cashLine) return;
    const cached = this.denominationsByCurrency[currency];
    if (cached) {
      cashLine.denominationLines = this.inventoryEntries(cached);
      return;
    }
    this.zone.run(() => {
      this.cashApi.cashDenominations(currency).pipe(this.reads.untilExit()).subscribe({
        next: (denominations) => {
          this.denominationsByCurrency[currency] = denominations;
          const line = this.cashDeclarationLine;
          if (line) line.denominationLines = this.inventoryEntries(denominations);
          this.overview.notifyViewChange();
        }
      });
    });
  }

  syncCashDeclaredAmount(): void {
    const line = this.cashDeclarationLine;
    if (!line) return;
    line.declaredAmount = denominationLinesTotal(line.denominationLines);
  }

  closeDetail(): void {
    this.detail = null;
    this.showReturn = false;
    this.actionKind = null;
    this.modalError = '';
    this.closureResult = null;
  }

  /**
   * Diferencias que esperan la explicación de quien entra. Solo con permiso
   * de operar: quien solo consulta no las necesita para leer la jornada.
   */
  private loadMyPendingDifferences(): void {
    const userId = this.session.session()?.user.id;
    if (!userId || !this.session.hasPermission('cash.sessions.operate')) {
      this.myPendingDifferences = [];
      return;
    }
    this.cashApi.cashDifferences({ status: 'PENDING_EXPLANATION' }).pipe(this.reads.untilExit()).subscribe({
      next: (rows) => {
        this.myPendingDifferences = rows.filter((row) => row.responsibleUserId === userId);
        this.overview.notifyViewChange();
      },
      error: () => { this.myPendingDifferences = []; }
    });
  }

  openMovementForm(preferredDirection?: 'OUTFLOW'): void {
    this.movementDraft = createCashMovementForm();
    if (preferredDirection === 'OUTFLOW') {
      this.movementDraft.movementType = 'WITHDRAWAL';
      this.movementDraft.direction = 'OUTFLOW';
    }
    if (this.movementCorrectionOnly) this.movementDraft.movementType = 'FORMAL_ADJUSTMENT';
    const currency = this.detail?.session.currency;
    if (currency) {
      const cached = this.denominationsByCurrency[currency];
      if (cached) {
        this.movementDraft.denominationLines = denominationEntries(cached);
      } else {
        this.zone.run(() => {
          this.cashApi.cashDenominations(currency).pipe(this.reads.untilExit()).subscribe({
            next: (denominations) => {
              this.denominationsByCurrency[currency] = denominations;
              this.movementDraft.denominationLines = denominationEntries(denominations);
              this.overview.notifyViewChange();
            }
          });
        });
      }
    }
    this.modalError = '';
    this.showMovement = true;
  }

  syncMovementAmount(): void {
    this.movementDraft.amount = denominationLinesTotal(
      this.movementDraft.denominationLines
    );
  }

  private inventoryEntries(denominations: readonly CashDenomination[]) {
    const inventory = new Map(
      (this.detail?.denominationInventory ?? []).map((line) => [
        line.denominationId,
        line.expectedQuantity
      ])
    );
    return denominationEntries(denominations).map((entry) => ({
      ...entry,
      quantity: inventory.get(entry.denominationId) ?? 0
    }));
  }

  saveMovement(): void {
    if (!this.detail || this.saving) return;
    const denominationLines = nonZeroDenominationLines(
      this.movementDraft.denominationLines
    );
    if (this.movementDraft.denominationLines.length) {
      if (!denominationLines.length) {
        this.modalError = 'Indica los billetes y monedas de este movimiento.';
        return;
      }
      const denominationTotal = denominationLinesTotal(
        this.movementDraft.denominationLines
      );
      if (denominationTotal !== Number(this.movementDraft.amount)) {
        this.modalError = 'La suma de las denominaciones debe coincidir con el monto del movimiento.';
        return;
      }
    }
    this.saving = true;
    const movementScope = `cash-movement:${this.detail.session.id}`;
    this.cashApi.addCashMovement(this.detail.session.id, {
      ...this.movementDraft,
      expenseId: this.movementDraft.movementType === 'AUTHORIZED_EXPENSE'
        ? this.movementDraft.expenseId : undefined,
      bankAccountId: (this.movementDraft.movementType === 'DEPOSIT'
          && this.movementDraft.direction === 'OUTFLOW')
        || (this.movementDraft.movementType === 'WITHDRAWAL'
          && this.movementDraft.direction === 'INFLOW')
        ? this.movementDraft.bankAccountId : undefined,
      amount: Number(this.movementDraft.amount),
      denominationLines,
      idempotencyKey: this.keys.keyFor(movementScope)
    }).pipe(finalize(() => {
      this.saving = false;
      this.overview.notifyViewChange();
    })).subscribe({
      next: () => {
        this.keys.release(movementScope);
        this.showMovement = false;
        this.toast.success('Movimiento registrado correctamente.');
        this.reloadDetail();
      },
      error: (error) => {
        this.modalError = apiErrorMessage(error, 'No fue posible registrar el movimiento.');
      }
    });
  }

  uploadMovementEvidence(event: Event): void {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    if (!this.detail || !file || this.movementUploading) return;
    this.movementUploading = true;
    this.modalError = '';
    this.cashApi.uploadCashEvidence(file, {
      cashSessionId: this.detail.session.id,
      purpose: 'MOVEMENT'
    }).pipe(finalize(() => {
      this.movementUploading = false;
      input.value = '';
      this.overview.notifyViewChange();
    })).subscribe({
      next: (evidence) => {
        this.movementDraft.evidenceUrls = [
          ...this.movementDraft.evidenceUrls,
          evidence.id
        ];
        this.toast.success('Evidencia validada y protegida correctamente.');
      },
      error: (error) => {
        this.modalError = apiErrorMessage(
          error,
          'No pudimos validar la evidencia. Verifica el archivo.'
        );
      }
    });
  }

  beginMovementReversal(movementId: string): void {
    this.selectedMovementId = movementId;
    this.beginAction('REVERSE_MOVEMENT');
  }

  /**
   * Esperado contra declarado por método, con la diferencia: es lo que la
   * persona confirma al enviar el cierre, no un «¿estás seguro?».
   */
  closureSummary(): ConfirmationSummaryRow[] {
    if (!this.detail) return [];
    const currency = this.detail.session.currency;
    const rows: ConfirmationSummaryRow[] = [];
    let difference = 0;
    for (const line of this.declarationLines) {
      const expected = Number(this.detail.summary.find((item) => item.code === line.method)?.expectedAmount ?? 0);
      const declared = Number(line.declaredAmount) || 0;
      difference += declared - expected;
      rows.push({
        label: cashPaymentMethodLabel(line.method),
        value: `${formatMoney(declared, currency)} declarado · ${formatMoney(expected, currency)} esperado`
      });
    }
    rows.push({
      label: 'Diferencia total',
      value: difference === 0 ? 'Sin diferencia' : `${difference > 0 ? 'Sobrante' : 'Faltante'} ${formatMoney(Math.abs(difference), currency)}`,
      emphasis: true
    });
    return rows;
  }

  async submitDetail(): Promise<void> {
    if (!this.detail || this.saving || this.confirming || this.declarationUploading) return;
    const missingEvidence = missingCashDeclarationEvidence(this.declarationLines);
    if (missingEvidence) {
      this.modalError = `Adjunta la evidencia requerida para ${cashPaymentMethodLabel(missingEvidence.method)}.`;
      return;
    }
    const direct = this.isOwnerResponsibleDetail;
    this.confirming = true;
    let confirmed = false;
    try {
      confirmed = await this.confirmation.ask({
        title: direct ? 'Cerrar la jornada' : 'Enviar el cierre a revisión',
        message: direct
          ? 'La declaración queda registrada y la jornada cerrada. Después no se edita.'
          : 'La declaración queda registrada y pasa a revisión del Oficial de caja. Después no se edita.',
        summary: this.closureSummary(),
        detail: direct
          ? 'Una diferencia abre un expediente que habrá que explicar.'
          : 'Una diferencia la revisa y decide el Oficial de caja, nunca quien declara.',
        confirmLabel: direct ? 'Cerrar jornada' : 'Enviar a revisión'
      });
    } finally {
      this.confirming = false;
    }
    if (!confirmed || !this.detail) return;
    const sessionId = this.detail.session.id;
    const sessionCode = this.detail.session.sessionCode ?? 'Jornada de caja';
    const currency = this.detail.session.currency;
    this.saving = true;
    this.modalError = '';
    this.cashApi.submitCashSession(this.detail.session.id, {
      declarations: this.declarationLines.map((line) => ({
        method: line.method,
        declaredAmount: Number(line.declaredAmount),
        reference: line.reference || null,
        evidenceUrls: line.evidenceUrls,
        denominationLines: nonZeroDenominationLines(line.denominationLines)
      })),
      observations: this.declarationObservations || null,
      // Misma clave si se reintenta tras perder la respuesta: un solo cierre.
      idempotencyKey: this.keys.keyFor(`cash-submit:${sessionId}`)
    }).pipe(finalize(() => {
      this.saving = false;
      this.overview.notifyViewChange();
    })).subscribe({
      next: (result: CashSessionSubmissionResult) => {
        this.keys.release(`cash-submit:${sessionId}`);
        this.closureResult = closureOutcome({
          result: result ?? {}, sessionCode, currency, now: new Date().toISOString()
        });
        this.toast.success(result?.closedDirectly
          ? 'Jornada cerrada directamente como propietario.'
          : 'Cierre enviado para revisión.');
        this.reloadDetail();
      },
      error: (error) => {
        this.modalError = apiErrorMessage(error, 'No fue posible enviar el cierre.');
      }
    });
  }

  uploadClosureEvidence(
    event: Event,
    line: CashDeclarationLineForm
  ): void {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    if (!this.detail || !file || line.uploading) return;
    line.uploading = true;
    this.modalError = '';
    this.cashApi.uploadCashEvidence(file, {
      cashSessionId: this.detail.session.id,
      purpose: 'CLOSURE',
      method: line.method
    }).pipe(finalize(() => {
      line.uploading = false;
      input.value = '';
      this.overview.notifyViewChange();
    })).subscribe({
      next: (evidence) => {
        line.evidenceUrls = [...line.evidenceUrls, evidence.id];
        this.toast.success('Evidencia validada y protegida correctamente.');
      },
      error: (error) => {
        this.modalError = apiErrorMessage(
          error,
          'No pudimos validar la evidencia. Verifica el archivo.'
        );
      }
    });
  }

  openEvidence(evidenceId: string): void {
    this.cashApi.cashEvidenceContent(evidenceId).pipe(
      finalize(() => this.overview.notifyViewChange())
    ).subscribe({
      next: (file) => {
        this.browserFiles.open(file);
      },
      error: (error) => {
        this.modalError = apiErrorMessage(error, 'No pudimos abrir la evidencia.');
      }
    });
  }

  beginAction(kind: CashActionKind): void {
    this.actionKind = kind;
    this.actionReason = '';
    this.allowDifferenceException = false;
    this.modalError = '';
  }

  executeAction(): void {
    if (!this.detail || !this.actionKind || this.saving) return;
    const id = this.detail.session.id;
    const request = this.actionKind === 'REVERSE_MOVEMENT'
      ? this.cashApi.reverseCashMovement(this.selectedMovementId, this.actionReason)
      : this.actionKind === 'REVIEW'
        ? this.cashApi.reviewCashSession(id, this.actionReason)
      : this.actionKind === 'APPROVE'
        ? this.cashApi.decideCashSession(
          id, 'APPROVE', this.actionReason, this.allowDifferenceException
        )
        : this.actionKind === 'REJECT'
          ? this.cashApi.decideCashSession(id, 'REJECT', this.actionReason)
          : this.actionKind === 'CLOSE'
            ? this.cashApi.closeCashSession(id, this.actionReason)
            : this.cashApi.reopenCashSession(id, this.actionReason);
    this.saving = true;
    request.pipe(finalize(() => {
      this.saving = false;
      this.overview.notifyViewChange();
    })).subscribe({
      next: () => {
        this.toast.success(`${this.actionTitle} completado.`);
        this.actionKind = null;
        this.reloadDetail();
      },
      error: (error) => {
        this.modalError = apiErrorMessage(error, 'No fue posible completar la acción.');
      }
    });
  }

  reloadDetail(): void {
    const id = this.detail?.session.id;
    if (!id) return;
    this.actionKind = null;
    this.overview.loadSessions();
    this.cashApi.cashSessionDetail(id).pipe(
      this.reads.untilExit(),
      finalize(() => this.overview.notifyViewChange())
    ).subscribe({
      next: (detail) => {
        this.detail = detail;
        this.operationSnapshot = detail;
        this.overview.refreshSummaryAfterMutation();
      },
      error: (error) => {
        this.modalError = apiErrorMessage(error, 'No pudimos actualizar la jornada.');
      }
    });
  }
}
