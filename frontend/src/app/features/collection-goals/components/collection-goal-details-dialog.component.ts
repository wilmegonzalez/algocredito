import { PaginationBarComponent } from '../../../shared/ui/pagination-bar.component';
import { AppDatePipe } from '../../../shared/format/format.pipes';
import { CommonModule } from '@angular/common';
import { Component, EventEmitter, Input, Output } from '@angular/core';
import { FormsModule } from '@angular/forms';
import {
  LucideChevronLeft as ChevronLeft,
  LucideChevronRight as ChevronRight,
  LucideX as X
} from '@lucide/angular';
import { IconComponent } from '../../../shared/ui/icon.component';
import { AccessibleDialogDirective } from '../../../shared/ui/accessible-dialog.directive';
import { monthLabel } from '../../../shared/utils/calendar-date';
import {
  channelLabel,
  exceededValue,
  friendlyRole,
  goalDateLabel,
  goalExceeded,
  goalValue,
  moneyText,
  paymentStatusLabel,
  scopeLabel,
  statusLabel
} from '../domain/collection-goals-page.logic';
import type { DetailFilters } from '../domain/collection-goals-page.types';
import type {
  CollectionGoal,
  CollectionGoalDetailsResponse,
  CollectionGoalOptions,
  CollectionGoalPaymentDetail
} from '../models/collection-goals.models';

@Component({
  selector: 'app-collection-goal-details-dialog',
  standalone: true,
  imports: [PaginationBarComponent, AppDatePipe, CommonModule, FormsModule, IconComponent, AccessibleDialogDirective],
  templateUrl: './collection-goal-details-dialog.component.html',
  styleUrl: './collection-goal-details-dialog.component.scss'
})
export class CollectionGoalDetailsDialogComponent {
  @Input({ required: true }) goal!: CollectionGoal;
  @Input() detail: CollectionGoalDetailsResponse | null = null;
  @Input() options: CollectionGoalOptions | null = null;
  @Input({ required: true }) filters!: DetailFilters;
  @Input() loading = false;
  @Input() error = '';
  @Input() filterError = '';
  @Input() page = 1;
  @Input() canManage = false;

  @Output() readonly closeDialog = new EventEmitter<void>();
  @Output() readonly applyFilters = new EventEmitter<void>();
  @Output() readonly clearFilters = new EventEmitter<void>();
  @Output() readonly retry = new EventEmitter<void>();
  @Output() readonly pageChange = new EventEmitter<number>();
  @Output() readonly regularize = new EventEmitter<CollectionGoalPaymentDetail>();

  readonly icons = { ChevronLeft, ChevronRight, X };

  closeOnBackdrop(event: MouseEvent): void {
    if ((event.target as HTMLElement).classList.contains('modal-backdrop')) {
      this.closeDialog.emit();
    }
  }

  statusLabel(): string {
    return statusLabel(this.goal.status);
  }

  monthLabel(): string {
    return monthLabel(this.goal.month);
  }

  scopeLabel(): string {
    return scopeLabel(this.goal);
  }

  dateLabel(value: string): string {
    return goalDateLabel(value);
  }

  value(value: number | string): string {
    return goalValue(value, this.goal);
  }

  money(value: number | string, currency = this.goal.currency): string {
    return moneyText(value, currency);
  }

  exceeded(): boolean {
    return goalExceeded(this.goal);
  }

  exceededValue(): number {
    return exceededValue(this.goal);
  }

  paymentStatus(status: string): string {
    return paymentStatusLabel(status);
  }

  channel(channel: string): string {
    return channelLabel(channel);
  }

  role(role: string): string {
    return friendlyRole(role);
  }
}
