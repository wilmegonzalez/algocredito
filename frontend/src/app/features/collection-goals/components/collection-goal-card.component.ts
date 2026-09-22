import { AppDatePipe } from '../../../shared/format/format.pipes';
import { CommonModule } from '@angular/common';
import { Component, EventEmitter, Input, Output } from '@angular/core';
import {
  LucideCalendarDays as CalendarDays,
  LucideCircleAlert as CircleAlert,
  LucidePencil as Pencil,
  LucideTarget as Target
} from '@lucide/angular';
import { IconComponent } from '../../../shared/ui/icon.component';
import {
  activationReason,
  breakdownPercentage,
  canActivateGoal,
  canCloseGoal,
  closeReason,
  exceededValue,
  friendlyRole,
  goalDateLabel,
  goalExceeded,
  goalValue,
  hasAdjustments,
  loansLabel,
  metricLabel,
  paymentsLabel,
  progressAriaMaximum,
  progressWidth,
  scopeLabel,
  statusLabel
} from '../domain/collection-goals-page.logic';
import type {
  ActionMode,
  CollectionGoalView
} from '../domain/collection-goals-page.types';
import { monthLabel } from '../../../shared/utils/calendar-date';

@Component({
  selector: 'app-collection-goal-card',
  standalone: true,
  imports: [ AppDatePipe,CommonModule, IconComponent],
  templateUrl: './collection-goal-card.component.html',
  styleUrl: './collection-goal-card.component.scss'
})
export class CollectionGoalCardComponent {
  @Input({ required: true }) goal!: CollectionGoalView;
  @Input({ required: true }) operationalDate = '';
  @Input() canManage = false;
  @Input() busy = false;

  @Output() readonly viewDetails = new EventEmitter<Event>();
  @Output() readonly editGoal = new EventEmitter<void>();
  @Output() readonly activateGoal = new EventEmitter<void>();
  @Output() readonly requestAction = new EventEmitter<ActionMode>();
  @Output() readonly refreshGoal = new EventEmitter<void>();

  readonly icons = { CalendarDays, CircleAlert, Pencil, Target };

  open(event: Event): void {
    this.viewDetails.emit(event);
  }

  metricLabel(): string {
    return metricLabel(this.goal.metricType);
  }

  statusLabel(): string {
    return statusLabel(this.goal.status);
  }

  scopeLabel(): string {
    return scopeLabel(this.goal);
  }

  monthLabel(): string {
    return monthLabel(this.goal.month);
  }

  dateLabel(date: string): string {
    return goalDateLabel(date);
  }

  paymentsLabel(count: number): string {
    return paymentsLabel(count);
  }

  loansLabel(count: unknown): string {
    return loansLabel(count);
  }

  friendlyRole(role: string): string {
    return friendlyRole(role);
  }

  value(value: number | string): string {
    return goalValue(value, this.goal);
  }

  breakdownPercentage(value: number, total: number): number {
    return breakdownPercentage(value, total);
  }

  progressWidth(): number {
    return progressWidth(this.goal.progress.percentage);
  }

  progressAriaMaximum(): number {
    return progressAriaMaximum(this.goal.progress.percentage);
  }

  goalExceeded(): boolean {
    return goalExceeded(this.goal);
  }

  exceededValue(): number {
    return exceededValue(this.goal);
  }

  hasAdjustments(): boolean {
    return hasAdjustments(this.goal);
  }

  canActivate(): boolean {
    return canActivateGoal(this.goal, this.operationalDate);
  }

  activationReason(): string {
    return activationReason(this.goal, this.operationalDate);
  }

  canClose(): boolean {
    return canCloseGoal(this.goal, this.operationalDate);
  }

  closeReason(): string {
    return closeReason(this.goal, this.operationalDate);
  }
}
