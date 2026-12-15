import { inject, Injectable, NgZone } from '@angular/core';
import { IdempotencyKeysService } from '../../../shared/services/idempotency-keys.service';
import { finalize, Subject } from 'rxjs';
import { ConfirmationService } from '../../../core/confirmation.service';
import { REASON_MIN_LENGTH } from '../../../shared/utils/reason';
import { SessionService } from '../../../core/session.service';
import { ToastService } from '../../../core/toast.service';
import { apiErrorMessage } from '../../../shared/utils/ui-error';
import { CashApiService } from '../data-access/cash-api.service';
import type { CashFundDeliveryConfirmationResult } from '../data-access/cash-api.service';
import { CashOverviewFacade } from './cash-overview.facade';
import {
  denominationEntries,
  denominationLinesTotal,
  nonZeroDenominationLines
} from '../domain/cash-page.types';
import type {
  CashCustodyOpenForm,
  CashDenominationEntry,
  CashCustodyPolicyForm,
  CashDeliveryConfirmForm,
  CashDeliveryForm,
  CashVaultDayForm,
  CashVaultFundForm
} from '../domain/cash-page.types';
import type {
  CashCashierAssignment,
  CashCustodyDetail,
  CashCustodyPolicy,
  CashDenomination,
  CashFundDeliveryDetail,
  CashOfficerCustody,
  CashVault,
  CashVaultDayDetail
} from '../models/cash.models';

function createCustodyOpenForm(branchId = '', currency = 'DOP'): CashCustodyOpenForm {
  return { branchId, currency, denominationLines: [] };
}

function createPolicyForm(policy?: CashCustodyPolicy): CashCustodyPolicyForm {
  return {
    officerAllocationPercent: policy ? Number(policy.officerAllocationPercent) : 60,
    reason: ''
  };
}

function createVaultFundForm(branchId = '', currency = 'DOP'): CashVaultFundForm {
  return { branchId, currency, amount: 0, reason: '', denominationLines: [] };
}

function createDeliveryForm(
  cashierUserId = '',
  cashRegisterId = '',
  deliveryType: 'OPENING' | 'ADDITIONAL' = 'OPENING',
  branchId = ''
): CashDeliveryForm {
  return {
    cashierUserId, cashRegisterId, branchId, deliveryType,
    amount: 0, reason: '', denominationLines: []
  };
}

function createConfirmForm(): CashDeliveryConfirmForm {
  return { confirmedAmount: 0, reason: '', denominationLines: [] };
}

@Injectable()
export class CashVaultFacade {
  private readonly cashApi = inject(CashApiService);
  private readonly keys = inject(IdempotencyKeysService);
  private readonly session = inject(SessionService);
  private readonly overview = inject(CashOverviewFacade);
  private readonly zone = inject(NgZone);
  private readonly toast = inject(ToastService);
  private readonly confirmation = inject(ConfirmationService);
  private confirmingCancellation = false;

  readonly viewChanges = new Subject<void>();

  policy: CashCustodyPolicy | null = null;
  vaults: CashVault[] = [];
  custodies: CashOfficerCustody[] = [];
  myCustodyDetail: CashCustodyDetail | null = null;
  private selectedCustodyId: string | null = null;
  private custodyRequest = 0;
  pendingDeliveries: CashFundDeliveryDetail[] = [];
  denominationsByCurrency: Record<string, CashDenomination[]> = {};

  loading = false;
  saving = false;
  error = '';
  modalError = '';

  showOpenCustody = false;
  custodyOpenDraft: CashCustodyOpenForm = createCustodyOpenForm();
  custodyOpenVault: CashVault | null = null;

  showPolicy = false;
  policyDraft: CashCustodyPolicyForm = createPolicyForm();

  showVaultDay = false;
  vaultDayMode: 'OPEN' | 'CLOSE' = 'OPEN';
  vaultDayDraft: CashVaultDayForm = { branchId: '', currency: 'DOP', lines: [], notes: '' };
  vaultDayDetail: CashVaultDayDetail | null = null;

  showVaultFund = false;
  vaultFundDraft: CashVaultFundForm = createVaultFundForm();
  vaultFundMode: 'FUND' | 'WITHDRAW' = 'FUND';

  showDelivery = false;
  deliveryDraft: CashDeliveryForm = createDeliveryForm();
  deliveryCurrency = '';
  deliveryCashierName = '';
  deliveryRegisterName = '';

  confirmingDelivery: CashFundDeliveryDetail | null = null;
  confirmDraft: CashDeliveryConfirmForm = createConfirmForm();

  showCustodyAction = false;
  custodyActionKind: 'SUBMIT' | 'REVIEW' | 'APPROVE' | 'REJECT' | 'CLOSE' | 'REOPEN' | null = null;
  custodyActionReason = '';
  custodyDeclaredTotal = 0;
  custodyCountLines: CashDenominationEntry[] = [];
  allowDifferenceException = false;

  get isOwner(): boolean {
    return this.session.session()?.isTenantOwner === true;
  }

  get canWriteCash(): boolean { return this.session.canWriteModule('cash'); }

  get canManageVault(): boolean {
    return this.canWriteCash
      && (this.isOwner || this.session.hasPermission('cash.vault.manage'));
  }

  get canOpenCustody(): boolean {
    return this.canWriteCash
      && (this.isOwner || this.session.hasPermission('cash.custody.open'));
  }

  get canReviewCustody(): boolean {
    return this.canWriteCash
      && (this.isOwner || this.session.hasPermission('cash.custody.review'));
  }

  get canFund(): boolean {
    return this.canWriteCash
      && (this.isOwner || this.session.hasPermission('cash.sessions.fund'));
  }

  get canReopenCustody(): boolean {
    return this.canWriteCash && (this.isOwner || this.session.hasPermission('cash.custody.reopen'));
  }
  get canApproveCustody(): boolean {
    return this.canWriteCash && (this.isOwner || this.session.hasPermission('cash.custody.approve'));
  }
  get currentUserId(): string { return this.session.session()?.user.id ?? ''; }

  get pendingToConfirm(): CashFundDeliveryDetail[] {
    const userId = this.currentUserId;
    return this.pendingDeliveries.filter(d => d.direction === 'OFFICER_TO_CASHIER'
      ? d.cashierUserId === userId : d.officerUserId === userId);
  }

  get pendingSent(): CashFundDeliveryDetail[] {
    const userId = this.currentUserId;
    return this.pendingDeliveries.filter(d => d.direction === 'OFFICER_TO_CASHIER'
      ? d.officerUserId === userId : d.cashierUserId === userId);
  }

  get deliveryTotal(): number {
    return denominationLinesTotal(this.deliveryDraft.denominationLines);
  }

  get confirmTotal(): number {
    return denominationLinesTotal(this.confirmDraft.denominationLines);
  }

  notifyViewChange(): void {
    this.viewChanges.next();
  }

  load(): void {
    if (this.loading) return;
    this.loading = true;
    this.error = '';
    this.cashApi.custodyPolicy().pipe(finalize(() => {
      this.loading = false;
      this.notifyViewChange();
    })).subscribe({
      next: (policy) => { this.policy = policy; },
      error: (error) => { this.error = apiErrorMessage(error, 'No pudimos cargar la política de custodia.'); }
    });
    if (this.canManageVault || this.canOpenCustody || this.canReviewCustody) {
      this.cashApi.vaults().pipe(finalize(() => this.notifyViewChange())).subscribe({
        next: (vaults) => { this.vaults = vaults; }
      });
      this.cashApi.custodies().pipe(finalize(() => this.notifyViewChange())).subscribe({
        next: (custodies) => {
          this.custodies = custodies;
          const unfinished = custodies.filter(c => !['CLOSED', 'CANCELLED'].includes(c.status));
          const selected = custodies.find(c => c.id === this.selectedCustodyId)
            ?? unfinished.find(c => c.id === this.myCustodyDetail?.custody.id)
            ?? unfinished.find(c => c.officerUserId === this.currentUserId) ?? unfinished[0];
          if (selected) this.loadCustodyDetail(selected.id);
          else this.myCustodyDetail = null;
        }
      });
    }
    this.loadPendingDeliveries();
    if (this.canFund || this.canReviewCustody) this.overview.loadCashiers();
    const orgCurrency = this.session.session()?.organization.currency;
    if (orgCurrency) this.loadDenominations(orgCurrency, () => undefined);
  }

  loadPendingDeliveries(): void {
    this.cashApi.fundDeliveries({ status: 'PENDING_CONFIRMATION' }).pipe(
      finalize(() => this.notifyViewChange())
    ).subscribe({
      next: (deliveries) => { this.pendingDeliveries = deliveries as unknown as CashFundDeliveryDetail[]; }
    });
  }

  loadCustodyDetail(custodyId: string): void {
    if (this.myCustodyDetail?.custody.id !== custodyId) this.myCustodyDetail = null;
    this.selectedCustodyId = custodyId;
    const request = ++this.custodyRequest;
    this.cashApi.custodyDetail(custodyId).pipe(finalize(() => this.notifyViewChange())).subscribe({
      next: (detail) => { if (request === this.custodyRequest) this.myCustodyDetail = detail; },
      error: (error) => {
        if (request === this.custodyRequest) this.error = apiErrorMessage(error, 'No pudimos cargar la custodia.');
      }
    });
  }

  denominationsFor(currency: string): CashDenomination[] {
    return this.denominationsByCurrency[currency] ?? [];
  }

  private loadDenominations(currency: string, onLoaded: () => void): void {
    if (this.denominationsByCurrency[currency]) {
      onLoaded();
      return;
    }
    this.zone.run(() => {
      this.cashApi.cashDenominations(currency).subscribe({
        next: (denominations) => {
          this.denominationsByCurrency[currency] = denominations;
          onLoaded();
          this.notifyViewChange();
        }
      });
    });
  }

  openPolicyDialog(): void {
    this.policyDraft = createPolicyForm(this.policy ?? undefined);
    this.modalError = '';
    this.showPolicy = true;
  }

  savePolicy(): void {
    if (this.saving) return;
    this.saving = true;
    this.cashApi.updateCustodyPolicy({
      officerAllocationPercent: Number(this.policyDraft.officerAllocationPercent),
      reason: this.policyDraft.reason
    }).pipe(finalize(() => { this.saving = false; this.notifyViewChange(); })).subscribe({
      next: () => {
        this.showPolicy = false;
        this.toast.success('Política de custodia actualizada.');
        this.load();
      },
      error: (error) => { this.modalError = apiErrorMessage(error, 'No fue posible actualizar la política.'); }
    });
  }

  /**
   * Abre el conteo del día de la bóveda.
   *
   * Se pide el detalle al servidor para saber qué denominaciones hay que
   * contar. Solo eso: las cantidades esperadas no viajan, porque un conteo a
   * ciegas en el que se ve el resultado no comprueba nada.
   */
  openVaultDayDialog(vault: CashVault, mode: 'OPEN' | 'CLOSE'): void {
    this.vaultDayMode = mode;
    this.modalError = '';
    this.vaultDayDetail = null;
    this.vaultDayDraft = {
      branchId: vault.branchId, currency: vault.currency, lines: [], notes: ''
    };
    this.showVaultDay = true;
    this.cashApi.cashVaultDay(vault.id).pipe(
      finalize(() => this.notifyViewChange())
    ).subscribe({
      next: (detail) => {
        this.vaultDayDetail = detail;
        this.vaultDayDraft.lines = detail.denominations.map((denomination) => ({
          denominationId: denomination.denominationId,
          faceValue: denomination.faceValue,
          kind: denomination.kind,
          declaredQuantity: 0
        }));
      },
      error: (error) => {
        this.modalError = apiErrorMessage(error, 'No pudimos cargar la bóveda.');
      }
    });
  }

  saveVaultDay(): void {
    if (this.saving) return;
    this.saving = true;
    // Misma clave mientras dure este intento: reintentar tras perder la
    // respuesta no repite la operación. Se libera al confirmar.
    const vaultDayScope = `vault-day:${this.vaultDayMode}:${this.vaultDayDraft.branchId}:${this.vaultDayDraft.currency}`;
    const body = {
      branchId: this.vaultDayDraft.branchId,
      currency: this.vaultDayDraft.currency,
      lines: this.vaultDayDraft.lines.map((line: CashVaultDayForm['lines'][number]) => ({
        denominationId: line.denominationId,
        declaredQuantity: Number(line.declaredQuantity) || 0
      })),
      notes: this.vaultDayDraft.notes,
      idempotencyKey: this.keys.keyFor(vaultDayScope)
    };
    const request = this.vaultDayMode === 'OPEN'
      ? this.cashApi.openCashVaultDay(body)
      : this.cashApi.closeCashVaultDay(body);
    request.pipe(finalize(() => { this.saving = false; this.notifyViewChange(); })).subscribe({
      next: (result) => {
        this.keys.release(vaultDayScope);
        this.showVaultDay = false;
        if (result.balanced) {
          this.toast.success(this.vaultDayMode === 'OPEN'
            ? 'Día de bóveda abierto: el conteo cuadra.'
            : 'Día de bóveda cerrado: el conteo cuadra.');
        } else {
          // Un descuadre no es un error de la operación: queda registrado con
          // su expediente y hay que decirlo sin disfrazarlo de fallo.
          this.toast.success(
            'Conteo registrado con diferencia. Queda su expediente abierto '
              + 'para explicarla y resolverla.'
          );
        }
        this.load();
      },
      error: (error) => {
        this.modalError = apiErrorMessage(
          error, 'No fue posible registrar el conteo de la bóveda.'
        );
      }
    });
  }

  openVaultFundDialog(vault: CashVault, mode: 'FUND' | 'WITHDRAW'): void {
    this.vaultFundDraft = createVaultFundForm(vault.branchId, vault.currency);
    this.vaultFundMode = mode;
    this.modalError = '';
    this.showVaultFund = true;
    this.loadDenominations(vault.currency, () => {
      this.vaultFundDraft.denominationLines =
        denominationEntries(this.denominationsFor(vault.currency));
      this.notifyViewChange();
    });
  }

  openVaultFundBootstrap(): void {
    const branchId = this.overview.branchContext?.branchId
      ?? this.overview.branchContext?.branches[0]?.id
      ?? '';
    const currency = this.session.session()?.organization.currency ?? 'DOP';
    this.vaultFundDraft = createVaultFundForm(branchId, currency);
    this.vaultFundMode = 'FUND';
    this.modalError = '';
    this.showVaultFund = true;
    this.loadDenominations(currency, () => {
      this.vaultFundDraft.denominationLines =
        denominationEntries(this.denominationsFor(currency));
      this.notifyViewChange();
    });
  }

  saveVaultFund(): void {
    if (this.saving) return;
    this.saving = true;
    const vaultFundScope = `vault-fund:${this.vaultFundMode}:${this.vaultFundDraft.branchId}:${this.vaultFundDraft.currency}`;
    const body = {
      branchId: this.vaultFundDraft.branchId,
      currency: this.vaultFundDraft.currency,
      amount: Number(this.vaultFundDraft.amount),
      reason: this.vaultFundDraft.reason,
      // El monto viaja porque es lo que la persona quiso hacer; el servidor lo
      // contrasta contra la suma de estos billetes y rechaza si no coinciden.
      lines: nonZeroDenominationLines(this.vaultFundDraft.denominationLines),
      idempotencyKey: this.keys.keyFor(vaultFundScope)
    };
    const request = this.vaultFundMode === 'FUND'
      ? this.cashApi.fundVault(body)
      : this.cashApi.withdrawVault(body);
    request.pipe(finalize(() => { this.saving = false; this.notifyViewChange(); })).subscribe({
      next: () => {
        this.keys.release(vaultFundScope);
        this.showVaultFund = false;
        this.toast.success(this.vaultFundMode === 'FUND' ? 'Bóveda fondeada correctamente.' : 'Retiro de bóveda registrado.');
        this.load();
      },
      error: (error) => { this.modalError = apiErrorMessage(error, 'No fue posible registrar el movimiento de bóveda.'); }
    });
  }

  openCustodyDialog(vault: CashVault): void {
    this.custodyOpenDraft = createCustodyOpenForm(vault.branchId, vault.currency);
    this.custodyOpenVault = vault;
    this.modalError = '';
    this.showOpenCustody = true;
    this.loadDenominations(vault.currency, () => {
      this.custodyOpenDraft = {
        ...this.custodyOpenDraft,
        denominationLines: denominationEntries(this.denominationsFor(vault.currency))
      };
      this.notifyViewChange();
    });
  }

  saveOpenCustody(): void {
    if (this.saving) return;
    this.saving = true;
    const custodyScope = `custody-open:${this.custodyOpenDraft.branchId}:${this.custodyOpenDraft.currency}`;
    this.cashApi.openCustody({
      branchId: this.custodyOpenDraft.branchId,
      currency: this.custodyOpenDraft.currency,
      lines: nonZeroDenominationLines(this.custodyOpenDraft.denominationLines),
      idempotencyKey: this.keys.keyFor(custodyScope)
    }).pipe(finalize(() => { this.saving = false; this.notifyViewChange(); })).subscribe({
      next: (custody) => {
        this.keys.release(custodyScope);
        this.showOpenCustody = false;
        this.selectedCustodyId = custody.id;
        this.toast.success(`Custodia ${custody.custodyCode} abierta correctamente.`);
        this.load();
      },
      error: (error) => { this.modalError = apiErrorMessage(error, 'No fue posible abrir la custodia.'); }
    });
  }

  openDeliveryDialog(cashier: CashCashierAssignment, deliveryType: 'OPENING' | 'ADDITIONAL'): void {
    this.deliveryDraft = createDeliveryForm(cashier.cashierUserId, cashier.cashRegisterId, deliveryType);
    this.deliveryDraft.reason = deliveryType === 'OPENING' ? 'Fondo inicial de apertura de caja' : '';
    this.deliveryCurrency = cashier.currency;
    this.deliveryCashierName = cashier.cashierName;
    this.deliveryRegisterName = cashier.cashRegisterName;
    this.modalError = '';
    this.showDelivery = true;
    this.loadDenominations(cashier.currency, () => {
      this.deliveryDraft.denominationLines = denominationEntries(this.denominationsFor(cashier.currency));
    });
  }

  saveDelivery(): void {
    if (this.saving) return;
    this.syncDeliveryAmount();
    const lines = nonZeroDenominationLines(this.deliveryDraft.denominationLines);
    if (!lines.length) {
      this.modalError = 'Indica al menos una denominación con cantidad mayor a cero.';
      return;
    }
    if (this.deliveryTotal !== Number(this.deliveryDraft.amount)) {
      this.modalError = 'La suma de las denominaciones no coincide con el monto total.';
      return;
    }
    this.saving = true;
    const deliveryScope = `delivery:${this.deliveryDraft.deliveryType}:${this.deliveryDraft.cashierUserId}:${this.deliveryDraft.cashRegisterId}`;
    this.cashApi.registerDelivery({
      cashierUserId: this.deliveryDraft.cashierUserId,
      cashRegisterId: this.deliveryDraft.cashRegisterId,
      deliveryType: this.deliveryDraft.deliveryType,
      amount: Number(this.deliveryDraft.amount),
      reason: this.deliveryDraft.reason,
      lines,
      idempotencyKey: this.keys.keyFor(deliveryScope)
    }).pipe(finalize(() => { this.saving = false; this.notifyViewChange(); })).subscribe({
      next: (delivery) => {
        this.keys.release(deliveryScope);
        this.showDelivery = false;
        this.toast.success(`Entrega ${delivery.deliveryCode} registrada. Pendiente de confirmación del cajero.`);
        this.load();
      },
      error: (error) => { this.modalError = apiErrorMessage(error, 'No fue posible registrar la entrega.'); }
    });
  }

  syncDeliveryAmount(): void {
    this.deliveryDraft.amount = this.deliveryTotal;
  }

  beginConfirmDelivery(delivery: CashFundDeliveryDetail): void {
    if (this.saving) return;
    this.saving = true;
    this.modalError = '';
    this.cashApi.deliveryDetail(delivery.id).pipe(finalize(() => {
      this.saving = false;
      this.notifyViewChange();
    })).subscribe({
      next: (detail) => {
        this.confirmingDelivery = detail;
        this.confirmDraft = createConfirmForm();
        this.loadDenominations(detail.currency, () => {
          this.confirmDraft = {
            ...this.confirmDraft,
            denominationLines: denominationEntries(this.denominationsFor(detail.currency))
          };
        });
      },
      error: (error) => {
        this.error = apiErrorMessage(
          error,
          'No fue posible cargar el detalle del fondo entregado.'
        );
      }
    });
  }

  cancelConfirmDelivery(): void {
    this.confirmingDelivery = null;
    this.modalError = '';
  }

  syncConfirmAmount(): void {
    this.confirmDraft.confirmedAmount = this.confirmTotal;
  }

  submitConfirmation(onComplete?: () => void): void {
    if (!this.confirmingDelivery || this.saving) return;
    this.syncConfirmAmount();
    const lines = nonZeroDenominationLines(this.confirmDraft.denominationLines);
    if (!lines.length) {
      this.modalError = 'Cuenta e indica al menos una denominación recibida.';
      return;
    }
    this.saving = true;
    this.cashApi.confirmDelivery(this.confirmingDelivery.id, {
      confirmedAmount: Number(this.confirmDraft.confirmedAmount),
      lines,
      reason: this.confirmDraft.reason || undefined
    }).pipe(finalize(() => { this.saving = false; this.notifyViewChange(); })).subscribe({
      next: (result: CashFundDeliveryConfirmationResult) => {
        this.confirmingDelivery = null;
        if (result?.matched === false) {
          this.toast.error('El recuento no coincide. La entrega quedó rechazada; quien entrega debe verificar y registrar una nueva.');
        } else {
          this.toast.success(this.confirmDraft.confirmedAmount > 0 ? 'Recepción confirmada. El efectivo quedó registrado en la custodia de destino.' : 'Recepción confirmada.');
        }
        this.load();
        onComplete?.();
      },
      error: (error) => { this.modalError = apiErrorMessage(error, 'No fue posible confirmar la entrega.'); }
    });
  }

  async cancelDelivery(delivery: Pick<CashFundDeliveryDetail, 'id'>, onComplete?: () => void): Promise<void> {
    if (this.saving || this.confirmingCancellation) return;
    this.confirmingCancellation = true;
    let reason: string | null;
    try {
      reason = await this.confirmation.askReason({
        title: 'Cancelar entrega pendiente',
        message: 'Solo cancela si el efectivo aún no cambió de manos. Se conservará el historial.',
        confirmLabel: 'Cancelar entrega', cancelLabel: 'Volver', tone: 'danger',
        reason: { label: 'Motivo de cancelación', minLength: REASON_MIN_LENGTH, maxLength: 1000 }
      });
    } finally { this.confirmingCancellation = false; }
    if (!reason || this.saving) return;
    this.saving = true;
    this.cashApi.cancelDelivery(delivery.id, reason).pipe(
      finalize(() => { this.saving = false; this.notifyViewChange(); })
    ).subscribe({
      next: () => {
        this.toast.success('Entrega cancelada. Puedes registrar el recuento correcto.');
        this.load();
        onComplete?.();
      },
      error: (error) => { this.toast.error(apiErrorMessage(error, 'No fue posible cancelar la entrega.')); }
    });
  }

  beginCustodyAction(kind: 'SUBMIT' | 'REVIEW' | 'APPROVE' | 'REJECT' | 'CLOSE' | 'REOPEN'): void {
    this.custodyActionKind = kind;
    this.custodyActionReason = '';
    const closure = this.myCustodyDetail?.closures[0];
    this.custodyDeclaredTotal = kind === 'SUBMIT' ? 0 : (closure?.declaredTotal ?? 0);
    this.custodyCountLines = [];
    if (kind === 'SUBMIT' && this.myCustodyDetail) {
      this.loadDenominations(this.myCustodyDetail.custody.currency, () => {
        if (this.myCustodyDetail) this.custodyCountLines = denominationEntries(this.denominationsFor(this.myCustodyDetail.custody.currency));
      });
    }
    this.allowDifferenceException = false;
    this.modalError = '';
    this.showCustodyAction = true;
  }

  executeCustodyAction(): void {
    const custodyId = this.myCustodyDetail?.custody.id;
    if (!custodyId || !this.custodyActionKind || this.saving) return;
    this.saving = true;
    const request = this.custodyActionKind === 'SUBMIT'
      ? this.cashApi.submitCustody(custodyId, {
          declaredTotal: Number(this.custodyDeclaredTotal),
          denominationLines: nonZeroDenominationLines(this.custodyCountLines),
          observations: this.custodyActionReason || ''
        })
      : this.custodyActionKind === 'REVIEW'
        ? this.cashApi.reviewCustody(custodyId, this.custodyActionReason)
      : this.custodyActionKind === 'APPROVE'
        ? this.cashApi.decideCustody(custodyId, 'APPROVE', this.custodyActionReason, this.allowDifferenceException)
        : this.custodyActionKind === 'REJECT'
          ? this.cashApi.decideCustody(custodyId, 'REJECT', this.custodyActionReason)
          : this.custodyActionKind === 'CLOSE'
            ? this.cashApi.closeCustody(custodyId, this.custodyActionReason)
            : this.cashApi.reopenCustody(custodyId, this.custodyActionReason);
    request.pipe(finalize(() => { this.saving = false; this.notifyViewChange(); })).subscribe({
      next: () => {
        this.showCustodyAction = false;
        if (this.custodyActionKind === 'CLOSE') { this.selectedCustodyId = null; this.myCustodyDetail = null; }
        this.custodyActionKind = null;
        this.toast.success('Acción de custodia completada.');
        this.load();
      },
      error: (error) => { this.modalError = apiErrorMessage(error, 'No fue posible completar la acción de custodia.'); }
    });
  }
}
