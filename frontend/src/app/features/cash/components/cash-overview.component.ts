import { EmptyStateComponent } from '../../../shared/ui/empty-state.component';
import { AppDatePipe } from '../../../shared/format/format.pipes';
import { StatusBadgeComponent } from '../../../shared/ui/status-badge.component';
import { CommonModule } from '@angular/common';
import { Component, EventEmitter, Input, OnChanges, Output, SimpleChanges } from '@angular/core';
import { PaginationBarComponent } from '../../../shared/ui/pagination-bar.component';
import { FormsModule } from '@angular/forms';
import {
  LucideBadgeDollarSign as BadgeDollarSign,
  LucideArrowDownLeft as ArrowDownLeft,
  LucideArrowLeftRight as ArrowLeftRight,
  LucideArrowUpRight as ArrowUpRight,
  LucideCalculator as Calculator,
  LucideCircleDollarSign as CircleDollarSign,
  LucideFileCheck2 as FileCheck2,
  LucidePlus as Plus,
  LucideRefreshCw as RefreshCw,
  LucideSearchCheck as SearchCheck
} from '@lucide/angular';
import { IconComponent } from '../../../shared/ui/icon.component';
import {
  RowActionsMenuComponent,
  type RowAction
} from '../../../shared/ui/row-actions-menu.component';
import type {
  CashDailySummary,
  CashFundDelivery,
  CashRegister,
  CashSession,
  CashHistoryFilters,
  CashSessionDetail,
  CashSessionStatus
} from '../models/cash.models';
import { cashierCashSummary, type CashierCashSummary } from '../domain/cashier-day';
import {
  CASH_SESSION_STATUSES,
  cashMoney,
  cashStatusLabel
} from '../domain/cash-page.logic';

@Component({
  selector: 'app-cash-overview',
  standalone: true,
  imports: [EmptyStateComponent, AppDatePipe, StatusBadgeComponent, RowActionsMenuComponent, PaginationBarComponent, CommonModule, FormsModule, IconComponent],
  templateUrl: './cash-overview.component.html',
  styleUrl: './cash-overview.component.scss'
})
export class CashOverviewComponent implements OnChanges {
  @Input({ required: true }) view: 'operation' | 'sessions' | 'administration' = 'operation';
  @Input({ required: true }) isOwner = false;
  @Input({ required: true }) canManage = false;
  @Input({ required: true }) canCreatePayments = false;
  @Input({ required: true }) currentUserId = '';

  @Input({ required: true }) canOpen = false;
  @Input({ required: true }) loading = false;
  @Input({ required: true }) loadingSessions = false;
  @Input({ required: true }) error = '';
  @Input({ required: true }) summary: CashDailySummary | null = null;
  @Input({ required: true }) summaryDate = '';
  @Input({ required: true }) sessions: readonly CashSession[] = [];
  @Input({ required: true }) activeSessionDetail: CashSessionDetail | null = null;
  @Input({ required: true }) registers: readonly CashRegister[] = [];
  @Input({ required: true }) statusFilter = '';
  @Input({ required: true }) canCreateMovements = false;
  @Input({ required: true }) canOperateSessions = false;
  @Input({ required: true }) canRequestTransfers = false;
  @Input({ required: true }) canRequestAudits = false;
  /** Caja asignada a quien entra (contexto operativo), para la apertura. */
  @Input() assignedRegister: { name: string; code: string; branchName: string } | null = null;
  /** Entregas del oficial que esperan el recuento de quien entra. */
  @Input() pendingDeliveries: readonly CashFundDelivery[] = [];
  @Input() operationalDate = '';
  /** Historial de jornadas: una página del servidor con su total. */
  @Input() history: readonly CashSession[] = [];
  @Input() historyTotal = 0;
  @Input() historyPage = 1;
  @Input() historyPageSize = 25;
  @Input() historyFilters: CashHistoryFilters = {};
  @Input() loadingHistory = false;
  @Input() historyError = '';
  @Output() readonly historyFiltersChanged = new EventEmitter<CashHistoryFilters>();
  @Output() readonly historyPageChange = new EventEmitter<number>();

  historyDraft: CashHistoryFilters = {};
  historyRangeError = '';

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['historyFilters']) this.historyDraft = { ...this.historyFilters };
  }

  get historyTotalPages(): number {
    return Math.max(1, Math.ceil(this.historyTotal / this.historyPageSize));
  }

  get hasHistoryFilters(): boolean {
    const f = this.historyFilters;
    return Boolean(f.status || f.from || f.to);
  }

  applyHistoryFilters(): void {
    const { from, to } = this.historyDraft;
    this.historyRangeError = from && to && from > to
      ? 'La fecha final no puede ser anterior a la inicial.'
      : '';
    if (this.historyRangeError) return;
    this.historyFiltersChanged.emit({ ...this.historyDraft });
  }

  clearHistoryFilters(): void {
    this.historyDraft = {};
    this.historyRangeError = '';
    this.historyFiltersChanged.emit({});
  }

  @Output() readonly refreshRequested = new EventEmitter<void>();
  @Output() readonly openingRequested = new EventEmitter<void>();
  @Output() readonly summaryDateChanged = new EventEmitter<string>();
  @Output() readonly exportRequested = new EventEmitter<void>();
  @Output() readonly statusFilterChanged = new EventEmitter<string>();
  @Output() readonly sessionSelected = new EventEmitter<string>();
  @Output() readonly registerCreationRequested = new EventEmitter<void>();
  @Output() readonly registerActionSelected = new EventEmitter<{
    action: string;
    register: CashRegister;
  }>();
  @Output() readonly paymentRequested = new EventEmitter<void>();
  @Output() readonly movementRequested = new EventEmitter<void>();
  @Output() readonly transferRequested = new EventEmitter<void>();
  @Output() readonly auditRequested = new EventEmitter<void>();
  @Output() readonly closureRequested = new EventEmitter<void>();
  @Output() readonly deliveryConfirmRequested = new EventEmitter<string>();

  /** Fondo inicial (o adicional) que espera el recuento del cajero. */
  get openingDelivery(): CashFundDelivery | null {
    return this.pendingDeliveries.find((delivery) =>
      delivery.cashierUserId === this.currentUserId
      && delivery.direction === 'OFFICER_TO_CASHIER'
      && delivery.status === 'PENDING_CONFIRMATION') ?? null;
  }

  /** Saldo inicial + entradas − salidas = esperado, de la jornada viva. */
  get cashSummary(): CashierCashSummary | null {
    return cashierCashSummary(this.activeDetail);
  }

  get myActiveSession(): CashSession | null {
    return this.sessions.find((session) =>
      session.responsibleUserId === this.currentUserId
      && ['PENDING_FUNDING', 'OPEN', 'REOPENED'].includes(session.status)
    ) ?? null;
  }

  get myClosingSession(): CashSession | null {
    return this.sessions.find(s => s.responsibleUserId === this.currentUserId
      && ['SUBMITTED', 'UNDER_REVIEW', 'APPROVED', 'REJECTED'].includes(s.status)) ?? null;
  }

  get attentionCount(): number {
    return (this.summary?.currencies ?? []).reduce(
      (total, currency) => total
        + currency.pendingSessions
        + currency.pendingDifferences
        + currency.pendingDeposits,
      0
    );
  }

  get activeDetail(): CashSessionDetail | null {
    const activeSession = this.myActiveSession;
    return activeSession && this.activeSessionDetail?.session.id === activeSession.id
      ? this.activeSessionDetail
      : null;
  }

  get activeSessionOperable(): boolean {
    return ['OPEN', 'REOPENED'].includes(this.myActiveSession?.status ?? '');
  }

  get cashBalance(): number {
    return this.activeDetail?.summary.find((line) => line.code === 'CASH')
      ?.expectedAmount ?? this.myActiveSession?.openingAmount ?? 0;
  }

  get dayEntries(): number {
    const detail = this.activeDetail;
    if (!detail) return 0;
    const cashPayments = detail.summary.find((line) => line.code === 'CASH')
      ?.paymentAmount ?? 0;
    const inflows = detail.movements
      .filter((movement) => movement.status === 'POSTED' && movement.direction === 'INFLOW')
      .reduce((total, movement) => total + movement.amount, 0);
    return cashPayments + inflows;
  }

  get dayOutflows(): number {
    return (this.activeDetail?.movements ?? [])
      .filter((movement) => movement.status === 'POSTED' && movement.direction === 'OUTFLOW')
      .reduce((total, movement) => total + movement.amount, 0);
  }

  get recentOperations(): readonly CashRecentOperation[] {
    const detail = this.activeDetail;
    if (!detail) return [];
    return [
      ...detail.movements.map((movement): CashRecentOperation => ({
        id: `movement-${movement.id}`,
        title: movement.category || 'Movimiento de caja',
        detail: movement.reason,
        amount: movement.amount,
        currency: movement.currency,
        direction: movement.direction,
        status: movement.status,
        timestamp: movement.createdAt
      })),
      ...detail.payments.map((payment): CashRecentOperation => ({
        id: `payment-${payment.id}`,
        title: `Cobro ${payment.receiptNumber}`,
        detail: `${payment.clientName} · ${payment.loanNumber}`,
        amount: payment.amount,
        currency: payment.currency,
        direction: 'INFLOW',
        status: payment.cashLinkStatus,
        timestamp: ''
      }))
    ].sort((left, right) => right.timestamp.localeCompare(left.timestamp)).slice(0, 6);
  }

  get recentSessions(): readonly CashSession[] {
    return this.sessions.slice(0, 5);
  }

  /**
   * Acciones sobre una caja.
   *
   * Nunca se ofrece borrar: sesiones, movimientos, entregas y cuadres
   * históricos cuelgan de la caja. Archivar la retira de la operación y
   * conserva su historia, que es lo que exige una pista de auditoría.
   *
   * Lo que el backend impedirá —cambiar una caja archivada, desactivar una
   * con jornadas abiertas— se muestra desactivado con el motivo, no
   * escondido.
   */
  registerActions(register: CashRegister): RowAction[] {
    const archived = register.status === 'ARCHIVED';
    const actions: RowAction[] = [
      {
        id: 'edit',
        label: 'Editar caja',
        disabled: archived,
        disabledReason: 'Una caja archivada no puede modificarse.'
      }
    ];
    if (!register.isDefault) {
      actions.push({
        id: 'default',
        label: 'Marcar como predeterminada',
        disabled: archived || register.status !== 'ACTIVE',
        disabledReason: 'Solo una caja activa puede ser la predeterminada.'
      });
    }
    actions.push(
      register.status === 'ACTIVE'
        ? {
          id: 'deactivate',
          label: 'Desactivar',
          disabledReason: 'Finaliza las jornadas pendientes primero.'
        }
        : {
          id: 'activate',
          label: 'Reactivar',
          disabled: archived,
          disabledReason: 'Una caja archivada no vuelve a la operación.'
        }
    );
    actions.push({
      id: 'archive',
      label: 'Archivar',
      danger: true,
      disabled: archived,
      disabledReason: 'Esta caja ya está archivada.'
    });
    return actions;
  }

  readonly icons = {
    ArrowDownLeft,
    ArrowLeftRight,
    ArrowUpRight,
    BadgeDollarSign,
    Calculator,
    CircleDollarSign,
    FileCheck2,
    Plus,
    RefreshCw,
    SearchCheck
  };
  readonly statuses: readonly CashSessionStatus[] = CASH_SESSION_STATUSES;
  readonly statusLabel = cashStatusLabel;
  readonly money = cashMoney;

  changeSummaryDate(): void {
    this.summaryDateChanged.emit(this.summaryDate);
  }

  changeStatusFilter(): void {
    this.statusFilterChanged.emit(this.statusFilter);
  }
}

interface CashRecentOperation {
  id: string;
  title: string;
  detail: string;
  amount: number;
  currency: string;
  direction: 'INFLOW' | 'OUTFLOW';
  status: string;
  timestamp: string;
}
