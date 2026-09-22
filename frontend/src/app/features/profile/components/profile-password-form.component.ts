import { AppDatePipe } from '../../../shared/format/format.pipes';
import { CommonModule } from '@angular/common';
import { Component, EventEmitter, Input, Output } from '@angular/core';
import { FormsModule, NgForm } from '@angular/forms';
import {
  LucideCheckCircle2 as CheckCircle2,
  LucideEye as Eye,
  LucideEyeOff as EyeOff,
  LucideKeyRound as KeyRound,
  LucideShieldCheck as ShieldCheck
} from '@lucide/angular';
import { IconComponent } from '../../../shared/ui/icon.component';
import type { PasswordForm } from '../domain/profile-page.types';
import { passwordConfirmationMatches } from '../domain/profile-page.validators';
import type { UserProfile } from '../models/profile.models';
import {
  DEFAULT_PASSWORD_POLICY,
  passwordMeetsPolicy,
  passwordPattern,
  passwordPolicyLabel,
  type PasswordPolicy
} from '../../../shared/security/password-policy';

@Component({
  selector: 'app-profile-password-form',
  standalone: true,
  imports: [AppDatePipe, CommonModule, FormsModule, IconComponent],
  templateUrl: './profile-password-form.component.html',
  styleUrl: './profile-password-form.component.scss'
})
export class ProfilePasswordFormComponent {
  @Input({ required: true }) profile!: UserProfile;
  @Input({ required: true }) model!: PasswordForm;
  @Input() saving = false;
  @Input() error = '';
  @Input() passwordPolicy: PasswordPolicy = DEFAULT_PASSWORD_POLICY;

  @Output() readonly saveRequested = new EventEmitter<NgForm>();

  readonly icons = { CheckCircle2, Eye, EyeOff, KeyRound, ShieldCheck };
  showCurrent = false;
  showNew = false;

  get passwordsMatch(): boolean { return passwordConfirmationMatches(this.model, this.passwordPolicy); }
  get passwordReady(): boolean { return passwordMeetsPolicy(this.model.newPassword, this.passwordPolicy); }
  get policyPattern(): string { return passwordPattern(this.passwordPolicy); }
  get policyLabel(): string { return passwordPolicyLabel(this.passwordPolicy); }
}
