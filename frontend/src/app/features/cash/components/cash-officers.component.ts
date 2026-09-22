import { EmptyStateComponent } from '../../../shared/ui/empty-state.component';
import { CommonModule } from '@angular/common';
import { REASON_MIN_LENGTH } from '../../../shared/utils/reason';
import { Component, EventEmitter, Input, Output, inject } from '@angular/core';
import { OperationalContextService } from '../../../core/operational-context.service';
import { FormsModule } from '@angular/forms';
import {
  LucideShieldCheck as ShieldCheck,
  LucideUserPlus as UserPlus,
  LucideX as X
} from '@lucide/angular';
import { IconComponent } from '../../../shared/ui/icon.component';
import type { CashOfficerAssignment } from '../models/cash.models';
import { StatusBadgeComponent } from '../../../shared/ui/status-badge.component';

@Component({
  selector: 'app-cash-officers',
  standalone: true,
  imports: [EmptyStateComponent, StatusBadgeComponent, CommonModule, FormsModule, IconComponent],
  templateUrl: './cash-officers.component.html',
  styleUrl: './cash-officers.component.scss'
})
export class CashOfficersComponent {
  private readonly operationalContext = inject(OperationalContextService);
  readonly reasonMin = REASON_MIN_LENGTH;
  @Input({ required: true }) officers: readonly CashOfficerAssignment[] = [];
  @Input({ required: true }) loading = false;
  @Input({ required: true }) saving = false;

  @Output() readonly assignRequested = new EventEmitter<void>();
  @Output() readonly statusChangeRequested = new EventEmitter<{
    assignment: CashOfficerAssignment;
    action: 'ENABLE' | 'DISABLE';
    reason: string;
  }>();

  readonly icons = { UserPlus, ShieldCheck, X };

  pending: { assignment: CashOfficerAssignment; action: 'ENABLE' | 'DISABLE' } | null = null;
  reason = '';

  vigenciaLabel(item: CashOfficerAssignment): string | null {
    const today = this.operationalContext.operationalDate();
    if (item.effectiveFrom > today) return `Vigente desde ${item.effectiveFrom}`;
    if (item.effectiveUntil) return `Vigente hasta ${item.effectiveUntil}`;
    return null;
  }

  requestStatusChange(assignment: CashOfficerAssignment, action: 'ENABLE' | 'DISABLE'): void {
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
