import { browserSupportsWebAuthn } from '@simplewebauthn/browser';
import { PasskeysApiService } from '../data-access/passkeys-api.service';
import { CommonModule } from '@angular/common';
import { ChangeDetectorRef, Component, inject, Injector } from '@angular/core';
import { FormsModule, NgForm } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { finalize, type Observable } from 'rxjs';
import {
  LucideArrowRight as ArrowRight, LucideCheck as Check, LucideEye as Eye,
  LucideEyeOff as EyeOff, LucideLandmark as Landmark, LucideKeyRound as KeyRound, LucideFingerprint as Fingerprint, LucideBanknote as Banknote, LucideUsers as Users, LucideShieldCheck as ShieldCheck, LucideMail as Mail, LucideLockKeyhole as LockKeyhole
} from '@lucide/angular';
import { BrowserFileService } from '../../../shared/services/browser-file.service';
import { ConfirmationOutletComponent } from '../../../shared/ui/confirmation-outlet.component';
import { IconComponent } from '../../../shared/ui/icon.component';
import type {
  AuthResponse,
  MfaChallenge,
  MfaEnrollmentView,
  DeploymentCapabilities,
  OrganizationOption,
  OrganizationSelection,
  Session
} from '../models/auth.models';
import { BrandService } from '../../../core/brand.service';
import { ConfirmationService } from '../../../core/confirmation.service';
import { SessionService } from '../../../core/session.service';
import { AuthApiService } from '../data-access/auth-api.service';
import { apiErrorMessage } from '../../../shared/utils/ui-error';
import { InputMaskDirective } from '../../../shared/ui/input-mask.directive';
import {
  CUSTOMER_TYPE_OPTIONS, emptyRegisterIdentity, registerDisplayName, registerIdentityErrors,
  registerIdentityPayload, type CustomerType, type RegisterIdentityForm
} from '../domain/register-identity';

@Component({
  standalone: true,
  imports: [
    CommonModule, FormsModule, IconComponent, ConfirmationOutletComponent, InputMaskDirective, RouterLink
  ],
  templateUrl: './auth.page.html',
  styleUrl: './auth.page.scss'
})
export class AuthPage {
  private readonly authApi = inject(AuthApiService);
  private readonly injector = inject(Injector);
  readonly passkeysSupported = browserSupportsWebAuthn() && window.isSecureContext;
  private readonly session = inject(SessionService);
  private readonly router = inject(Router);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly browserFiles = inject(BrowserFileService);
  private readonly brand = inject(BrandService);
  private readonly confirmation = inject(ConfirmationService);

  /** Nombre de la aplicación, para la marca de esta pantalla. */
  readonly appName = this.brand.appName;
  readonly icons = { ArrowRight, Check, Eye, EyeOff, Landmark, KeyRound, Fingerprint, Banknote, Users, ShieldCheck, Mail, LockKeyhole };

  registerMode = false;
  setupMode = false;
  showPassword = false;
  loading = false;
  selectingTenantId = '';
  error = '';
  /** Aviso informativo (no error): p. ej. cuenta creada, falta iniciar sesión. */
  notice = '';
  selection: OrganizationSelection | null = null;
  mfaChallenge: MfaChallenge | null = null;
  mfaSetup: MfaEnrollmentView | null = null;
  mfaCode = '';
  useRecoveryCode = false;
  recoveryCodes: string[] = [];
  pendingSession: Session | null = null;
  deployment: DeploymentCapabilities = {
    deploymentMode: 'CLOUD',
    tenancyMode: 'MULTI_TENANT',
    publicRegistrationEnabled: true,
    organizationSelectionEnabled: true,
    subscriptionsEnabled: true,
    initialSetupRequired: false
  };
  /** Identidad del titular: tipo de cliente y su documento. */
  identity: RegisterIdentityForm = emptyRegisterIdentity();
  identityErrors: Record<string, string> = {};
  readonly customerTypes = CUSTOMER_TYPE_OPTIONS;
  model = {
    organizationName: '',
    name: '',
    username: '',
    email: '',
    identifier: '',
    password: '',
    setupToken: ''
  };

  constructor() {
    this.authApi.deploymentConfig().subscribe({
      next: (deployment) => {
        this.deployment = deployment;
        this.setupMode = Boolean(deployment.initialSetupRequired);
        if (!deployment.publicRegistrationEnabled) this.registerMode = false;
        this.cdr.detectChanges();
      },
      error: () => {
        this.error = 'No pudimos leer la modalidad de esta instalación.';
        this.cdr.detectChanges();
      }
    });
    const pending = this.session.takePendingMfaChallenge();
    if (pending) queueMicrotask(() => this.handleAuthResponse(pending));
  }

  async loginWithPasskey(): Promise<void> {
    if (this.loading) return;
    this.loading = true; this.error = '';
    try { this.handleAuthResponse(await this.injector.get(PasskeysApiService).login()); }
    catch (error) { this.error = apiErrorMessage(error, 'No pudimos iniciar sesión con tu passkey. Intenta nuevamente o usa contraseña.'); }
    finally { this.loading = false; this.cdr.markForCheck(); }
  }

  toggleMode(): void {
    if (!this.deployment.publicRegistrationEnabled || this.setupMode) return;
    this.registerMode = !this.registerMode;
    this.error = '';
    this.identityErrors = {};
  }

  /** Cambiar de tipo vacía el documento: una cédula no es un RNC. */
  selectCustomerType(type: CustomerType): void {
    if (this.identity.customerType === type) return;
    this.identity = { ...emptyRegisterIdentity(), customerType: type, phone: this.identity.phone };
    this.identityErrors = {};
    this.error = '';
  }

  backToLogin(): void {
    this.selection = null;
    this.mfaChallenge = null;
    this.mfaSetup = null;
    this.mfaCode = '';
    this.useRecoveryCode = false;
    this.recoveryCodes = [];
    this.pendingSession = null;
    this.selectingTenantId = '';
    this.error = '';
  }

  async submit(form: NgForm): Promise<void> {
    if (this.registerMode) {
      // Tipo de cliente y documento se revisan antes que el resto: sin ellos no hay titular.
      this.identityErrors = registerIdentityErrors(this.identity);
      const firstError = Object.values(this.identityErrors)[0];
      if (firstError) {
        this.error = firstError;
        form.control.markAllAsTouched();
        return;
      }
    }
    if (form.invalid || this.loading) {
      form.control.markAllAsTouched();
      return;
    }
    /*
     * Crear la cuenta abre una empresa nueva con su propio espacio de datos, y
     * el nombre de usuario y el correo quedan como identidad institucional:
     * los cambia después quien administre los usuarios, no uno mismo. Un repaso
     * antes de enviar evita empezar con un nombre mal escrito.
     *
     * Solo en el alta. Iniciar sesión no crea nada y pedir confirmación ahí
     * sería un clic de más en la acción más repetida de la aplicación.
     */
    if (this.registerMode) {
      const person = this.identity.customerType === 'PERSON';
      const holder = registerDisplayName(this.identity);
      const confirmado = await this.confirmation.ask({
        title: 'Confirmar la creación de tu cuenta',
        message: person
          ? `Se creará la cuenta a nombre de ${holder} y tu acceso de propietario.`
          : `Se creará la empresa ${holder} y tu cuenta de propietario.`,
        summary: [
          { label: 'Tipo de cliente', value: person ? 'Persona física' : 'Empresa' },
          { label: person ? 'Cédula' : 'RNC', value: this.identity.documentNumber.trim(), emphasis: true },
          { label: 'Usuario', value: `@${this.model.username.trim()}` },
          { label: 'Correo', value: this.model.email.trim() }
        ],
        detail: `${holder} · @${this.model.username.trim()} · ${this.model.email.trim()}. `
          + 'La identidad del titular, el usuario y el correo quedan como datos de la cuenta: '
          + 'después no se cambian desde el perfil.',
        confirmLabel: 'Crear mi cuenta'
      });
      if (!confirmado) return;
    }
    this.loading = true;
    this.error = '';
    this.notice = '';
    const request: Observable<AuthResponse> = this.setupMode
      ? this.authApi.bootstrap({
        name: this.model.name,
        username: this.model.username,
        email: this.model.email,
        password: this.model.password,
        setupToken: this.model.setupToken
      })
      : this.registerMode
        ? this.authApi.register({
          organizationName: this.model.organizationName,
          name: this.identity.customerType === 'PERSON' ? registerDisplayName(this.identity) : this.model.name,
          username: this.model.username,
          email: this.model.email,
          password: this.model.password,
          ...(registerIdentityPayload(this.identity) as { customerType: string; documentType: string; documentNumber: string })
        })
        : this.authApi.login({
        identifier: this.model.identifier,
        password: this.model.password
      });
    request.pipe(
      finalize(() => {
        this.loading = false;
        this.cdr.detectChanges();
      })
    ).subscribe({
      next: (response) => {
        this.handleAuthResponse(response);
      },
      error: (error) => {
        this.error = apiErrorMessage(error, 'No pudimos completar la solicitud.');
      }
    });
  }

  selectOrganization(organization: OrganizationOption): void {
    if (!this.selection || this.selectingTenantId) return;
    this.selectingTenantId = organization.id;
    this.error = '';
    this.authApi.selectOrganization({
      selectionToken: this.selection.selectionToken,
      tenantId: organization.id
    }).pipe(
      finalize(() => {
        this.selectingTenantId = '';
        this.cdr.detectChanges();
      })
    ).subscribe({
      next: (response) => this.handleAuthResponse(response),
      error: (error) => {
        this.error = apiErrorMessage(error, 'No pudimos abrir esa empresa.');
      }
    });
  }

  roleLabel(role: string): string {
    return ({ OWNER: 'Propietario', ADMIN: 'Administrador', COLLECTOR: 'Cobrador', VIEWER: 'Consulta' } as Record<string, string>)[role] ?? role;
  }

  verifyMfa(form: NgForm): void {
    if (!this.mfaChallenge || form.invalid || this.loading) {
      form.control.markAllAsTouched();
      return;
    }
    this.loading = true;
    this.error = '';
    this.authApi.mfaPreauthVerify(
      this.mfaChallenge.preAuthToken,
      this.mfaCode,
      this.useRecoveryCode
    ).pipe(
      finalize(() => {
        this.loading = false;
        this.cdr.detectChanges();
      })
    ).subscribe({
      next: (response) => {
        if (response.recoveryCodes?.length) {
          this.pendingSession = response;
          this.recoveryCodes = response.recoveryCodes;
          this.mfaChallenge = null;
          this.mfaSetup = null;
          return;
        }
        this.completeSession(response);
      },
      error: (error) => {
        this.error = apiErrorMessage(error, 'No pudimos validar el código.');
      }
    });
  }

  copyRecoveryCodes(): void {
    void navigator.clipboard.writeText(this.recoveryCodes.join('\n'));
  }

  downloadRecoveryCodes(): void {
    const blob = new Blob(
      [`${this.brand.appName()} · Códigos de recuperación MFA\n\n${this.recoveryCodes.join('\n')}\n`],
      { type: 'text/plain;charset=utf-8' }
    );
    this.browserFiles.download(
      blob,
      `${this.brand.fileSlug()}-codigos-recuperacion.txt`
    );
  }

  finishMfaEnrollment(): void {
    if (this.pendingSession) this.completeSession(this.pendingSession);
  }

  private handleAuthResponse(response: AuthResponse): void {
    if ('registered' in response) {
      // La cuenta quedó creada aunque la sesión no se abrió: se lleva al
      // inicio de sesión con el usuario escrito, sin presentarlo como error.
      this.registerMode = false;
      this.model.identifier = response.username;
      this.model.password = '';
      this.error = '';
      this.notice = response.message;
      return;
    }
    if ('requiresOrganizationSelection' in response) {
      this.selection = response;
      return;
    }
    if ('requiresMfa' in response) {
      this.selection = null;
      this.mfaChallenge = response;
      this.mfaSetup = null;
      this.mfaCode = '';
      if (response.requiresMfaEnrollment) {
        this.loading = true;
        this.authApi.mfaPreauthSetup(response.preAuthToken).pipe(
          finalize(() => {
            this.loading = false;
            this.cdr.detectChanges();
          })
        ).subscribe({
          next: (setup) => {
            this.mfaSetup = setup;
            this.cdr.detectChanges();
          },
          error: (error) => {
            this.error = apiErrorMessage(error, 'No pudimos iniciar la configuración MFA.');
          }
        });
      }
      return;
    }
    this.completeSession(response);
  }

  private completeSession(session: Session): void {
    this.session.save(session);
    void this.router.navigate([
      session.requiresPasswordChange ? '/cambiar-clave' : '/inicio'
    ]);
  }
}
