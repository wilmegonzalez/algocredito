import { ChangeDetectorRef, Component, inject } from '@angular/core';
import { FormsModule, NgForm } from '@angular/forms';
import { Router } from '@angular/router';
import { finalize } from 'rxjs';
import {
  LucideCheckCircle2 as CheckCircle2,
  LucideEye as Eye,
  LucideEyeOff as EyeOff,
  LucideKeyRound as KeyRound,
  LucideLandmark as Landmark,
  LucideLogOut as LogOut
} from '@lucide/angular';
import { ConfirmationOutletComponent } from '../../../shared/ui/confirmation-outlet.component';
import { BrandService } from '../../../core/brand.service';
import { ConfirmationService } from '../../../core/confirmation.service';
import { IconComponent } from '../../../shared/ui/icon.component';
import { SessionService } from '../../../core/session.service';
import { DpopService } from '../../../core/dpop.service';
import { AuthApiService } from '../data-access/auth-api.service';
import { apiErrorMessage } from '../../../shared/utils/ui-error';
import {
  DEFAULT_PASSWORD_POLICY,
  passwordMeetsPolicy,
  passwordPattern,
  passwordPolicyLabel,
  type PasswordPolicy
} from '../../../shared/security/password-policy';

@Component({
  standalone: true,
  imports: [FormsModule, IconComponent, ConfirmationOutletComponent],
  templateUrl: './change-password.page.html',
  styleUrl: './change-password.page.scss'
})
export class ChangePasswordPage {
  private readonly authApi = inject(AuthApiService);
  private readonly session = inject(SessionService);
  private readonly router = inject(Router);
  private readonly confirmation = inject(ConfirmationService);
  private readonly brand = inject(BrandService);

  /** Nombre de la aplicación, para la marca de esta pantalla. */
  readonly appName = this.brand.appName;
  private readonly dpop = inject(DpopService);
  private readonly cdr = inject(ChangeDetectorRef);
  readonly icons = { CheckCircle2, Eye, EyeOff, KeyRound, Landmark, LogOut };
  model = { currentPassword: '', newPassword: '', confirmation: '' };
  showCurrent = false;
  showNew = false;
  saving = false;
  error = '';

  get passwordPolicy(): PasswordPolicy {
    const policy = this.session.session()?.organization.policies;
    return {
      minimumLength: policy?.passwordMinimumLength ?? DEFAULT_PASSWORD_POLICY.minimumLength,
      requireLowercase: policy?.passwordRequireLowercase ?? DEFAULT_PASSWORD_POLICY.requireLowercase,
      requireUppercase: policy?.passwordRequireUppercase ?? DEFAULT_PASSWORD_POLICY.requireUppercase,
      requireNumber: policy?.passwordRequireNumber ?? DEFAULT_PASSWORD_POLICY.requireNumber,
      requireSpecial: policy?.passwordRequireSpecial ?? DEFAULT_PASSWORD_POLICY.requireSpecial
    };
  }
  get policyPattern(): string { return passwordPattern(this.passwordPolicy); }
  get policyLabel(): string { return passwordPolicyLabel(this.passwordPolicy); }
  get passwordReady(): boolean { return passwordMeetsPolicy(this.model.newPassword, this.passwordPolicy); }

  get passwordsMatch(): boolean {
    return this.passwordReady
      && this.model.newPassword === this.model.confirmation;
  }

  save(form: NgForm): void {
    if (form.invalid || !this.passwordsMatch || this.saving) {
      form.control.markAllAsTouched();
      return;
    }
    this.saving = true;
    this.error = '';
    this.authApi.changePassword({
      currentPassword: this.model.currentPassword,
      newPassword: this.model.newPassword
    }).pipe(
      finalize(() => {
        this.saving = false;
        this.cdr.detectChanges();
      })
    ).subscribe({
      next: (session) => {
        this.session.save(session);
        void this.router.navigate(['/inicio']);
      },
      error: (error) => {
        this.error = apiErrorMessage(error, 'No pudimos cambiar la contraseña.');
      }
    });
  }

  async logout(): Promise<void> {
    const confirmed = await this.confirmation.ask({
      title: '¿Cerrar sesión?',
      message: 'Saldrás sin cambiar la contraseña temporal.',
      confirmLabel: 'Cerrar sesión',
      cancelLabel: 'Continuar',
      tone: 'danger'
    });
    if (!confirmed) return;
    this.session.clearSensitiveData();
    this.authApi.logout().pipe(
      finalize(() => {
        this.session.clear();
        void this.dpop.removeKey();
        void this.router.navigate(['/acceso']);
      })
    ).subscribe({ error: () => undefined });
  }
}
