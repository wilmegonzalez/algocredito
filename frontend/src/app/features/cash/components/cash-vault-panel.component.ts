import { StatusBadgeComponent } from '../../../shared/ui/status-badge.component';
import { CommonModule } from '@angular/common';
import { Component, EventEmitter, Input, Output } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { LucideBanknote as Banknote, LucideLandmark as Landmark, LucideVault as Vault } from '@lucide/angular';
import { IconComponent } from '../../../shared/ui/icon.component';
import { cashMoney } from '../domain/cash-page.logic';
import type {
  CashCustodyDetail,
  CashCashierAssignment,
  CashCustodyPolicy,
  CashFundDeliveryDetail,
  CashOfficerCustody,
  CashVault
} from '../models/cash.models';

@Component({
  selector: 'app-cash-vault-panel',
  standalone: true,
  imports: [StatusBadgeComponent,  CommonModule, FormsModule, IconComponent],
  templateUrl: './cash-vault-panel.component.html',
  styleUrl: './cash-vault-panel.component.scss'
})
export class CashVaultPanelComponent {
  @Input() policy: CashCustodyPolicy | null = null;
  @Input() vaults: readonly CashVault[] = [];
  @Input() custodies: readonly CashOfficerCustody[] = [];
  @Input() myCustodyDetail: CashCustodyDetail | null = null;
  @Input() pendingSent: readonly CashFundDeliveryDetail[] = [];
  @Input() pendingToConfirm: readonly CashFundDeliveryDetail[] = [];
  @Input({ required: true }) canManageVault = false;
  @Input({ required: true }) canOpenCustody = false;
  @Input({ required: true }) canFund = false;
  @Input({ required: true }) saving = false;

  @Input() cashiers: readonly CashCashierAssignment[] = [];
  @Input() operationalDate = '';
  @Input() isOwner = false;
  @Output() readonly fundRequested = new EventEmitter<{ assignment: CashCashierAssignment; deliveryType: 'OPENING' | 'ADDITIONAL' }>();
  get custodyCashiers(): readonly CashCashierAssignment[] {
    const c = this.myCustodyDetail?.custody;
    if (!c || !this.operationalDate) return [];
    return this.cashiers.filter(a => a.status === 'ACTIVE' && a.operationallyEligible !== false && a.cashRegisterStatus === 'ACTIVE'
      && a.branchId === c.branchId && a.vaultId === c.vaultId && a.currency === c.currency
      && a.effectiveFrom.slice(0,10) <= this.operationalDate
      && (!a.effectiveUntil || a.effectiveUntil.slice(0,10) >= this.operationalDate));
  }
  canFundAssignment(a: CashCashierAssignment): boolean {
    const c = this.myCustodyDetail?.custody;
    return this.canFund && !!c && c.officerUserId === this.currentUserId
      && ['OPEN','REOPENED'].includes(c.status) && c.operationalDate === this.operationalDate
      && (!a.latestSession || ['OPEN','REOPENED','CLOSED','CANCELLED'].includes(a.latestSession.status));
  }
  fundKind(a: CashCashierAssignment): 'OPENING' | 'ADDITIONAL' {
    return ['OPEN','REOPENED'].includes(a.latestSession?.status ?? '') ? 'ADDITIONAL' : 'OPENING';
  }
  @Input() canReviewCustody = false;
  @Input() canCancelReturn = false;
  @Input() canApproveCustody = false;
  @Input() canReopenCustody = false;
  @Input() currentUserId = '';
  @Output() readonly custodySelected = new EventEmitter<string>();
  @Output() readonly sessionSelected = new EventEmitter<string>();
  get unfinishedCustodies(): readonly CashOfficerCustody[] {
    return this.custodies.filter(c => !['CLOSED', 'CANCELLED'].includes(c.status));
  }
  get selectableCustodies(): readonly CashOfficerCustody[] {
    const current = this.myCustodyDetail?.custody;
    return current && !this.unfinishedCustodies.some(c => c.id === current.id)
      ? [current, ...this.unfinishedCustodies] : this.unfinishedCustodies;
  }
  get custodyBlocked(): boolean {
    const b = this.myCustodyDetail?.blockers;
    return !!b && !!(b.openSessions || b.pendingDeliveries || b.pendingTransfers);
  }
  canOpenFor(vault: CashVault): boolean {
    return this.canOpenCustody && vault.canOpenCustodyForActor !== false && this.canStartNewCashWork(vault) && !vault.activeCustodyId
      && !this.unfinishedCustodies.some(c => c.vaultId === vault.id);
  }
  @Output() readonly policyEditRequested = new EventEmitter<void>();
  @Output() readonly vaultFundRequested = new EventEmitter<{ vault: CashVault; mode: 'FUND' | 'WITHDRAW' }>();
  @Output() readonly vaultDayRequested = new EventEmitter<{ vault: CashVault; mode: 'OPEN' | 'CLOSE' }>();
  @Output() readonly vaultBootstrapRequested = new EventEmitter<void>();
  @Output() readonly openCustodyRequested = new EventEmitter<CashVault>();
  @Output() readonly custodyActionRequested = new EventEmitter<'SUBMIT' | 'REVIEW' | 'APPROVE' | 'REJECT' | 'CLOSE' | 'REOPEN'>();
  @Output() readonly confirmDeliveryRequested = new EventEmitter<CashFundDeliveryDetail>();
  @Output() readonly cancelDeliveryRequested = new EventEmitter<CashFundDeliveryDetail>();

  canStartNewCashWork(vault: CashVault): boolean {
    return (!vault.dayStatus || vault.dayStatus === 'OPEN')
      && (!vault.dayDate || !this.operationalDate || vault.dayDate === this.operationalDate);
  }
  vaultBlocked(vault: CashVault): boolean {
    return !!vault.closingBlockers && Object.values(vault.closingBlockers).some(n => n > 0);
  }
  readonly icons = { Vault, Banknote, Landmark };
  readonly money = cashMoney;
}
