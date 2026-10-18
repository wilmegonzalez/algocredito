import { ChangeDetectorRef, Component, inject, OnInit } from '@angular/core';
import type { NgForm } from '@angular/forms';
import { Router } from '@angular/router';
import { finalize } from 'rxjs';
import {
  LucideKeyRound as KeyRound,
  LucideMonitorSmartphone as MonitorSmartphone,
  LucideScale as Scale,
  LucideShieldCheck as ShieldCheck,
  LucideUserRound as UserRound
} from '@lucide/angular';
import { ConfirmationService } from '../../../core/confirmation.service';
import { BrowserFileService } from '../../../shared/services/browser-file.service';
import type { AuthSession, MfaEnrollmentView, MfaStatus } from '../../auth/models/auth.models';
import type { UserProfile } from '../models/profile.models';
import { BrandService } from '../../../core/brand.service';
import { SessionService } from '../../../core/session.service';
import { ToastService } from '../../../core/toast.service';
import { DpopService } from '../../../core/dpop.service';
import { AuthApiService } from '../../auth/data-access/auth-api.service';
import { ProfileApiService } from '../data-access/profile-api.service';
import { apiErrorMessage } from '../../../shared/utils/ui-error';
import {
  createMfaForm,
  createPasswordForm,
  createSessionPreferenceForm
} from '../domain/profile-page.factories';
import {
  currentActiveSessions,
  passwordChangePayload,
  removeActiveSession,
  sessionWithEffectiveDuration
} from '../domain/profile-page.mappers';
import {
  mfaRecoveryCodesClipboard,
  mfaRecoveryCodesDocument,
  otherSessionCount as countOtherSessions,
  revokedOtherSessionsMessage,
  sessionPreferenceConfirmationMessage,
  sessionRevocationDetail,
  sessionRevocationMessage
} from '../domain/profile-page.presenters';
import type {
  MfaForm,
  PasswordForm,
  SessionPreferenceForm
} from '../domain/profile-page.types';
import {
  isFormSubmissionBlocked,
  isPasswordSubmissionBlocked,
  isSessionPreferenceSubmissionBlocked
} from '../domain/profile-page.validators';
import { ProfileIdentityBannerComponent } from '../components/profile-identity-banner.component';
import { ProfilePersonalFormComponent } from '../components/profile-personal-form.component';
import { ProfilePasswordFormComponent } from '../components/profile-password-form.component';
import { ProfilePasskeysCardComponent } from '../components/profile-passkeys-card.component';
import { ProfileMfaCardComponent } from '../components/profile-mfa-card.component';
import { ProfileSessionPreferenceComponent } from '../components/profile-session-preference.component';
import { ProfileActiveSessionsComponent } from '../components/profile-active-sessions.component';
import { MyIntegrityComponent } from '../../accounts/components/my-integrity.component';

import { PageHeaderComponent } from '../../../shared/ui/page-header.component';
import {
  DEFAULT_PASSWORD_POLICY,
  type PasswordPolicy
} from '../../../shared/security/password-policy';
import { IconComponent } from '../../../shared/ui/icon.component';

@Component({
  standalone: true,
  imports: [PageHeaderComponent, IconComponent,
    ProfileIdentityBannerComponent,
    ProfilePersonalFormComponent,
    ProfilePasswordFormComponent,
    ProfileMfaCardComponent,
    ProfilePasskeysCardComponent,
    ProfileSessionPreferenceComponent,
    ProfileActiveSessionsComponent,
    MyIntegrityComponent
  ],
  templateUrl: './profile.page.html',
  styleUrl: './profile.page.scss'
})
export class ProfilePage implements OnInit {
  private readonly authApi = inject(AuthApiService);
  private readonly profileApi = inject(ProfileApiService);
  private readonly session = inject(SessionService);
  private readonly confirmation = inject(ConfirmationService);
  private readonly toast = inject(ToastService);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly router = inject(Router);
  private readonly dpop = inject(DpopService);
  private readonly browserFiles = inject(BrowserFileService);
  private readonly brand = inject(BrandService);
  profile: UserProfile | null = null;
  activeSessions: AuthSession[] = [];
  mfaStatus: MfaStatus | null = null;
  mfaEnrollment: MfaEnrollmentView | null = null;
  mfaRecoveryCodes: string[] = [];
  mfaReplacement = false;
  mfaModel: MfaForm = createMfaForm();
  passwordModel: PasswordForm = createPasswordForm();
  sessionModel: SessionPreferenceForm = createSessionPreferenceForm();
  loading = true;
  savingPassword = false;
  savingSession = false;
  sessionsLoading = false;
  closingOtherSessions = false;
  closingAllSessions = false;
  revokingSessionId = '';
  loadError = '';
  passwordError = '';
  sessionError = '';
  sessionsError = '';
  mfaError = '';
  mfaLoading = false;
  activeSection: ProfileSection = 'PROFILE';
  readonly icons = { KeyRound, MonitorSmartphone, Scale, ShieldCheck, UserRound };

  ngOnInit(): void { this.load(); }

  get otherSessionCount(): number {
    return countOtherSessions(this.activeSessions);
  }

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

  setSection(section: ProfileSection): void {
    this.activeSection = section;
  }

  load(): void {
    this.loading = true;
    this.loadError = '';
    this.profileApi.profile().pipe(finalize(() => {
      this.loading = false;
      this.cdr.detectChanges();
    })).subscribe({
      next: (profile) => {
        this.profile = profile;
        this.sessionModel = createSessionPreferenceForm(
          profile.preferredSessionDurationMinutes
        );
        this.loadActiveSessions();
        this.loadMfaStatus();
      },
      error: (error) => {
        this.loadError = apiErrorMessage(error, 'No pudimos cargar tu perfil.');
      }
    });
  }

  loadMfaStatus(): void {
    this.authApi.mfaStatus().subscribe({
      next: (status) => {
        this.mfaStatus = status;
        this.cdr.detectChanges();
      },
      error: (error) => {
        this.mfaError = apiErrorMessage(error, 'No pudimos cargar el estado MFA.');
      }
    });
  }

  startMfa(form: NgForm): void {
    if (isFormSubmissionBlocked(form.invalid, this.mfaLoading)) {
      form.control.markAllAsTouched();
      return;
    }
    this.mfaLoading = true;
    this.mfaError = '';
    this.authApi.startMfaEnrollment(this.mfaModel.password).pipe(finalize(() => {
      this.mfaLoading = false;
      this.cdr.detectChanges();
    })).subscribe({
      next: (enrollment) => {
        this.mfaReplacement = false;
        this.mfaEnrollment = enrollment;
        this.mfaModel.code = '';
      },
      error: (error) => {
        this.mfaError = apiErrorMessage(error, 'No pudimos iniciar MFA.');
      }
    });
  }

  async confirmMfa(form: NgForm): Promise<void> {
    if (isFormSubmissionBlocked(form.invalid, this.mfaLoading)) {
      form.control.markAllAsTouched();
      return;
    }
    const confirmado = await this.confirmation.ask({
      title: 'Confirmar segundo factor',
      message: 'Se activará la verificación en dos pasos en tu cuenta.',
      detail: 'Necesitarás la aplicación de códigos cada vez que entres. '
        + 'Guarda los códigos de recuperación.',
      confirmLabel: 'Activar'
    });
    if (!confirmado) return;
    this.mfaLoading = true;
    this.mfaError = '';
    const confirmation = this.mfaReplacement
      ? this.authApi.confirmMfaReplacement(this.mfaModel.code)
      : this.authApi.confirmMfaEnrollment(this.mfaModel.code);
    confirmation.pipe(finalize(() => {
      this.mfaLoading = false;
      this.cdr.detectChanges();
    })).subscribe({
      next: (result) => {
        this.mfaEnrollment = null;
        this.mfaReplacement = false;
        this.mfaRecoveryCodes = result.recoveryCodes;
        this.mfaModel = createMfaForm();
        this.loadMfaStatus();
        this.toast.success('MFA se activó correctamente.');
      },
      error: (error) => {
        this.mfaError = apiErrorMessage(error, 'No pudimos confirmar el código.');
      }
    });
  }

  startMfaReplacement(form: NgForm): void {
    if (isFormSubmissionBlocked(form.invalid, this.mfaLoading)) {
      form.control.markAllAsTouched();
      return;
    }
    this.mfaLoading = true;
    this.mfaError = '';
    this.authApi.startMfaReplacement(
      this.mfaModel.password,
      this.mfaModel.code
    ).pipe(finalize(() => {
      this.mfaLoading = false;
      this.cdr.detectChanges();
    })).subscribe({
      next: (enrollment) => {
        this.mfaReplacement = true;
        this.mfaEnrollment = enrollment;
        this.mfaModel = createMfaForm();
      },
      error: (error) => {
        this.mfaError = apiErrorMessage(error, 'No pudimos iniciar el cambio de autenticador.');
      }
    });
  }

  async disableMfa(form: NgForm): Promise<void> {
    if (isFormSubmissionBlocked(form.invalid, this.mfaLoading)) {
      form.control.markAllAsTouched();
      return;
    }
    const confirmed = await this.confirmation.ask({
      title: '¿Desactivar MFA?',
      message: 'Tu cuenta volverá a depender únicamente de la contraseña durante el inicio.',
      detail: 'Las demás sesiones serán revocadas y los códigos de recuperación dejarán de funcionar.',
      confirmLabel: 'Desactivar MFA',
      tone: 'danger'
    });
    if (!confirmed) return;
    this.mfaLoading = true;
    this.authApi.disableMfa(this.mfaModel.password, this.mfaModel.code).pipe(finalize(() => {
      this.mfaLoading = false;
      this.cdr.detectChanges();
    })).subscribe({
      next: () => {
        this.mfaModel = createMfaForm();
        this.loadMfaStatus();
        this.toast.success('MFA fue desactivado.');
      },
      error: (error) => {
        this.mfaError = apiErrorMessage(error, 'No pudimos desactivar MFA.');
      }
    });
  }

  regenerateMfaCodes(form: NgForm): void {
    if (isFormSubmissionBlocked(form.invalid, this.mfaLoading)) {
      form.control.markAllAsTouched();
      return;
    }
    this.mfaLoading = true;
    this.authApi.regenerateMfaRecoveryCodes(
      this.mfaModel.password,
      this.mfaModel.code
    ).pipe(finalize(() => {
      this.mfaLoading = false;
      this.cdr.detectChanges();
    })).subscribe({
      next: (result) => {
        this.mfaRecoveryCodes = result.recoveryCodes;
        this.mfaModel = createMfaForm();
        this.loadMfaStatus();
      },
      error: (error) => {
        this.mfaError = apiErrorMessage(error, 'No pudimos regenerar los códigos.');
      }
    });
  }

  copyMfaCodes(): void {
    void navigator.clipboard.writeText(
      mfaRecoveryCodesClipboard(this.mfaRecoveryCodes)
    );
    this.toast.success('Códigos copiados.');
  }

  downloadMfaCodes(): void {
    const blob = new Blob(
      [mfaRecoveryCodesDocument(this.mfaRecoveryCodes, this.brand.appName())],
      { type: 'text/plain;charset=utf-8' }
    );
    this.browserFiles.download(
      blob,
      `${this.brand.fileSlug()}-codigos-recuperacion.txt`
    );
  }

  dismissMfaRecoveryCodes(): void {
    this.mfaRecoveryCodes = [];
  }

  async savePassword(form: NgForm): Promise<void> {
    if (isPasswordSubmissionBlocked(
      form.invalid,
      this.passwordModel,
      this.savingPassword,
      this.passwordPolicy
    )) {
      form.control.markAllAsTouched();
      return;
    }
    const confirmed = await this.confirmation.ask({
      title: '¿Cambiar tu contraseña?',
      message: 'La nueva contraseña se aplicará inmediatamente.',
      detail: 'Las demás sesiones abiertas dejarán de ser válidas.',
      confirmLabel: 'Cambiar contraseña'
    });
    if (!confirmed) return;
    this.savingPassword = true;
    this.passwordError = '';
    this.authApi.changePassword(passwordChangePayload(this.passwordModel)).pipe(finalize(() => {
      this.savingPassword = false;
      this.cdr.detectChanges();
    })).subscribe({
      next: (session) => {
        this.session.save(session);
        this.passwordModel = createPasswordForm();
        form.resetForm(this.passwordModel);
        this.toast.success('Tu contraseña se actualizó correctamente.');
        this.load();
      },
      error: (error) => {
        this.passwordError = apiErrorMessage(error, 'No pudimos cambiar tu contraseña.');
      }
    });
  }

  async saveSessionPreference(form: NgForm): Promise<void> {
    if (isSessionPreferenceSubmissionBlocked(
      form.invalid,
      this.savingSession,
      this.profile !== null
    )) {
      form.control.markAllAsTouched();
      return;
    }
    const confirmed = await this.confirmation.ask({
      title: '¿Cambiar la duración de tu sesión?',
      message: sessionPreferenceConfirmationMessage(
        this.sessionModel.sessionDurationMinutes
      ),
      detail: 'Nunca superará el máximo de la empresa ni el cierre de su horario de acceso. Al aumentar la duración, el nuevo tiempo se aplicará en el próximo inicio de sesión.',
      confirmLabel: 'Guardar duración'
    });
    if (!confirmed) return;

    this.savingSession = true;
    this.sessionError = '';
    this.profileApi.updateSessionPreference(
      this.sessionModel.sessionDurationMinutes
    ).pipe(finalize(() => {
      this.savingSession = false;
      this.cdr.detectChanges();
    })).subscribe({
      next: (profile) => {
        this.profile = profile;
        this.sessionModel = createSessionPreferenceForm(
          profile.preferredSessionDurationMinutes
        );
        const current = this.session.session();
        if (current) {
          this.session.save(sessionWithEffectiveDuration(
            current,
            profile.effectiveSessionDurationMinutes
          ));
        }
        this.toast.success('Tu duración de sesión preferida se guardó correctamente.');
      },
      error: (error) => {
        this.sessionError = apiErrorMessage(error, 'No pudimos guardar tu duración de sesión.');
      }
    });
  }

  loadActiveSessions(): void {
    this.sessionsLoading = true;
    this.sessionsError = '';
    this.authApi.activeSessions().pipe(finalize(() => {
      this.sessionsLoading = false;
      this.cdr.detectChanges();
    })).subscribe({
      next: (sessions) => {
        this.activeSessions = sessions;
      },
      error: (error) => {
        this.sessionsError = apiErrorMessage(error, 'No pudimos cargar las sesiones activas.');
      }
    });
  }

  async closeSession(activeSession: AuthSession): Promise<void> {
    if (activeSession.isCurrent || this.revokingSessionId) return;
    const confirmed = await this.confirmation.ask({
      title: '¿Cerrar esta sesión?',
      message: sessionRevocationMessage(activeSession),
      detail: sessionRevocationDetail(activeSession),
      confirmLabel: 'Cerrar sesión'
    });
    if (!confirmed) return;

    this.revokingSessionId = activeSession.id;
    this.authApi.revokeSession(activeSession.id).pipe(finalize(() => {
      this.revokingSessionId = '';
      this.cdr.detectChanges();
    })).subscribe({
      next: () => {
        this.activeSessions = removeActiveSession(
          this.activeSessions,
          activeSession.id
        );
        this.toast.success('La sesión fue cerrada inmediatamente.');
      },
      error: (error) => {
        this.sessionsError = apiErrorMessage(error, 'No pudimos cerrar esa sesión.');
      }
    });
  }

  async closeOtherSessions(): Promise<void> {
    if (!this.otherSessionCount || this.closingOtherSessions) return;
    const confirmed = await this.confirmation.ask({
      title: '¿Cerrar las demás sesiones?',
      message: `Se cerrarán ${this.otherSessionCount} sesiones activas de esta empresa.`,
      detail: 'Esta sesión permanecerá abierta. Las demás sesiones dejarán de tener acceso inmediatamente.',
      confirmLabel: 'Cerrar las demás'
    });
    if (!confirmed) return;

    this.closingOtherSessions = true;
    this.authApi.revokeOtherSessions().pipe(finalize(() => {
      this.closingOtherSessions = false;
      this.cdr.detectChanges();
    })).subscribe({
      next: (result) => {
        this.activeSessions = currentActiveSessions(this.activeSessions);
        this.toast.success(revokedOtherSessionsMessage(result.revokedCount));
      },
      error: (error) => {
        this.sessionsError = apiErrorMessage(error, 'No pudimos cerrar las demás sesiones.');
      }
    });
  }

  async closeAllSessions(): Promise<void> {
    if (this.closingAllSessions) return;
    const confirmed = await this.confirmation.ask({
      title: '¿Cerrar todas tus sesiones?',
      message: 'También se cerrará esta sesión y tendrás que iniciar nuevamente.',
      detail: 'Se revocarán los access tokens, la familia de refresh tokens y sus claves vinculadas.',
      confirmLabel: 'Cerrar todas',
      tone: 'danger'
    });
    if (!confirmed) return;

    this.closingAllSessions = true;
    this.authApi.revokeAllSessions().pipe(finalize(() => {
      this.session.clear();
      void this.dpop.removeKey();
      this.closingAllSessions = false;
      void this.router.navigate(['/acceso']);
      this.cdr.detectChanges();
    })).subscribe({ error: () => undefined });
  }

}

type ProfileSection = 'PROFILE' | 'PASSWORD' | 'MFA' | 'SESSIONS' | 'INTEGRITY';
