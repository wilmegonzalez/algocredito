import { CommonModule } from '@angular/common';
import { Component, EventEmitter, Input, Output } from '@angular/core';
import { FormsModule } from '@angular/forms';
import {
  LucideArchive as Archive,
  LucideRotateCcw as RotateCcw,
  LucideShieldOff as ShieldOff,
  LucideTrash2 as Trash2,
  LucideX as X
} from '@lucide/angular';
import { AccessibleDialogDirective } from '../../../shared/ui/accessible-dialog.directive';
import { IconComponent } from '../../../shared/ui/icon.component';
import type { ClientDestructiveAction } from '../domain/clients-page.types';
import type { Client, ClientLifecycleEligibility } from '../models/customers.models';
import { ClientNamePipe } from '../../../shared/format/client-name';

@Component({
  selector: 'app-client-lifecycle-dialog',
  standalone: true,
  imports: [ClientNamePipe, CommonModule, FormsModule, IconComponent, AccessibleDialogDirective],
  templateUrl: './client-lifecycle-dialog.component.html',
  styleUrl: './client-lifecycle-dialog.component.scss'
})
export class ClientLifecycleDialogComponent {
  @Input({ required: true }) client!: Client;
  @Input({ required: true }) lifecycle: ClientLifecycleEligibility | null = null;
  @Input({ required: true }) loading = false;
  @Input({ required: true }) working = false;
  @Input({ required: true }) reason = '';
  @Input({ required: true }) password = '';
  @Input({ required: true }) confirmation = '';
  @Input({ required: true }) error = '';
  @Input({ required: true }) canArchive = false;
  @Input({ required: true }) canAnonymize = false;
  @Input({ required: true }) canPurge = false;

  @Output() readonly reasonChange = new EventEmitter<string>();
  @Output() readonly passwordChange = new EventEmitter<string>();
  @Output() readonly confirmationChange = new EventEmitter<string>();
  @Output() readonly closed = new EventEmitter<void>();
  @Output() readonly archiveRequested = new EventEmitter<void>();
  @Output() readonly restoreRequested = new EventEmitter<void>();
  @Output() readonly destructiveRequested = new EventEmitter<ClientDestructiveAction>();

  readonly icons = { Archive, RotateCcw, ShieldOff, Trash2, X };

  backdrop(event: MouseEvent): void {
    if ((event.target as HTMLElement).classList.contains('modal-backdrop')) {
      this.closed.emit();
    }
  }
}
