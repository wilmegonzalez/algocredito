import { Component, EventEmitter, Input, Output, inject } from '@angular/core';
import { FormsModule, NgForm } from '@angular/forms';
import { LucideShieldCheck as ShieldCheck, LucideX as X } from '@lucide/angular';
import { finalize } from 'rxjs';
import { ConfirmationService } from '../../../core/confirmation.service';
import { ToastService } from '../../../core/toast.service';
import { AccessibleDialogDirective } from '../../../shared/ui/accessible-dialog.directive';
import { IconComponent } from '../../../shared/ui/icon.component';
import { apiErrorMessage } from '../../../shared/utils/ui-error';
import { AuthApiService } from '../../auth/data-access/auth-api.service';
import { createTeamMfaResetForm } from '../domain/users-page.factories';
import { teamMfaResetPayload } from '../domain/users-page.mappers';
import type { TeamMember } from '../models/security.models';

@Component({
  selector: 'app-users-mfa-reset-dialog',
  standalone: true,
  imports: [FormsModule, IconComponent, AccessibleDialogDirective],
  templateUrl: './users-mfa-reset-dialog.component.html',
  styleUrl: './users-mfa-reset-dialog.component.scss'
})
export class TeamMfaResetDialogComponent {
  private readonly authApi = inject(AuthApiService);
  private readonly confirmation = inject(ConfirmationService);
  private readonly toast = inject(ToastService);

  @Input({ required: true }) member!: TeamMember;
  @Output() readonly closeDialog = new EventEmitter<void>();
  @Output() readonly mfaReset = new EventEmitter<string>();

  readonly icons = { ShieldCheck, X };
  model = createTeamMfaResetForm();
  resetting = false;
  error = '';

  async submit(form: NgForm): Promise<void> {
    if (form.invalid || this.resetting) {
      form.control.markAllAsTouched();
      return;
    }
    const confirmed = await this.confirmation.ask({
      title: '¿Restablecer el MFA del usuario?',
      message: `${this.member.name} perderá sus factores y sesiones activas.`,
      detail: `Motivo: ${this.model.reason}`,
      confirmLabel: 'Restablecer MFA',
      tone: 'danger'
    });
    if (!confirmed) return;

    this.resetting = true;
    this.error = '';
    this.authApi.resetMemberMfa(this.member.id, teamMfaResetPayload(this.model)).pipe(finalize(() => {
      this.resetting = false;
    })).subscribe({
      next: () => {
        this.toast.success('MFA restablecido y sesiones revocadas.');
        this.mfaReset.emit(this.member.id);
      },
      error: (error) => {
        this.error = apiErrorMessage(error, 'No pudimos restablecer MFA.');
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
