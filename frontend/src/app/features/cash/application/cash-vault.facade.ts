import { inject, Injectable, NgZone } from '@angular/core';
import { IdempotencyKeysService } from '../../../shared/services/idempotency-keys.service';
import { finalize, Subject } from 'rxjs';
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

  readonly viewChanges = new Subject<void>();

  policy: CashCustodyPolicy | null = null;
  vaults: CashVault[] = [];
  custodies: CashOfficerCustody[] = [];
  myCustodyDetail: CashCustodyDetail | null = null;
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
  allowDifferenceException = false;

  get isOwner(): boolean {
    return this.session.session()?.role === 'OWNER';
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

  get pendingToConfirm(): CashFundDeliveryDetail[] {
    const userId = this.session.session()?.user.id;
    return this.pendingDeliveries.filter((delivery) => delivery.cashierUserId === userId);
  }

  get pendingSent(): CashFundDeliveryDetail[] {
    const userId = this.session.session()?.user.id;
    return this.pendingDeliveries.filter((delivery) => delivery.officerUserId === userId);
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
    if (this.canManageVault || this.canOpenCustody) {
      this.cashApi.vaults().pipe(finalize(() => this.notifyViewChange())).subscribe({
        next: (vaults) => { this.vaults = vaults; }
      });
      this.cashApi.custodies().pipe(finalize(() => this.notifyViewChange())).subscribe({
        next: (custodies) => {
          this.custodies = custodies;
          const mine = custodies.find((custody) =>
            ['OPEN', 'REOPENED', 'SUBMITTED', 'UNDER_REVIEW', 'APPROVED'].includes(custody.status));
          if (mine) this.loadCustodyDetail(mine.id);
        }
      });
    }
    this.loadPendingDeliveries();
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
    this.cashApi.custodyDetail(custodyId).pipe(finalize(() => this.notifyViewChange())).subscribe({
      next: (detail) => { this.myCustodyDetail = detail; },
      error: (error) => { this.error = apiErrorMessage(error, 'No pudimos cargar la custodia.'); }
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
      this.custodyOpenDraft.denominationLines =
        denominationEntries(this.denominationsFor(vault.currency));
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
        this.toast.success(`Custodia ${custody.custodyCode} abierta correctamente.`);
        this.load();
      },
      error: (error) => { this.modalError = apiErrorMessage(error, 'No fue posible abrir la custodia.'); }
    });
  }

  openDeliveryDialog(cashier: CashCashierAssignment, deliveryType: 'OPENING' | 'ADDITIONAL'): void {
    this.deliveryDraft = createDeliveryForm(cashier.cashierUserId, cashier.cashRegisterId, deliveryType);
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
        this.confirmDraft.confirmedAmount = detail.amount;
        this.loadDenominations(detail.currency, () => {
          const registered = new Map(
            detail.lines.map((line) => [line.denominationId, line.quantity])
          );
          this.confirmDraft.denominationLines = denominationEntries(
            this.denominationsFor(detail.currency)
          ).map((entry) => ({
            ...entry,
            quantity: registered.get(entry.denominationId) ?? 0
          }));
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

  submitConfirmation(): void {
    if (!this.confirmingDelivery || this.saving) return;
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
          this.toast.error('Las denominaciones declaradas no coinciden. La entrega quedó rechazada; pide al oficial que registre una nueva.');
        } else {
          this.toast.success('Recepción confirmada. La caja ya puede operar.');
        }
        this.load();
      },
      error: (error) => { this.modalError = apiErrorMessage(error, 'No fue posible confirmar la entrega.'); }
    });
  }

  cancelDelivery(delivery: CashFundDeliveryDetail): void {
    if (this.saving) return;
    this.saving = true;
    this.cashApi.cancelDelivery(delivery.id, 'Entrega cancelada por el oficial antes de la confirmación.').pipe(
      finalize(() => { this.saving = false; this.notifyViewChange(); })
    ).subscribe({
      next: () => {
        this.toast.success('Entrega cancelada.');
        this.load();
      },
      error: (error) => { this.error = apiErrorMessage(error, 'No fue posible cancelar la entrega.'); }
    });
  }

  beginCustodyAction(kind: 'SUBMIT' | 'REVIEW' | 'APPROVE' | 'REJECT' | 'CLOSE' | 'REOPEN'): void {
    this.custodyActionKind = kind;
    this.custodyActionReason = '';
    this.custodyDeclaredTotal = this.myCustodyDetail?.available.remainingCash ?? 0;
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
          denominationLines: [],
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
        this.custodyActionKind = null;
        this.toast.success('Acción de custodia completada.');
        this.load();
      },
      error: (error) => { this.modalError = apiErrorMessage(error, 'No fue posible completar la acción de custodia.'); }
    });
  }
}
