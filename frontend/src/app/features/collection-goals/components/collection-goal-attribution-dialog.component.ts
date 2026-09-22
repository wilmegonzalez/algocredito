import { Component, EventEmitter, Input, Output } from '@angular/core';
import { REASON_MIN_LENGTH } from '../../../shared/utils/reason';
import { FormsModule } from '@angular/forms';
import { LucideX as X } from '@lucide/angular';
import { AccessibleDialogDirective } from '../../../shared/ui/accessible-dialog.directive';
import { IconComponent } from '../../../shared/ui/icon.component';
import { friendlyRole } from '../domain/collection-goals-page.logic';
import type { CollectionGoalAttributionPayload } from '../domain/collection-goals-page.types';
import type {
  CollectionGoalOptions,
  CollectionGoalPaymentDetail
} from '../models/collection-goals.models';

@Component({
  selector: 'app-collection-goal-attribution-dialog',
  standalone: true,
  imports: [FormsModule, IconComponent, AccessibleDialogDirective],
  templateUrl: './collection-goal-attribution-dialog.component.html',
  styleUrls: [
    './collection-goal-dialog.shared.scss',
    './collection-goal-attribution-dialog.component.scss'
  ]
})
export class CollectionGoalAttributionDialogComponent {
  readonly reasonMin = REASON_MIN_LENGTH;
  @Input({ required: true }) payment!: CollectionGoalPaymentDetail;
  @Input({ required: true }) users: CollectionGoalOptions['users'] = [];
  @Input() saving = false;
  @Input() error = '';
  @Output() readonly closeDialog = new EventEmitter<void>();
  @Output() readonly confirmAttribution =
    new EventEmitter<CollectionGoalAttributionPayload>();

  readonly icons = { X };
  recorderReceivedPayment = true;
  collectedByUserId = '';
  reason = '';

  recorderChanged(): void {
    if (this.recorderReceivedPayment) this.collectedByUserId = '';
  }

  close(): void {
    if (!this.saving) this.closeDialog.emit();
  }

  closeOnBackdrop(event: MouseEvent): void {
    if (event.target === event.currentTarget) this.close();
  }

  confirm(): void {
    const reason = this.reason.trim();
    if (
      this.saving
      || reason.length < REASON_MIN_LENGTH
      || (!this.recorderReceivedPayment && !this.collectedByUserId)
    ) return;
    this.confirmAttribution.emit({
      collectedByUserId: this.recorderReceivedPayment
        ? null
        : this.collectedByUserId,
      collectorIsRecorder: this.recorderReceivedPayment,
      reason
    });
  }

  roleLabel(role: string): string {
    return friendlyRole(role);
  }
}
