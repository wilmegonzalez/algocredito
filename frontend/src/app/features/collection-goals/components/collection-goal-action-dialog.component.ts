import { Component, EventEmitter, Input, Output } from '@angular/core';
import { REASON_MIN_LENGTH } from '../../../shared/utils/reason';
import { FormsModule } from '@angular/forms';
import {
  LucideCheckCircle2 as CheckCircle2,
  LucideCircleAlert as CircleAlert,
  LucideX as X
} from '@lucide/angular';
import { AccessibleDialogDirective } from '../../../shared/ui/accessible-dialog.directive';
import { IconComponent } from '../../../shared/ui/icon.component';
import type { ActionMode } from '../domain/collection-goals-page.types';
import type { CollectionGoal } from '../models/collection-goals.models';

@Component({
  selector: 'app-collection-goal-action-dialog',
  standalone: true,
  imports: [FormsModule, IconComponent, AccessibleDialogDirective],
  templateUrl: './collection-goal-action-dialog.component.html',
  styleUrls: [
    './collection-goal-dialog.shared.scss',
    './collection-goal-action-dialog.component.scss'
  ]
})
export class CollectionGoalActionDialogComponent {
  readonly reasonMin = REASON_MIN_LENGTH;
  @Input({ required: true }) goal!: CollectionGoal;
  @Input({ required: true }) mode: ActionMode = 'CANCEL';
  @Input() saving = false;
  @Input() error = '';
  @Output() readonly closeDialog = new EventEmitter<void>();
  @Output() readonly confirmAction = new EventEmitter<string>();

  readonly icons = { CheckCircle2, CircleAlert, X };
  reason = '';

  close(): void {
    if (!this.saving) this.closeDialog.emit();
  }

  closeOnBackdrop(event: MouseEvent): void {
    if (event.target === event.currentTarget) this.close();
  }

  confirm(): void {
    const reason = this.reason.trim();
    if (!this.saving && reason.length >= REASON_MIN_LENGTH) this.confirmAction.emit(reason);
  }
}
