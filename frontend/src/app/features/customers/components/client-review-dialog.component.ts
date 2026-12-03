import { ApiErrorComponent } from '../../../shared/ui/api-error.component';
import { CommonModule } from '@angular/common';
import { Component, EventEmitter, Input, Output } from '@angular/core';
import { FormsModule, NgForm } from '@angular/forms';
import { LucideX as X } from '@lucide/angular';
import { AccessibleDialogDirective } from '../../../shared/ui/accessible-dialog.directive';
import { IconComponent } from '../../../shared/ui/icon.component';
import type { ClientReviewAction } from '../domain/clients-page.types';
import type { Client } from '../models/customers.models';
import { ClientNamePipe } from '../../../shared/format/client-name';

@Component({
  selector: 'app-client-review-dialog',
  standalone: true,
  imports: [ClientNamePipe, ApiErrorComponent, CommonModule, FormsModule, IconComponent, AccessibleDialogDirective],
  templateUrl: './client-review-dialog.component.html',
  styleUrl: './client-review-dialog.component.scss'
})
export class ClientReviewDialogComponent {
  @Input({ required: true }) client!: Client;
  @Input({ required: true }) action!: ClientReviewAction;
  @Input({ required: true }) notes = '';
  @Input({ required: true }) error = '';
  @Input({ required: true }) saving = false;

  @Output() readonly notesChange = new EventEmitter<string>();
  @Output() readonly closed = new EventEmitter<void>();
  @Output() readonly submitted = new EventEmitter<NgForm>();

  readonly icons = { X };

  backdrop(event: MouseEvent): void {
    if ((event.target as HTMLElement).classList.contains('modal-backdrop')) {
      this.closed.emit();
    }
  }
}
