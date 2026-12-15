import { AccessibleDialogDirective } from '../../../shared/ui/accessible-dialog.directive';
import { CashApiService } from '../data-access/cash-api.service';
import { forkJoin, Subscription } from 'rxjs';
import { CommonModule } from '@angular/common';
import { REASON_MIN_LENGTH } from '../../../shared/utils/reason';
import { ChangeDetectorRef, Component, EventEmitter, Input, Output, inject, OnInit, OnDestroy } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { LucideX as X } from '@lucide/angular';
import { IconComponent } from '../../../shared/ui/icon.component';
import {
  CASH_TRANSFER_TYPES,
  cashTransferTypeLabel
} from '../domain/cash-page.logic';
import type { CashTransferRequestForm } from '../domain/cash-page.types';
import type { BranchContextResponse } from '../../organization/models/organization.models';
import type { CashRegister, CashCashierAssignment, CashOfficerAssignment } from '../models/cash.models';

/**
 * Paso 1 del circuito: solicitud. El backend resuelve bóvedas, moneda y quién
 * puede participar; aquí solo se prepara el hecho.
 */
@Component({
  selector: 'app-cash-transfer-dialog',
  standalone: true,
  imports: [AccessibleDialogDirective, CommonModule, FormsModule, IconComponent],
  templateUrl: './cash-transfer-dialog.component.html',
  styleUrls: ['./cash-form-dialogs.scss']
})
export class CashTransferDialogComponent implements OnInit, OnDestroy {
  @Input({ required: true }) draft!: CashTransferRequestForm;
  @Input({ required: true }) branchContext: BranchContextResponse | null = null;
  @Input({ required: true }) registers: readonly CashRegister[] = [];
  @Input({ required: true }) canAuthorizeExtraordinary = false;
  @Input({ required: true }) saving = false;
  @Input() error = '';
  @Input() currentUserId = '';
  @Input() operationalDate = '';
  @Input() isOwner = false;
  private readonly api = inject(CashApiService);
  private readonly cdr = inject(ChangeDetectorRef);
  private request?: Subscription;
  cashiers: CashCashierAssignment[] = [];
  officers: CashOfficerAssignment[] = [];
  loadingParticipants = false;
  participantsError = '';

  ngOnInit(): void { this.loadParticipants(); }
  ngOnDestroy(): void { this.request?.unsubscribe(); }

  private loadParticipants(): void {
    this.request?.unsubscribe();
    this.cashiers = [];
    this.officers = [];
    this.participantsError = '';
    this.loadingParticipants = false;
    if (!this.draft.recoverySessionId) {
      this.draft.senderUserId = '';
      this.draft.cashRegisterId = '';
    }
    this.draft.receiverUserId = '';
    if (!this.draft.sourceBranchId || (!this.needsSender && !this.needsReceiver)) return;
    this.loadingParticipants = true;
    const filters = { branchId: this.draft.sourceBranchId, status: 'ACTIVE' };
    this.request = forkJoin({ cashiers: this.api.cashiers(filters), officers: this.api.officers(filters) }).subscribe({
      next: ({cashiers, officers}) => {
        this.loadingParticipants = false;
        const date = this.operationalDate;
        const valid = (a: {status: string; effectiveFrom: string; effectiveUntil: string | null; branchId: string; operationallyEligible?: boolean}) =>
          a.status === 'ACTIVE' && a.operationallyEligible !== false && a.branchId === this.draft.sourceBranchId
          && !!date && a.effectiveFrom.slice(0,10) <= date && (!a.effectiveUntil || a.effectiveUntil.slice(0,10) >= date);
        const validOfficers = officers.filter(valid);
        const mine = !this.isOwner ? officers.filter(a => a.officerUserId === this.currentUserId
          && a.branchId === this.draft.sourceBranchId && a.status === 'ACTIVE') : [];
        this.officers = mine.length ? validOfficers.filter(a => a.officerUserId === this.currentUserId) : validOfficers;
        this.cashiers = cashiers.filter(a => valid(a) && a.cashRegisterStatus === 'ACTIVE'
          && (!mine.length || this.officers.some(o => o.vaultId === a.vaultId)));
        if (this.draft.transferType === 'CASHIER_TO_OFFICER' && this.receiverOptions.length === 1) {
          this.draft.receiverUserId = this.receiverOptions[0].id;
        }
        if (!this.draft.recoverySessionId && this.senderOptions.length === 1) this.draft.senderUserId = this.senderOptions[0].id;
        if (this.receiverOptions.length === 1) this.draft.receiverUserId = this.receiverOptions[0].id;
        this.syncRegister();
        this.cdr.markForCheck();
      },
      error: () => {
        this.loadingParticipants = false;
        this.participantsError = 'No se pudieron consultar las asignaciones operativas. Cierra y vuelve a abrir la transferencia.';
        this.cdr.markForCheck();
      }
    });
  }

  private get eligibleCashiers() {
    const statuses = this.draft.transferType === 'CASHIER_TO_OFFICER'
      ? ['OPEN','REOPENED','SUBMITTED','UNDER_REVIEW','APPROVED']
      : this.draft.transferType === 'OFFICER_TO_CASHIER' ? ['OPEN','REOPENED'] : null;
    if (!statuses) return this.cashiers;
    const officerId = this.draft.transferType === 'CASHIER_TO_OFFICER'
      ? this.draft.receiverUserId : this.draft.senderUserId;
    const custodians = this.officers.filter(o => ['OPEN','REOPENED'].includes(o.custodyStatus ?? '')
      && (!officerId || o.officerUserId === officerId));
    if (!officerId && custodians.length !== 1) return [];
    return this.cashiers.filter(a => statuses.includes(a.latestSession?.status ?? '')
      && (this.draft.transferType === 'CASHIER_TO_OFFICER'
        || !a.latestSession?.operationalDate || a.latestSession.operationalDate === this.operationalDate)
      && custodians.some(o => o.vaultId === a.vaultId));
  }
  private people(kind: 'CASHIER' | 'OFFICER' | 'BOTH') {
    const cashiers = kind !== 'OFFICER' ? this.eligibleCashiers.map(a => ({ id: a.cashierUserId, name: a.cashierName + ' · ' + a.cashRegisterName })) : [];
    const officers = kind !== 'CASHIER' ? this.officers
      .filter(a => kind === 'BOTH' || ['OPEN','REOPENED'].includes(a.custodyStatus ?? ''))
      .map(a => ({ id: a.officerUserId, name: a.officerName + ' · Oficial' })) : [];
    return [...new Map([...cashiers, ...officers].map(p => [p.id, p])).values()];
  }
  get senderOptions() { return this.people(this.draft.transferType === 'CASHIER_TO_OFFICER' ? 'CASHIER' : this.draft.transferType === 'EXTRAORDINARY' ? 'BOTH' : 'OFFICER'); }
  get receiverOptions() { return this.people(this.draft.transferType === 'OFFICER_TO_CASHIER' ? 'CASHIER' : this.draft.transferType === 'EXTRAORDINARY' ? 'BOTH' : 'OFFICER'); }
  get eligibleRegisters() {
    const userId = this.draft.transferType === 'CASHIER_TO_OFFICER' ? this.draft.senderUserId : this.draft.receiverUserId;
    return this.eligibleCashiers.filter(a => a.cashierUserId === userId);
  }
  syncRegister(): void {
    if (this.draft.recoverySessionId) return;
    if (this.needsRegister) {
      const field = this.draft.transferType === 'CASHIER_TO_OFFICER' ? 'senderUserId' : 'receiverUserId';
      if (!this.eligibleCashiers.some(a => a.cashierUserId === this.draft[field])) {
        const eligible = this.eligibleCashiers;
        this.draft[field] = eligible.length === 1 ? eligible[0].cashierUserId : '';
      }
    }
    const list = this.eligibleRegisters;
    this.draft.cashRegisterId = list.length === 1 ? list[0].cashRegisterId : '';
  }

  @Output() readonly dismissed = new EventEmitter<void>();
  @Output() readonly submitted = new EventEmitter<void>();

  readonly icons = { X };
  get transferTypes() { return CASH_TRANSFER_TYPES.filter(t => t !== 'EXTRAORDINARY' || this.canAuthorizeExtraordinary); }

  typeLabel(type: string): string {
    return cashTransferTypeLabel(type);
  }

  get needsSender(): boolean {
    return ['OFFICER_TO_CASHIER', 'CASHIER_TO_OFFICER', 'OFFICER_TO_VAULT', 'EXTRAORDINARY']
      .includes(this.draft.transferType);
  }

  get needsReceiver(): boolean {
    return ['VAULT_TO_OFFICER', 'OFFICER_TO_CASHIER', 'CASHIER_TO_OFFICER', 'EXTRAORDINARY']
      .includes(this.draft.transferType);
  }

  get needsRegister(): boolean {
    return ['OFFICER_TO_CASHIER', 'CASHIER_TO_OFFICER']
      .includes(this.draft.transferType);
  }

  get isBranchToBranch(): boolean {
    return this.draft.transferType === 'VAULT_TO_VAULT';
  }

  onTypeChange(): void {
    if (!this.isBranchToBranch) this.draft.destinationBranchId = this.draft.sourceBranchId;
    this.draft.isExtraordinary = this.draft.transferType === 'EXTRAORDINARY';
    if (!this.draft.isExtraordinary) this.draft.extraordinaryReason = '';
    this.loadParticipants();
  }

  onSourceBranchChange(): void {
    if (!this.isBranchToBranch) this.draft.destinationBranchId = this.draft.sourceBranchId;
    this.loadParticipants();
  }

  get validationError(): string {
    if (!this.draft.sourceBranchId) return 'Selecciona la sucursal de origen.';
    if (!this.draft.destinationBranchId) return 'Selecciona la sucursal de destino.';
    if (this.isBranchToBranch
      && this.draft.sourceBranchId === this.draft.destinationBranchId) {
      return 'Un traslado entre bóvedas exige sucursales distintas.';
    }
    if (this.loadingParticipants) return 'Cargando personal de caja…';
    if (this.participantsError) return this.participantsError;
    if (this.draft.transferType !== 'EXTRAORDINARY' && this.draft.transferType !== 'VAULT_TO_VAULT'
      && !this.officers.some(a => ['OPEN','REOPENED'].includes(a.custodyStatus ?? ''))) {
      return 'No hay un oficial asignado con custodia abierta en esta sucursal. Revisa su custodia antes de transferir.';
    }
    if (this.needsSender && !this.senderOptions.some(p => p.id === this.draft.senderUserId)) {
      return 'Indica quién entrega el efectivo.';
    }
    if (this.needsReceiver && !this.receiverOptions.some(p => p.id === this.draft.receiverUserId)) {
      return 'Indica quién recibe el efectivo.';
    }
    if (this.needsRegister && !this.eligibleRegisters.some(a => a.cashRegisterId === this.draft.cashRegisterId)) {
      return 'Indica la caja involucrada.';
    }
    if (!(this.draft.amount > 0)) return 'Indica un monto mayor que cero.';
    if (this.draft.reason.trim().length < REASON_MIN_LENGTH) {
      return `Explica el motivo con al menos ${REASON_MIN_LENGTH} caracteres.`;
    }
    if (this.draft.isExtraordinary
      && this.draft.extraordinaryReason.trim().length < REASON_MIN_LENGTH) {
      return 'Explica por qué esta transferencia es extraordinaria.';
    }
    if (this.draft.isExtraordinary && !this.canAuthorizeExtraordinary) {
      return 'No tienes permiso para autorizar una transferencia extraordinaria.';
    }
    return '';
  }

  get canSubmit(): boolean {
    return !this.saving && !this.validationError;
  }
}
