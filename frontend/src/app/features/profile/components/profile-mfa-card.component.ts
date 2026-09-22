import { AppDatePipe } from '../../../shared/format/format.pipes';
import { CommonModule } from '@angular/common';
import { Component, EventEmitter, Input, Output } from '@angular/core';
import { FormsModule, NgForm } from '@angular/forms';
import { LucideShieldCheck as ShieldCheck } from '@lucide/angular';
import { IconComponent } from '../../../shared/ui/icon.component';
import type { MfaEnrollmentView, MfaStatus } from '../../auth/models/auth.models';
import type { MfaForm } from '../domain/profile-page.types';

@Component({
  selector: 'app-profile-mfa-card',
  standalone: true,
  imports: [AppDatePipe, CommonModule, FormsModule, IconComponent],
  templateUrl: './profile-mfa-card.component.html',
  styleUrl: './profile-mfa-card.component.scss'
})
export class ProfileMfaCardComponent {
  @Input() status: MfaStatus | null = null;
  @Input() enrollment: MfaEnrollmentView | null = null;
  @Input() recoveryCodes: readonly string[] = [];
  @Input() replacement = false;
  @Input({ required: true }) model!: MfaForm;
  @Input() loading = false;
  @Input() error = '';

  @Output() readonly startRequested = new EventEmitter<NgForm>();
  @Output() readonly confirmRequested = new EventEmitter<NgForm>();
  @Output() readonly replacementRequested = new EventEmitter<NgForm>();
  @Output() readonly disableRequested = new EventEmitter<NgForm>();
  @Output() readonly regenerateRequested = new EventEmitter<NgForm>();
  @Output() readonly copyRequested = new EventEmitter<void>();
  @Output() readonly downloadRequested = new EventEmitter<void>();
  @Output() readonly recoveryCodesDismissed = new EventEmitter<void>();

  readonly shieldCheck = ShieldCheck;
}
