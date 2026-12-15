import { ApiErrorComponent } from '../../../shared/ui/api-error.component';
import { cashTransferWaiting } from '../domain/cash-session-workflow';
import { MoneyPipe, MoneyAmountPipe } from '../../../shared/format/format.pipes';
import { CommonModule } from '@angular/common';
import { REASON_MIN_LENGTH } from '../../../shared/utils/reason';
import { Component, EventEmitter, Input, Output } from '@angular/core';
import { FormsModule } from '@angular/forms';
import {
  LucideArrowLeftRight as ArrowLeftRight,
  LucidePlus as Plus,
  LucideX as X
} from '@lucide/angular';
import { IconComponent } from '../../../shared/ui/icon.component';
import {
  cashTransferCanDispatch,
  cashTransferInTransit,
  cashTransferNeedsApproval,
  cashTransferStatusLabel,
  cashTransferTypeLabel
} from '../domain/cash-page.logic';
import type { CashTransfer } from '../models/cash.models';
import { StatusBadgeComponent } from '../../../shared/ui/status-badge.component';

/**
 * Censo de transferencias con su circuito de doble control. Angular solo
 * muestra el estado y ofrece la acción que corresponde: quién puede hacer qué
 * lo decide el backend en cada paso.
 */
@Component({
  selector: 'app-cash-transfers',
  standalone: true,
  imports: [ApiErrorComponent, StatusBadgeComponent,  MoneyPipe, MoneyAmountPipe,CommonModule, FormsModule, IconComponent],
  templateUrl: './cash-transfers.component.html',
  styleUrl: './cash-transfers.component.scss'
})
export class CashTransfersComponent {
  readonly reasonMin = REASON_MIN_LENGTH;
  @Input({ required: true }) transfers: readonly CashTransfer[] = [];
  @Input({ required: true }) loading = false;
  @Input({ required: true }) saving = false;
  @Input({ required: true }) canRequest = false;
  @Input({ required: true }) canApprove = false;
  @Input({ required: true }) currentUserId = '';
  @Input({ required: true }) statusFilter = '';
  @Input() error = '';

  @Output() readonly requestCreationRequested = new EventEmitter<void>();
  @Output() readonly statusFilterChanged = new EventEmitter<string>();
  @Output() readonly decisionRequested = new EventEmitter<{
    transfer: CashTransfer;
    decision: 'APPROVE' | 'REJECT';
    reason: string;
  }>();
  @Output() readonly countRequested = new EventEmitter<{
    transfer: CashTransfer;
    mode: 'DISPATCH' | 'RECEIVE';
  }>();
  @Output() readonly reconcileRequested = new EventEmitter<CashTransfer>();
  @Output() readonly reverseRequested = new EventEmitter<{
    transfer: CashTransfer;
    reason: string;
  }>();
  @Output() readonly cancelRequested = new EventEmitter<CashTransfer>();

  readonly icons = { ArrowLeftRight, Plus, X };

  decidingTransfer: CashTransfer | null = null;
  decision: 'APPROVE' | 'REJECT' = 'APPROVE';
  decisionReason = '';

  reversingTransfer: CashTransfer | null = null;
  reversalReason = '';

  typeLabel(type: string): string {
    return cashTransferTypeLabel(type);
  }

  statusLabel(status: string): string {
    return cashTransferStatusLabel(status);
  }

  inTransit(transfer: CashTransfer): boolean {
    return cashTransferInTransit(transfer.status);
  }

  /** Qué espera el traslado, con la sucursal por su nombre. */
  waiting(transfer: CashTransfer): string {
    return cashTransferWaiting(transfer);
  }

  needsApproval(transfer: CashTransfer): boolean {
    return cashTransferNeedsApproval(transfer) && this.canApprove
      && (!transfer.historicalRecovery || ![transfer.requestedByUserId, transfer.senderUserId, transfer.receiverUserId]
        .includes(this.currentUserId));
  }

  /** Solo quien entrega despacha; el backend lo vuelve a validar. */
  canDispatch(transfer: CashTransfer): boolean {
    if (!cashTransferCanDispatch(transfer)) return false;
    return !transfer.senderUserId || transfer.senderUserId === this.currentUserId;
  }

  /** Solo quien recibe confirma la recepción. */
  canReceive(transfer: CashTransfer): boolean {
    if (transfer.status !== 'DISPATCHED') return false;
    return !transfer.receiverUserId || transfer.receiverUserId === this.currentUserId;
  }

  canReconcile(transfer: CashTransfer): boolean {
    return this.canApprove && transfer.status === 'RECEIVED';
  }

  canReverse(transfer: CashTransfer): boolean {
    return !transfer.historicalRecovery && this.canApprove && ['RECEIVED', 'RECONCILED'].includes(transfer.status);
  }

  canCancel(transfer: CashTransfer): boolean {
    return ['REQUESTED', 'APPROVED'].includes(transfer.status)
      && transfer.requestedByUserId === this.currentUserId;
  }

  route(transfer: CashTransfer): string {
    const from = transfer.senderName ?? `Bóveda ${transfer.sourceBranchName}`;
    const to = transfer.receiverName ?? `Bóveda ${transfer.destinationBranchName}`;
    return `${from} → ${to}`;
  }

  beginDecision(transfer: CashTransfer, decision: 'APPROVE' | 'REJECT'): void {
    this.decidingTransfer = transfer;
    this.decision = decision;
    this.decisionReason = '';
  }

  cancelDecision(): void {
    this.decidingTransfer = null;
    this.decisionReason = '';
  }

  confirmDecision(): void {
    if (!this.decidingTransfer || this.decisionReason.trim().length < REASON_MIN_LENGTH) return;
    this.decisionRequested.emit({
      transfer: this.decidingTransfer,
      decision: this.decision,
      reason: this.decisionReason.trim()
    });
    this.cancelDecision();
  }

  beginReversal(transfer: CashTransfer): void {
    this.reversingTransfer = transfer;
    this.reversalReason = '';
  }

  cancelReversal(): void {
    this.reversingTransfer = null;
    this.reversalReason = '';
  }

  confirmReversal(): void {
    if (!this.reversingTransfer || this.reversalReason.trim().length < REASON_MIN_LENGTH) return;
    this.reverseRequested.emit({
      transfer: this.reversingTransfer,
      reason: this.reversalReason.trim()
    });
    this.cancelReversal();
  }
}
