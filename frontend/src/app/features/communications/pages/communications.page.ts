import { ChangeDetectorRef, Component, DestroyRef, OnInit, inject } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { finalize } from 'rxjs';
import { SessionService } from '../../../core/session.service';
import { AppDatePipe } from '../../../shared/format/format.pipes';
import { PageHeaderComponent } from '../../../shared/ui/page-header.component';
import { ToastService } from '../../../core/toast.service';
import { apiErrorMessage } from '../../../shared/utils/ui-error';
import { OrganizationApiService } from '../../organization/data-access/organization-api.service';
import { smtpPortWarning } from '../../organization/domain/smtp-port-advice';
import type { EmailSettings } from '../../organization/models/organization.models';
import { CommunicationsApiService } from '../communications-api.service';
import {
  COMMUNICATION_GROUP_LABELS,
  COMMUNICATION_STATUS_LABELS,
  SMTP_PRESETS,
  type CommunicationEvent,
  type CommunicationHistory,
  type CommunicationHistoryItem,
  type CommunicationSettings,
  type CommunicationStatus
} from '../communications.models';

type Section = 'service' | 'events' | 'templates' | 'history';
const SECTIONS: readonly Section[] = ['service', 'events', 'templates', 'history'];

/** Configuración → Notificaciones y comunicaciones. El servidor decide y valida. */
@Component({
  standalone: true,
  imports: [FormsModule, RouterLink, AppDatePipe, PageHeaderComponent],
  templateUrl: './communications.page.html',
  styleUrl: './communications.page.scss'
})
export class CommunicationsPage implements OnInit {
  private readonly api = inject(CommunicationsApiService);
  private readonly organizationApi = inject(OrganizationApiService);
  private readonly session = inject(SessionService);
  private readonly toast = inject(ToastService);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly destroy = inject(DestroyRef);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);

  readonly statusLabels = COMMUNICATION_STATUS_LABELS;
  readonly groupLabels = COMMUNICATION_GROUP_LABELS;
  readonly groups = ['LOANS', 'SAVINGS', 'REMINDERS'] as const;
  readonly presets = SMTP_PRESETS;
  readonly statuses = Object.keys(COMMUNICATION_STATUS_LABELS) as CommunicationStatus[];

  section: Section = 'events';

  // Servicio de correo
  emailEnabled = false;
  emailSettings: EmailSettings | null = null;
  emailLoading = false;
  emailLoadError = '';
  emailError = '';
  emailNotice = '';
  emailForm = { host: '', port: 587, secure: false, username: '', password: '', fromName: '', fromEmail: '' };
  presetId = 'other';
  testTo = '';
  savingEmail = false;
  testingEmail = false;
  verifyingEmail = false;
  togglingEmail = false;

  // Avisos y plantillas
  settings: CommunicationSettings | null = null;
  settingsLoading = false;
  settingsError = '';
  savingEvent = '';
  selectedCode = '';
  subject = '';
  body = '';
  previewText = '';
  previewSubject = '';
  templateError = '';
  savingTemplate = false;

  // Historial
  history: CommunicationHistory | null = null;
  historyLoading = false;
  historyError = '';
  historyPage = 1;
  historyStatus: CommunicationStatus | '' = '';
  historyEvent = '';
  resending = '';

  get canManageRules(): boolean { return this.session.hasPermission('notifications.manage'); }
  get canViewEmail(): boolean { return this.session.hasPermission('organization.view'); }
  get canManageEmail(): boolean { return this.session.hasPermission('organization.manage'); }
  get canManageTeamRules(): boolean { return this.session.hasPermission('notifications.view'); }
  get smtpWarning(): string { return smtpPortWarning(this.emailForm.port, this.emailForm.secure); }
  get selected(): CommunicationEvent | undefined { return this.settings?.events.find((event) => event.code === this.selectedCode); }
  get totalHistoryPages(): number {
    const pagination = this.history?.pagination;
    return pagination ? Math.max(1, Math.ceil(pagination.total / pagination.limit)) : 1;
  }

  ngOnInit(): void {
    const requested = this.route.snapshot.queryParamMap.get('seccion') as Section | null;
    const initial = requested && SECTIONS.includes(requested) ? requested : (this.canManageRules ? 'events' : 'service');
    this.open(initial, false);
  }

  eventsOf(group: CommunicationEvent['group']): CommunicationEvent[] {
    return this.settings?.events.filter((event) => event.group === group) ?? [];
  }

  open(section: Section, navigate = true): void {
    this.section = section;
    if (navigate) void this.router.navigate([], { queryParams: { seccion: section }, replaceUrl: true });
    if (section === 'service' && this.canViewEmail && !this.emailSettings && !this.emailLoading) this.loadEmail();
    if ((section === 'events' || section === 'templates') && this.canManageRules && !this.settings && !this.settingsLoading) this.loadSettings();
    if (section === 'history' && this.canManageRules) this.loadHistory();
  }

  // ------------------------------------------------------------ Servicio de correo
  loadEmail(): void {
    this.emailLoading = true;
    this.emailLoadError = '';
    this.organizationApi.emailSettings().pipe(
      finalize(() => { this.emailLoading = false; this.cdr.markForCheck(); }),
      takeUntilDestroyed(this.destroy)
    ).subscribe({
      next: (response) => {
        this.emailEnabled = response.enabled;
        this.emailSettings = response.settings;
        if (response.settings) {
          const { host, port, secure, username, fromName, fromEmail } = response.settings;
          this.emailForm = { host, port, secure, username: username ?? '', password: '', fromName, fromEmail };
          this.presetId = this.presets.find((preset) => preset.host === host)?.id ?? 'other';
        }
      },
      error: (cause: unknown) => { this.emailLoadError = apiErrorMessage(cause, 'No pudimos cargar el servicio de correo.'); }
    });
  }

  applyPreset(id: string): void {
    this.presetId = id;
    const preset = this.presets.find((item) => item.id === id);
    if (!preset || !preset.host) return;
    this.emailForm = { ...this.emailForm, host: preset.host, port: preset.port, secure: preset.secure };
  }

  setEmailEnabled(enabled: boolean): void {
    this.togglingEmail = true;
    this.emailError = '';
    this.organizationApi.setEmailEnabled(enabled).pipe(
      finalize(() => { this.togglingEmail = false; this.cdr.markForCheck(); }),
      takeUntilDestroyed(this.destroy)
    ).subscribe({
      next: (result) => {
        this.emailEnabled = result.enabled;
        if (this.settings) this.settings = { ...this.settings, outbound: { ...this.settings.outbound, enabled: result.enabled, ready: result.enabled && this.settings.outbound.configured } };
      },
      error: (cause: unknown) => { this.emailError = apiErrorMessage(cause, 'No pudimos cambiar el correo saliente.'); }
    });
  }

  saveEmail(): void {
    if (this.savingEmail) return;
    this.savingEmail = true;
    this.emailError = '';
    this.emailNotice = '';
    this.organizationApi.saveEmailSettings({
      host: this.emailForm.host,
      port: this.emailForm.port,
      secure: this.emailForm.secure,
      username: this.emailForm.username || undefined,
      password: this.emailForm.password || undefined,
      fromName: this.emailForm.fromName,
      fromEmail: this.emailForm.fromEmail
    }).pipe(
      finalize(() => { this.savingEmail = false; this.cdr.markForCheck(); }),
      takeUntilDestroyed(this.destroy)
    ).subscribe({
      next: () => {
        this.emailForm.password = '';
        this.settings = null;
        this.toast.success('Servidor de correo guardado. Pruébalo para confirmar que funciona.');
        this.loadEmail();
      },
      error: (cause: unknown) => { this.emailError = apiErrorMessage(cause, 'No pudimos guardar el servidor de correo.'); }
    });
  }

  verifyEmail(): void {
    if (this.verifyingEmail) return;
    this.verifyingEmail = true;
    this.emailError = '';
    this.emailNotice = '';
    this.organizationApi.verifyEmailSettings().pipe(
      finalize(() => { this.verifyingEmail = false; this.cdr.markForCheck(); }),
      takeUntilDestroyed(this.destroy)
    ).subscribe({
      next: () => { this.emailNotice = 'La conexión funciona: el servidor aceptó el cifrado y las credenciales. No se envió ningún correo.'; },
      error: (cause: unknown) => { this.emailError = apiErrorMessage(cause, 'No pudimos conectar con el servidor de correo.'); }
    });
  }

  testEmail(): void {
    if (this.testingEmail || !this.testTo) return;
    this.testingEmail = true;
    this.emailError = '';
    this.emailNotice = '';
    this.organizationApi.testEmailSettings(this.testTo).pipe(
      finalize(() => { this.testingEmail = false; this.cdr.markForCheck(); }),
      takeUntilDestroyed(this.destroy)
    ).subscribe({
      next: () => {
        this.emailNotice = 'El servidor aceptó el correo de prueba. Revisa que haya llegado a esa bandeja, también en correo no deseado.';
        this.loadEmail();
      },
      error: (cause: unknown) => {
        this.emailError = apiErrorMessage(cause, 'No pudimos enviar el correo de prueba.');
        this.loadEmail();
      }
    });
  }

  // -------------------------------------------------------------- Avisos y plantillas
  loadSettings(): void {
    this.settingsLoading = true;
    this.settingsError = '';
    this.api.settings().pipe(
      finalize(() => { this.settingsLoading = false; this.cdr.markForCheck(); }),
      takeUntilDestroyed(this.destroy)
    ).subscribe({
      next: (settings) => {
        this.settings = settings;
        this.selectTemplate(this.selectedCode || settings.events[0]?.code || '');
      },
      error: (cause: unknown) => { this.settingsError = apiErrorMessage(cause, 'No pudimos cargar los avisos.'); }
    });
  }

  private saveEvent(event: CommunicationEvent, changes: Partial<Pick<CommunicationEvent, 'enabled' | 'reminderDays' | 'subjectTemplate' | 'bodyTemplate'>>, done?: () => void) {
    const next = { ...event, ...changes };
    this.savingEvent = event.code;
    return this.api.saveRule(event.code, {
      enabled: next.enabled,
      reminderDays: next.reminderDays,
      subjectTemplate: next.subjectTemplate,
      bodyTemplate: next.bodyTemplate,
      expectedVersion: event.version
    }).pipe(
      finalize(() => { this.savingEvent = ''; done?.(); this.cdr.markForCheck(); }),
      takeUntilDestroyed(this.destroy)
    );
  }

  private applySaved(event: CommunicationEvent, changes: Partial<CommunicationEvent>, version: number): void {
    if (!this.settings) return;
    this.settings = { ...this.settings, events: this.settings.events.map((item) => item.code === event.code ? { ...item, ...changes, version } : item) };
  }

  setEnabled(event: CommunicationEvent, enabled: boolean): void {
    this.saveEvent(event, { enabled }).subscribe({
      next: (saved) => {
        this.applySaved(event, { enabled }, saved.version);
        this.toast.success(enabled ? `«${event.label}» activado. Solo se enviará lo que ocurra desde ahora.` : `«${event.label}» desactivado.`);
      },
      error: (cause: unknown) => {
        this.toast.error(apiErrorMessage(cause, 'No pudimos guardar el aviso.'));
        this.loadSettings();
      }
    });
  }

  setReminderDays(event: CommunicationEvent, value: number): void {
    const days = Math.min(60, Math.max(0, Math.trunc(Number(value) || 0)));
    this.saveEvent(event, { reminderDays: days }).subscribe({
      next: (saved) => this.applySaved(event, { reminderDays: days }, saved.version),
      error: (cause: unknown) => {
        this.toast.error(apiErrorMessage(cause, 'No pudimos guardar los días.'));
        this.loadSettings();
      }
    });
  }

  selectTemplate(code: string): void {
    this.selectedCode = code;
    const event = this.settings?.events.find((item) => item.code === code);
    this.subject = event?.subjectTemplate ?? event?.defaultSubject ?? '';
    this.body = event?.bodyTemplate ?? event?.defaultBody ?? '';
    this.previewText = '';
    this.previewSubject = '';
    this.templateError = '';
  }

  insertVariable(name: string): void {
    this.body = `${this.body}{{${name}}}`;
  }

  restoreDefault(): void {
    const event = this.selected;
    if (!event) return;
    this.subject = event.defaultSubject;
    this.body = event.defaultBody;
  }

  preview(): void {
    const event = this.selected;
    if (!event) return;
    this.templateError = '';
    this.api.preview(event.code, this.subject, this.body).pipe(takeUntilDestroyed(this.destroy)).subscribe({
      next: (result) => {
        this.templateError = result.problems[0]?.message ?? '';
        this.previewSubject = result.subject ?? '';
        this.previewText = result.text ?? '';
        this.cdr.markForCheck();
      },
      error: (cause: unknown) => { this.templateError = apiErrorMessage(cause, 'No pudimos generar la vista previa.'); this.cdr.markForCheck(); }
    });
  }

  saveTemplate(): void {
    const event = this.selected;
    if (!event || this.savingTemplate) return;
    this.savingTemplate = true;
    this.templateError = '';
    const custom = {
      subjectTemplate: this.subject.trim() === event.defaultSubject ? null : this.subject,
      bodyTemplate: this.body.trim() === event.defaultBody ? null : this.body
    };
    this.saveEvent(event, custom, () => { this.savingTemplate = false; }).subscribe({
      next: (saved) => {
        this.applySaved(event, custom, saved.version);
        this.toast.success('Plantilla guardada.');
      },
      error: (cause: unknown) => { this.templateError = apiErrorMessage(cause, 'No pudimos guardar la plantilla.'); }
    });
  }

  // -------------------------------------------------------------------- Historial
  loadHistory(page = this.historyPage): void {
    this.historyPage = page;
    this.historyLoading = true;
    this.historyError = '';
    if (!this.settings && !this.settingsLoading) this.loadSettings();
    this.api.history({ page, status: this.historyStatus, eventCode: this.historyEvent }).pipe(
      finalize(() => { this.historyLoading = false; this.cdr.markForCheck(); }),
      takeUntilDestroyed(this.destroy)
    ).subscribe({
      next: (history) => { this.history = history; },
      error: (cause: unknown) => { this.history = null; this.historyError = apiErrorMessage(cause, 'No pudimos cargar el historial.'); }
    });
  }

  applyFilters(): void {
    this.loadHistory(1);
  }

  resend(item: CommunicationHistoryItem): void {
    if (this.resending) return;
    this.resending = item.id;
    this.api.resend(item.id).pipe(
      finalize(() => { this.resending = ''; this.cdr.markForCheck(); }),
      takeUntilDestroyed(this.destroy)
    ).subscribe({
      next: () => { this.toast.success('Reenvío en cola.'); this.loadHistory(); },
      error: (cause: unknown) => { this.toast.error(apiErrorMessage(cause, 'No pudimos reenviar este correo.')); }
    });
  }
}
