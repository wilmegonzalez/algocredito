import { Component, EventEmitter, Input, Output, inject } from '@angular/core';
import { FormsModule, NgForm } from '@angular/forms';
import {
  LucideEye as Eye,
  LucideEyeOff as EyeOff,
  LucideShieldCheck as ShieldCheck,
  LucideX as X
} from '@lucide/angular';
import { finalize } from 'rxjs';
import { ConfirmationService } from '../../../core/confirmation.service';
import { ToastService } from '../../../core/toast.service';
import { AccessibleDialogDirective } from '../../../shared/ui/accessible-dialog.directive';
import { IconComponent } from '../../../shared/ui/icon.component';
import { apiErrorMessage } from '../../../shared/utils/ui-error';
import {
  createTeamPasswordResetForm,
  createTemporaryPassword,
  DEFAULT_TEAM_PASSWORD_POLICY,
  passwordPolicyLabel,
  passwordPolicyPattern,
  type TeamPasswordPolicy
} from '../domain/users-page.factories';
import { teamPasswordResetDetail, teamMemberInitials } from '../domain/users-page.labels';
import type { TeamMember } from '../models/security.models';
import { SecurityApiService } from '../data-access/security-api.service';

export type TeamPasswordResetResult = {
  membershipId: string;
  mustChangePassword: boolean;
};

@Component({
  selector: 'app-users-password-reset-dialog',
  standalone: true,
  imports: [FormsModule, IconComponent, AccessibleDialogDirective],
  templateUrl: './users-password-reset-dialog.component.html',
  styleUrl: './users-password-reset-dialog.component.scss'
})
export class TeamPasswordResetDialogComponent {
  private readonly securityApi = inject(SecurityApiService);
  private readonly confirmation = inject(ConfirmationService);
  private readonly toast = inject(ToastService);

  @Input({ required: true }) member!: TeamMember;
  @Input() passwordPolicy: TeamPasswordPolicy = DEFAULT_TEAM_PASSWORD_POLICY;
  @Output() readonly closeDialog = new EventEmitter<void>();
  @Output() readonly passwordReset = new EventEmitter<TeamPasswordResetResult>();

  readonly icons = { Eye, EyeOff, ShieldCheck, X };
  model = createTeamPasswordResetForm();
  resetting = false;
  showTemporaryPassword = false;
  error = '';

  get initials(): string { return teamMemberInitials(this.member.name); }
  get passwordPattern(): string { return passwordPolicyPattern(this.passwordPolicy); }
  get passwordHelp(): string { return passwordPolicyLabel(this.passwordPolicy); }

  generateTemporaryPassword(): void {
    const random = new Uint32Array(Math.max(32, this.passwordPolicy.minimumLength * 2));
    crypto.getRandomValues(random);
    this.model.temporaryPassword = createTemporaryPassword(random, this.passwordPolicy);
    this.showTemporaryPassword = true;
  }

  async submit(form: NgForm): Promise<void> {
    if (form.invalid || this.resetting) {
      form.control.markAllAsTouched();
      return;
    }
    const confirmed = await this.confirmation.ask({
      title: 'Confirmar restablecimiento',
      message: `Se cambiará la contraseña de ${this.member.name}.`,
      detail: teamPasswordResetDetail(this.model.requirePasswordChange),
      confirmLabel: 'Restablecer contraseña',
      tone: 'danger'
    });
    if (!confirmed) return;

    this.resetting = true;
    this.error = '';
    this.securityApi.resetMemberPassword(this.member.id, this.model).pipe(finalize(() => {
      this.resetting = false;
    })).subscribe({
      next: (result) => {
        this.toast.success('Contraseña restablecida y sesiones anteriores invalidadas.');
        this.passwordReset.emit(result);
      },
      error: (error) => {
        this.error = apiErrorMessage(error, 'No pudimos restablecer la contraseña.');
      }
    });
  }

  close(): void {
    if (!this.resetting) this.closeDialog.emit();
  }

  closeOnBackdrop(event: MouseEvent): void {
    if ((event.target as HTMLElement).classList.contains('modal-backdrop')) this.close();
  }
}
