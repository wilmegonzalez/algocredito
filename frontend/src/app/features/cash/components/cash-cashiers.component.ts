import { EmptyStateComponent } from '../../../shared/ui/empty-state.component';
import { AppDatePipe } from '../../../shared/format/format.pipes';
import { CommonModule } from '@angular/common';
import { REASON_MIN_LENGTH } from '../../../shared/utils/reason';
import { Component, EventEmitter, Input, Output, inject } from '@angular/core';
import { OperationalContextService } from '../../../core/operational-context.service';
import { FormsModule } from '@angular/forms';
import {
  LucideUserCog as UserCog,
  LucideUserPlus as UserPlus,
  LucideX as X
} from '@lucide/angular';
import {
  RowActionsMenuComponent,
  type RowAction
} from '../../../shared/ui/row-actions-menu.component';
import { IconComponent } from '../../../shared/ui/icon.component';
import { cashMoney, cashStatusLabel } from '../domain/cash-page.logic';
import type { CashCashierAssignment } from '../models/cash.models';
import { StatusBadgeComponent } from '../../../shared/ui/status-badge.component';

const OPEN_SESSION_STATUSES = [
  'OPEN', 'REOPENED', 'SUBMITTED', 'UNDER_REVIEW', 'APPROVED'
];
const FUNDABLE_SESSION_STATUSES = ['OPEN', 'REOPENED'];

@Component({
  selector: 'app-cash-cashiers',
  standalone: true,
  imports: [EmptyStateComponent, AppDatePipe, StatusBadgeComponent,  RowActionsMenuComponent, CommonModule, FormsModule, IconComponent],
  templateUrl: './cash-cashiers.component.html',
  styleUrl: './cash-cashiers.component.scss'
})
export class CashCashiersComponent {
  private readonly operationalContext = inject(OperationalContextService);
  readonly reasonMin = REASON_MIN_LENGTH;
  @Input({ required: true }) cashiers: readonly CashCashierAssignment[] = [];
  @Input({ required: true }) history: readonly CashCashierAssignment[] = [];
  @Input({ required: true }) loading = false;
  @Input({ required: true }) saving = false;
  @Input({ required: true }) canFund = false;

  @Output() readonly assignRequested = new EventEmitter<void>();
  @Output() readonly fundRequested = new EventEmitter<{
    assignment: CashCashierAssignment;
    deliveryType: 'OPENING' | 'ADDITIONAL';
  }>();
  @Output() readonly statusChangeRequested = new EventEmitter<{
    assignment: CashCashierAssignment;
    action: 'DISABLE';
    reason: string;
  }>();
  @Output() readonly sequenceRequested = new EventEmitter<CashCashierAssignment>();
  @Output() readonly transferRequested = new EventEmitter<CashCashierAssignment>();

  /**
   * Acciones sobre un cajero.
   *
   * Trasladar solo se ofrece con la asignación activa: mover a alguien que
   * ya salió de Caja no significa nada. El backend vuelve a comprobarlo, y
   * además exige jornada cerrada, cuadre hecho y efectivo en cero antes de
   * mover a nadie.
   */
  cashierActions(_item: CashCashierAssignment): RowAction[] {
    return [
      { id: 'transfer', label: 'Cambiar de caja' },
      { id: 'sequence', label: 'Secuencia de comprobantes' },
      { id: 'disable', label: 'Finalizar asignación', danger: true }
    ];
  }

  runCashierAction(action: string, item: CashCashierAssignment): void {
    switch (action) {
      case 'transfer': this.transferRequested.emit(item); return;
      case 'sequence': this.sequenceRequested.emit(item); return;
      case 'disable': this.requestStatusChange(item, 'DISABLE'); return;
    }
  }

  readonly icons = { UserPlus, UserCog, X };
  readonly statusLabel = cashStatusLabel;
  readonly money = cashMoney;

  pending: { assignment: CashCashierAssignment; action: 'DISABLE' } | null = null;
  reason = '';

  canFundCashier(item: CashCashierAssignment): boolean {
    if (!this.canFund) return false;
    if (!item.latestSession) return true;
    return !OPEN_SESSION_STATUSES.includes(item.latestSession.status)
      || FUNDABLE_SESSION_STATUSES.includes(item.latestSession.status);
  }

  fundLabel(item: CashCashierAssignment): string {
    return this.isSessionFundable(item) ? 'Fondo adicional' : 'Fondear';
  }

  deliveryTypeFor(item: CashCashierAssignment): 'OPENING' | 'ADDITIONAL' {
    return this.isSessionFundable(item) ? 'ADDITIONAL' : 'OPENING';
  }

  private isSessionFundable(item: CashCashierAssignment): boolean {
    return Boolean(item.latestSession && FUNDABLE_SESSION_STATUSES.includes(item.latestSession.status));
  }

  vigenciaLabel(item: CashCashierAssignment): string | null {
    const today = this.operationalContext.operationalDate();
    if (item.effectiveFrom > today) return `Vigente desde ${item.effectiveFrom}`;
    if (item.effectiveUntil) return `Vigente hasta ${item.effectiveUntil}`;
    return null;
  }

  requestStatusChange(assignment: CashCashierAssignment, action: 'DISABLE'): void {
    this.pending = { assignment, action };
    this.reason = '';
  }

  cancelStatusChange(): void {
    this.pending = null;
    this.reason = '';
  }

  confirmStatusChange(): void {
    if (!this.pending || this.reason.trim().length < REASON_MIN_LENGTH) return;
    this.statusChangeRequested.emit({
      assignment: this.pending.assignment,
      action: this.pending.action,
      reason: this.reason.trim()
    });
    this.pending = null;
    this.reason = '';
  }
}
