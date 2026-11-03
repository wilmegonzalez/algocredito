import {FinancialOperatorSummaryComponent} from '../../../shared/ui/financial-operator-summary.component';
import { UnsavedChangesService } from '../../../shared/services/unsaved-changes.service';
import { UnsavedChangesDirective } from '../../../shared/ui/unsaved-changes.directive';
import { AppDatePipe } from '../../../shared/format/format.pipes';
import { CommonModule } from '@angular/common';
import { applyMask } from '../../../shared/utils/input-mask';
import {
  detectMode,
  modeDescription,
  modeLabel,
  policiesForMode,
  type OperatingMode
} from '../domain/operating-mode';
import {
  ChangeDetectorRef,
  ViewChild,
  Component,
  DestroyRef,
  inject,
  OnInit,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule, NgForm } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';
import { finalize } from 'rxjs';
import {
  LucideBadgeCheck as BadgeCheck,
  LucideBuilding2 as Building2,
  LucideClock3 as Clock3,
  LucideCircleDollarSign as CircleDollarSign,
  LucideFileCheck2 as FileCheck2,
  LucideInfo as Info,
  LucideLandmark as Landmark,
  LucideSave as Save,
  LucideShieldCheck as ShieldCheck
} from '@lucide/angular';
import { ConfirmationService } from '../../../core/confirmation.service';
import { IconComponent } from '../../../shared/ui/icon.component';
import { InputMaskDirective } from '../../../shared/ui/input-mask.directive';
import { AmountInputDirective } from '../../../shared/ui/amount-input.directive';
import { smtpPortWarning } from '../domain/smtp-port-advice';
import type { CompanySettings, EmailSettings } from '../models/organization.models';
import { DOMINICAN_PROVINCES } from '../domain/dominican-provinces';
import { SessionService } from '../../../core/session.service';
import { ToastService } from '../../../core/toast.service';
import { apiErrorMessage } from '../../../shared/utils/ui-error';
import { AuthApiService } from '../../auth/data-access/auth-api.service';
import { OrganizationApiService } from '../data-access/organization-api.service';
import {
  COMPANY_ACCESS_DAY_OPTIONS,
  canSaveCompanyMfaPolicy,
  companyAccessDaysAfterToggle,
  companyMfaPolicyConfirmation,
  companyMfaPolicyRequest,
  companySettingsAfterMfaPolicy,
  companySettingsConfirmation,
  companySettingsErrorMessage,
  companySettingsMoney,
  companySettingsUpdatePayload,
  companySettingsValidationError,
  createCompanySettingsForm,
  createEmptyCompanySettingsForm,
  hasCompanyAccessDay,
  sessionWithCompanySettings
} from '../domain/company-settings-page.logic';
import type {
  CompanySettingsForm,
  CompanySettingsNavigationItem,
  CompanySettingsSection
} from '../domain/company-settings-page.types';

import { PageHeaderComponent } from '../../../shared/ui/page-header.component';

@Component({
  standalone: true,
  imports: [FinancialOperatorSummaryComponent,UnsavedChangesDirective,
    AppDatePipe, PageHeaderComponent, CommonModule, FormsModule, IconComponent,
    InputMaskDirective, AmountInputDirective
  ],
  templateUrl: './company-settings.page.html',
  styleUrl: './company-settings.page.scss'
})
export class CompanySettingsPage implements OnInit {
  private readonly authApi = inject(AuthApiService);
  private readonly organizationApi = inject(OrganizationApiService);
  private readonly session = inject(SessionService);
  private readonly confirmation = inject(ConfirmationService);
  private readonly toast = inject(ToastService);
  private readonly unsaved = inject(UnsavedChangesService);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly destroyRef = inject(DestroyRef);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  readonly icons = {
    BadgeCheck, Building2, Clock3, CircleDollarSign, FileCheck2,
    Info, Landmark, Save, ShieldCheck
  };
  // ---------------------------------------------------------------------
  // Modo de operación
  // ---------------------------------------------------------------------

  get currentMode(): OperatingMode {
    return detectMode({
      requireClientDocument: this.model.requireClientDocument ?? false,
      requireClientEmail: this.model.requireClientEmail ?? false,
      requireClientAddress: this.model.requireClientAddress ?? false,
      requireClientApproval: this.model.requireClientApproval ?? false,
      requireLoanApproval: this.model.requireLoanApproval ?? false,
      // El formulario admite indefinido mientras carga; para decidir el modo
      // se lee como «no exigido», que es lo que muestra el interruptor.
      requireIdentityDocumentForDisbursement:
        this.model.requireIdentityDocumentForDisbursement ?? false,
      requireSignedContractForDisbursement:
        this.model.requireSignedContractForDisbursement ?? false,
      requireSignedContractCopyForDisbursement:
        this.model.requireSignedContractCopyForDisbursement ?? false
    });
  }

  get modeName(): string { return modeLabel(this.currentMode); }
  get modeExplanation(): string { return modeDescription(this.currentMode); }

  /**
   * Mueve los interruptores del formulario, sin guardar.
   *
   * Guardar sigue siendo un acto deliberado: elegir un modo por error no
   * debe cambiar en el acto las exigencias de una empresa en producción.
   */
  applyMode(mode: OperatingMode): void {
    if (!this.canManage) return;
    const policies = policiesForMode(mode);
    if (!policies) return;
    this.model.requireClientDocument = policies.requireClientDocument;
    this.model.requireClientEmail = policies.requireClientEmail;
    this.model.requireClientAddress = policies.requireClientAddress;
    this.model.requireClientApproval = policies.requireClientApproval;
    this.model.requireLoanApproval = policies.requireLoanApproval;
    this.model.requireIdentityDocumentForDisbursement =
      policies.requireIdentityDocumentForDisbursement;
    this.model.requireSignedContractForDisbursement =
      policies.requireSignedContractForDisbursement;
    this.model.requireSignedContractCopyForDisbursement =
      policies.requireSignedContractCopyForDisbursement;
  }

  readonly accessDayOptions = COMPANY_ACCESS_DAY_OPTIONS;
  /** Las 32 provincias de RD, para el selector de ubicación. */
  readonly provinces = DOMINICAN_PROVINCES;

  settings: CompanySettings | null = null;

  /** Identidad declarada al registrarse: tipo de cliente y documento fijos entre sí. */
  get identityDeclared(): boolean { return Boolean(this.settings?.identityDeclaredAt); }
  get identityLocked(): boolean { return Boolean(this.settings?.identityLocked || this.identityDeclared); }
  /** Regreso dentro de AlgoCrédito a la pantalla que envió aquí (solo destinos conocidos). */
  get returnUrl(): string | null {
    const target = this.route.snapshot.queryParamMap.get('returnTo');
    return target && /^\/configuracion\/cuentas(\?[\w=&-]*)?$/.test(target) ? target : null;
  }
  goBack(): void { if (this.returnUrl) void this.router.navigateByUrl(this.returnUrl); }
  get requiresLegalName(): boolean { return this.identityDeclared || Boolean(this.model.taxId?.trim()); }
  get customerTypeLabel(): string { return this.model.entityType === 'PERSON' ? 'Persona física' : 'Empresa'; }
  get documentTypeLabel(): string { return this.model.taxIdType === 'CEDULA' ? 'Cédula' : this.model.taxIdType === 'RNC' ? 'RNC' : 'Sin identificación fiscal'; }
  get documentDisplay(): string {
    const value = this.model.taxId ?? '';
    return this.model.taxIdType && value ? applyMask(value, this.model.taxIdType) : '—';
  }
  /** Con identidad declarada, el tipo de documento sigue al tipo de cliente. */
  syncDocumentType(): void {
    if (!this.identityDeclared) return;
    const next = this.model.entityType === 'PERSON' ? 'CEDULA' : 'RNC';
    if (this.model.taxIdType !== next) {
      this.model.taxIdType = next;
      this.model.taxId = '';
    }
  }
  model: CompanySettingsForm = createEmptyCompanySettingsForm();
  loading = true;
  saving = false;
  savingMfaPolicy = false;
  loadError = '';
  error = '';
  mfaPolicyError = '';
  mfaPolicyTarget = false;
  mfaPolicyPassword = '';
  mfaPolicyCode = '';
  @ViewChild('settingsForm') private form?: NgForm;

  // --- Servidor de correo saliente -----------------------------------
  emailSettings: EmailSettings | null = null;
  emailForm = {
    host: '', port: 587, secure: false, username: '', password: '',
    fromName: '', fromEmail: ''
  };
  emailTestTo = '';
  savingEmail = false;
  testingEmail = false;
  emailError = '';
  emailSettingsLoaded = false;
  activeSection: CompanySettingsSection = 'company';

  readonly sections: readonly CompanySettingsNavigationItem[] = [
    { id: 'company', label: 'Empresa', description: 'Identidad y modalidad operativa' },
    { id: 'customers', label: 'Clientes', description: 'Requisitos y aprobación' },
    { id: 'credit', label: 'Crédito', description: 'Préstamos, contratos y pagos' },
    { id: 'security', label: 'Seguridad', description: 'Sesiones, horario y MFA' },
    { id: 'communications', label: 'Comunicaciones', description: 'Correo y documentos' }
  ];

  get activeSectionDescription(): string {
    return this.sections.find((section) => section.id === this.activeSection)?.description ?? '';
  }

  ngOnInit(): void {
    this.load();
    this.route.queryParamMap.pipe(
      takeUntilDestroyed(this.destroyRef)
    ).subscribe((params) => {
      const requested = params.get('vista');
      this.activateSection(this.isSection(requested) ? requested : 'company');
    });
  }

  selectSection(section: CompanySettingsSection): void {
    if (!this.isSection(section)) return;
    this.activateSection(section);
    void this.router.navigate([], {
      relativeTo: this.route,
      queryParams: { vista: section === 'company' ? null : section },
      queryParamsHandling: 'merge'
    });
  }

  private activateSection(section: CompanySettingsSection): void {
    this.activeSection = section;
    if (section === 'communications') this.loadEmailSettings();
  }

  private isSection(value: string | null): value is CompanySettingsSection {
    return this.sections.some((section) => section.id === value);
  }

  private loadEmailSettings(): void {
    if (this.emailSettingsLoaded) return;
    this.emailSettingsLoaded = true;
    this.organizationApi.emailSettings().subscribe({
      next: (response) => {
        this.emailSettings = response.settings;
        if (response.settings) {
          this.emailForm = {
            host: response.settings.host,
            port: response.settings.port,
            secure: response.settings.secure,
            username: response.settings.username ?? '',
            // La contraseña nunca llega del backend: se deja vacía y solo se
            // envía cuando el usuario escribe una nueva.
            password: '',
            fromName: response.settings.fromName,
            fromEmail: response.settings.fromEmail
          };
        }
        this.cdr.markForCheck();
      },
      // Sin permiso o sin configuración todavía, la sección arranca vacía.
      error: () => {
        this.emailSettings = null;
        this.emailSettingsLoaded = false;
      }
    });
  }

  /** Aviso cuando el puerto y la casilla de cifrado no pueden funcionar. */
  get smtpPortWarning(): string {
    return smtpPortWarning(this.emailForm.port, this.emailForm.secure);
  }

  saveEmailSettings(): void {
    if (this.savingEmail) return;
    this.savingEmail = true;
    this.emailError = '';
    this.organizationApi.saveEmailSettings({
      host: this.emailForm.host,
      port: this.emailForm.port,
      secure: this.emailForm.secure,
      username: this.emailForm.username || undefined,
      password: this.emailForm.password || undefined,
      fromName: this.emailForm.fromName,
      fromEmail: this.emailForm.fromEmail
    }).pipe(finalize(() => {
      this.savingEmail = false;
      this.cdr.markForCheck();
    })).subscribe({
      next: () => {
        this.emailForm.password = '';
        this.emailSettingsLoaded = false;
        this.toast.success('Servidor de correo guardado. Envía una prueba para validarlo.');
        this.loadEmailSettings();
      },
      error: (cause: unknown) => {
        this.emailError = apiErrorMessage(
          cause, 'No fue posible guardar el servidor de correo.'
        );
      }
    });
  }

  testEmailSettings(): void {
    if (this.testingEmail || !this.emailTestTo) return;
    this.testingEmail = true;
    this.emailError = '';
    this.organizationApi.testEmailSettings(this.emailTestTo).pipe(
      finalize(() => {
        this.testingEmail = false;
        this.cdr.markForCheck();
      })
    ).subscribe({
      next: () => {
        this.toast.success('Correo de prueba enviado correctamente.');
        this.emailSettingsLoaded = false;
        this.loadEmailSettings();
      },
      error: (cause: unknown) => {
        this.emailError = apiErrorMessage(
          cause, 'No fue posible enviar el correo de prueba.'
        );
        // La prueba fallida queda registrada en el backend: se recarga.
        this.emailSettingsLoaded = false;
        this.loadEmailSettings();
      }
    });
  }

  get canReviewOperator(): boolean { return this.canManage && this.session.hasPermission('accounts.view'); }

  get canManage(): boolean {
    return this.session.hasPermission('organization.manage');
  }

  get canManageMfa(): boolean {
    return this.session.hasPermission('organization.mfa.policy');
  }

  load(): void {
    this.loading = true;
    this.loadError = '';
    this.organizationApi.organizationSettings().pipe(finalize(() => {
      this.loading = false;
      this.cdr.detectChanges();
    })).subscribe({
      next: (settings) => {
        this.settings = settings;
        this.mfaPolicyTarget = settings.requireMfaForAllUsers;
        this.model = createCompanySettingsForm(settings);
      },
      error: (error) => {
        this.loadError = companySettingsErrorMessage(
          error,
          'No pudimos cargar la configuración.'
        );
      }
    });
  }

  /**
   * Guarda la configuración.
   *
   * Se llama igual desde el botón de la cabecera que desde el envío del
   * formulario: hay una sola forma de guardar, y el motivo del cambio se pide
   * en la confirmación —junto al resumen de lo que va a cambiar— en vez de
   * vivir en un recuadro al final de la pantalla.
   */
  async save(): Promise<void> {
    if (!this.canManage || this.saving) return;
    const validationError = companySettingsValidationError(
      this.form?.invalid ?? false,
      this.model
    );
    if (validationError) {
      this.form?.control.markAllAsTouched();
      this.error = validationError;
      this.cdr.detectChanges();
      return;
    }
    const reason = await this.confirmation.askReason({
      ...companySettingsConfirmation(this.settings, this.model),
      reason: {
        label: 'Motivo del cambio *',
        placeholder: 'Explica por qué se actualizan estas políticas.',
        hint: 'Se conserva junto a la nueva versión y queda en la auditoría.',
        minLength: 1,
        maxLength: 1000
      }
    });
    if (reason === null) return;
    this.model.policyChangeReason = reason;
    this.saving = true;
    this.error = '';
    this.organizationApi.updateOrganizationSettings(
      companySettingsUpdatePayload(this.model) as Omit<
        CompanySettings,
        'id' | 'updatedAt'
      >
    ).pipe(finalize(() => {
      this.saving = false;
      this.cdr.detectChanges();
    })).subscribe({
      next: (settings) => {
        this.settings = settings;
        const current = this.session.session();
        if (current) {
          this.session.save(sessionWithCompanySettings(current, settings));
        }
        this.unsaved.markAllSaved();
        this.toast.success('La configuración de la empresa se actualizó correctamente.');
        this.model.policyChangeReason = '';
      },
      error: (error) => {
        this.error = companySettingsErrorMessage(
          error,
          'No pudimos guardar la configuración.'
        );
      }
    });
  }

  async saveMfaPolicy(form: NgForm): Promise<void> {
    if (!canSaveCompanyMfaPolicy(
      this.settings,
      this.canManageMfa,
      form.invalid,
      this.savingMfaPolicy,
      this.mfaPolicyTarget
    )) {
      form.control.markAllAsTouched();
      return;
    }
    const confirmed = await this.confirmation.ask(
      companyMfaPolicyConfirmation(this.mfaPolicyTarget)
    );
    if (!confirmed) return;
    this.savingMfaPolicy = true;
    this.mfaPolicyError = '';
    const request = companyMfaPolicyRequest(
      this.mfaPolicyTarget,
      this.mfaPolicyPassword,
      this.mfaPolicyCode
    );
    this.authApi.updateMfaPolicy(
      request.requireMfaForAllUsers,
      request.currentPassword,
      request.code
    ).pipe(finalize(() => {
      this.savingMfaPolicy = false;
      this.cdr.detectChanges();
    })).subscribe({
      next: (result) => {
        if (this.settings) {
          this.settings = companySettingsAfterMfaPolicy(
            this.settings,
            result.requireMfaForAllUsers
          );
        }
        this.mfaPolicyPassword = '';
        this.mfaPolicyCode = '';
        this.toast.success('La política MFA se actualizó correctamente.');
      },
      error: (error) => {
        this.mfaPolicyError = companySettingsErrorMessage(
          error,
          'No pudimos actualizar la política MFA.'
        );
      }
    });
  }

  money(value: number): string {
    return companySettingsMoney(value, this.model.currency);
  }

  hasAccessDay(day: number): boolean {
    return hasCompanyAccessDay(this.model.accessDays, day);
  }

  toggleAccessDay(day: number, checked: boolean): void {
    if (!this.canManage) return;
    this.model.accessDays = companyAccessDaysAfterToggle(
      this.model.accessDays,
      day,
      checked
    );
    this.error = '';
  }
}
