import { StatusBadgeComponent } from '../../../shared/ui/status-badge.component';
import { CommonModule } from '@angular/common';
import { Component, EventEmitter, Input, Output } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { LucideBanknote as Banknote, LucideLandmark as Landmark, LucideVault as Vault } from '@lucide/angular';
import { IconComponent } from '../../../shared/ui/icon.component';
import { cashMoney } from '../domain/cash-page.logic';
import type {
  CashCustodyDetail,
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

  @Output() readonly policyEditRequested = new EventEmitter<void>();
  @Output() readonly vaultFundRequested = new EventEmitter<{ vault: CashVault; mode: 'FUND' | 'WITHDRAW' }>();
  @Output() readonly vaultDayRequested = new EventEmitter<{ vault: CashVault; mode: 'OPEN' | 'CLOSE' }>();
  @Output() readonly vaultBootstrapRequested = new EventEmitter<void>();
  @Output() readonly openCustodyRequested = new EventEmitter<CashVault>();
  @Output() readonly custodyActionRequested = new EventEmitter<'SUBMIT' | 'REVIEW' | 'APPROVE' | 'REJECT' | 'CLOSE' | 'REOPEN'>();
  @Output() readonly confirmDeliveryRequested = new EventEmitter<CashFundDeliveryDetail>();
  @Output() readonly cancelDeliveryRequested = new EventEmitter<CashFundDeliveryDetail>();

  readonly icons = { Vault, Banknote, Landmark };
  readonly money = cashMoney;
}
