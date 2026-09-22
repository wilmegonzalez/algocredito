import { StatusBadgeComponent } from '../../../shared/ui/status-badge.component';
import { CommonModule } from '@angular/common';
import { REASON_MIN_LENGTH } from '../../../shared/utils/reason';
import { Component, EventEmitter, Input, Output } from '@angular/core';
import { FormsModule } from '@angular/forms';
import {
  LucideGauge as Gauge,
  LucidePlus as Plus,
  LucideShieldAlert as ShieldAlert,
  LucideX as X
} from '@lucide/angular';
import { IconComponent } from '../../../shared/ui/icon.component';
import {
  CASH_LIMIT_SCOPES,
  cashLimitExceptionStatusLabel,
  cashLimitKindLabel,
  cashLimitMoney,
  cashLimitOperationLabel,
  cashLimitScopeLabel
} from '../domain/cash-page.logic';
import type {
  CashLimitExceptionRequest,
  CashLimitPolicy
} from '../models/cash.models';

/**
 * Panel de solo lectura para cualquiera con `cash.view`: muestra los límites
 * vigentes y las solicitudes de excepción. Las acciones de administración y de
 * aprobación aparecen únicamente con el permiso correspondiente, y ninguna
 * decisión de límite se calcula aquí.
 */
@Component({
  selector: 'app-cash-limits',
  standalone: true,
  imports: [StatusBadgeComponent, CommonModule, FormsModule, IconComponent],
  templateUrl: './cash-limits.component.html',
  styleUrl: './cash-limits.component.scss'
})
export class CashLimitsComponent {
  readonly reasonMin = REASON_MIN_LENGTH;
  @Input({ required: true }) policies: readonly CashLimitPolicy[] = [];
  @Input({ required: true }) exceptions: readonly CashLimitExceptionRequest[] = [];
  @Input({ required: true }) loadingPolicies = false;
  @Input({ required: true }) loadingExceptions = false;
  @Input({ required: true }) saving = false;
  @Input({ required: true }) canManage = false;
  @Input({ required: true }) canApprove = false;
  @Input({ required: true }) currentUserId = '';
  @Input({ required: true }) scopeFilter = '';
  @Input({ required: true }) statusFilter = '';
  @Input({ required: true }) exceptionStatusFilter = '';
  @Input() error = '';

  @Output() readonly policyCreationRequested = new EventEmitter<void>();
  @Output() readonly retireRequested = new EventEmitter<{
    policy: CashLimitPolicy;
    reason: string;
  }>();
  @Output() readonly scopeFilterChanged = new EventEmitter<string>();
  @Output() readonly statusFilterChanged = new EventEmitter<string>();
  @Output() readonly exceptionStatusFilterChanged = new EventEmitter<string>();
  @Output() readonly decisionRequested = new EventEmitter<{
    request: CashLimitExceptionRequest;
    decision: 'APPROVED' | 'REJECTED';
  }>();
  @Output() readonly cancelRequested =
    new EventEmitter<CashLimitExceptionRequest>();

  readonly icons = { Plus, Gauge, ShieldAlert, X };
  readonly scopes = CASH_LIMIT_SCOPES;

  retiring: CashLimitPolicy | null = null;
  retireReason = '';

  scopeLabel(scope: string): string {
    return cashLimitScopeLabel(scope);
  }

  operationLabel(operation: string): string {
    return cashLimitOperationLabel(operation);
  }

  kindLabel(kind: string): string {
    return cashLimitKindLabel(kind);
  }

  exceptionStatusLabel(status: string): string {
    return cashLimitExceptionStatusLabel(status);
  }

  money(value: string | null | undefined, currency: string): string {
    return cashLimitMoney(value, currency);
  }

  scopeDetail(policy: CashLimitPolicy): string {
    if (policy.subjectName) return policy.subjectName;
    if (policy.branchName) return policy.branchName;
    return 'Toda la empresa';
  }

  vigencia(policy: CashLimitPolicy): string {
    return policy.effectiveUntil
      ? `${policy.effectiveFrom} → ${policy.effectiveUntil}`
      : `Desde ${policy.effectiveFrom}`;
  }

  canCancel(request: CashLimitExceptionRequest): boolean {
    return request.status === 'PENDING'
      && request.requestedByUserId === this.currentUserId;
  }

  /**
   * La autoaprobación queda prohibida también en el backend y en un CHECK de
   * PostgreSQL. Aquí solo se oculta el botón para no ofrecer algo imposible.
   */
  canDecide(request: CashLimitExceptionRequest): boolean {
    return this.canApprove
      && request.status === 'PENDING'
      && request.requestedByUserId !== this.currentUserId
      && request.subjectUserId !== this.currentUserId;
  }

  beginRetire(policy: CashLimitPolicy): void {
    this.retiring = policy;
    this.retireReason = '';
  }

  cancelRetire(): void {
    this.retiring = null;
    this.retireReason = '';
  }

  confirmRetire(): void {
    if (!this.retiring || this.retireReason.trim().length < REASON_MIN_LENGTH) return;
    this.retireRequested.emit({
      policy: this.retiring,
      reason: this.retireReason.trim()
    });
    this.retiring = null;
    this.retireReason = '';
  }
}
