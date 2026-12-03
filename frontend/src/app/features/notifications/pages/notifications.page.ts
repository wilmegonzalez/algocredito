import { PaginationBarComponent } from '../../../shared/ui/pagination-bar.component';
import { AppDatePipe } from '../../../shared/format/format.pipes';
import { QuantityPipe } from '../../../shared/format/format.pipes';
import { CommonModule } from '@angular/common';
import { ChangeDetectorRef, Component, inject, OnInit } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { Subscription, finalize } from 'rxjs';
import {
  LucideBell as Bell,
  LucideBadgeDollarSign as BadgeDollarSign,
  LucideBriefcaseBusiness as BriefcaseBusiness,
  LucideCheckCheck as CheckCheck,
  LucideChevronLeft as ChevronLeft,
  LucideChevronRight as ChevronRight,
  LucideExternalLink as ExternalLink,
  LucideShieldCheck as ShieldCheck,
  LucideSettings2 as Settings2,
  LucideUsersRound as UsersRound,
  LucideX as X
} from '@lucide/angular';
import { IconComponent } from '../../../shared/ui/icon.component';
import { PageHeaderComponent } from '../../../shared/ui/page-header.component';
import type {
  AppNotification,
  NotificationAudience,
  NotificationEventSetting,
  NotificationSettingsResponse, NotificationCategory } from '../models/notifications.models';
import { SessionService } from '../../../core/session.service';
import { ToastService } from '../../../core/toast.service';
import { NotificationStateService } from '../application/notification-state.service';
import { NotificationsApiService } from '../data-access/notifications-api.service';
import {
  createNotificationListQuery,
  createNotificationsPageState
} from '../domain/notifications-page.factories';
import {
  addNotificationAudience,
  notificationAudienceFromSelection,
  notificationAudienceKey,
  notificationAudienceLabel,
  notificationListView,
  notificationPreferenceUpdate,
  notificationSettingUpdate,
  notificationsMarkedRead,
  removeNotificationAudience
} from '../domain/notifications-page.mappers';
import {
  notificationApiErrorMessage,
  notificationReadAt
} from '../domain/notifications-page.normalizers';
import {
  canMarkAllNotificationsRead,
  canOpenNotification,
  hasNotificationRecipientSelection,
  isNotificationConfigurationRoute,
  isNotificationUnread,
  supportsNotificationAdvance
} from '../domain/notifications-page.predicates';
import { notificationSettingValidationError } from '../domain/notifications-page.validators';

@Component({
  standalone: true,
  imports: [PaginationBarComponent, AppDatePipe, QuantityPipe, CommonModule, FormsModule, RouterLink, IconComponent, PageHeaderComponent],
  templateUrl: './notifications.page.html',
  styleUrl: './notifications.page.scss'
})
export class NotificationsPage implements OnInit {
  private readonly notificationsApi = inject(NotificationsApiService);
  private readonly session = inject(SessionService);
  private readonly router = inject(Router);
  private readonly toast = inject(ToastService);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly notificationState = inject(NotificationStateService);
  private readonly initialState = createNotificationsPageState();
  readonly configurationMode = isNotificationConfigurationRoute(this.router.url);
  readonly icons = {
    BadgeDollarSign,
    Bell,
    BriefcaseBusiness,
    CheckCheck,
    ChevronLeft,
    ChevronRight,
    ExternalLink,
    Settings2,
    ShieldCheck,
    UsersRound,
    X
  };
  hasComplianceTasks = false;
  hasCollateralTasks = false;
  items: AppNotification[] = this.initialState.items;
  settings: NotificationSettingsResponse | null = this.initialState.settings;
  recipientSelection = this.initialState.recipientSelection;
  page = this.initialState.page;
  total = this.initialState.total;
  totalPages = this.initialState.totalPages;
  unreadOnly = this.initialState.unreadOnly;
  /** Bandeja elegida: todo, lo que pide acción, lo informativo o lo de sistema. */
  category: NotificationCategory | '' = '';
  readonly categories: { value: NotificationCategory | ''; label: string }[] = [
    { value: '', label: 'Todas' },
    { value: 'ACTION', label: 'Requiere tu acción' },
    { value: 'INFO', label: 'Información' },
    { value: 'SYSTEM', label: 'Sistema' }
  ];
  loading = this.initialState.loading;
  error = this.initialState.error;
  openingId = this.initialState.openingId;
  markingAll = this.initialState.markingAll;
  settingsLoading = this.initialState.settingsLoading;
  savingEvent = this.initialState.savingEvent;
  settingsSection: NotificationSettingsSection = 'COLLECTIONS';
  private request?: Subscription;
  selectedEventType = '';

  setCategory(category: NotificationCategory | ''): void {
    if (category === this.category) return;
    this.category = category;
    this.page = 1;
    this.load();
  }

  get canManage(): boolean {
    return this.session.hasPermission('notifications.manage');
  }

  get unreadCount(): number {
    return this.notificationState.unreadCount();
  }

  get settingsEvents(): NotificationEventSetting[] {
    return (this.settings?.events ?? []).filter(
      (event) => notificationSettingsSection(event.eventType) === this.settingsSection
    );
  }

  get selectedSetting(): NotificationEventSetting | null {
    return this.settingsEvents.find((event) => event.eventType === this.selectedEventType)
      ?? this.settingsEvents[0]
      ?? null;
  }

  get enabledSettingsCount(): number {
    return (this.settings?.events ?? []).filter((event) => event.enabled).length;
  }

  get mandatorySettingsCount(): number {
    return (this.settings?.events ?? []).filter((event) => event.mandatory).length;
  }

  get personalSettingsCount(): number {
    return (this.settings?.events ?? []).filter((event) => event.personalEnabled).length;
  }

  ngOnInit(): void {
    if (this.configurationMode) {
      this.loadSettings();
    } else {
      this.load();
    }
  }

  /** Texto del estado vacío según la bandeja: «al día» no significa lo mismo en cada una. */
  get emptyCopy(): { title: string; body: string } {
    if (this.category === 'ACTION') {
      return { title: 'Nada pendiente de tu parte', body: this.unreadOnly
        ? 'No tienes avisos sin leer que requieran tu acción.'
        : 'No hay avisos que requieran tu acción.' };
    }
    if (this.unreadOnly) return { title: 'Estás al día', body: 'No tienes notificaciones sin leer en esta bandeja.' };
    return { title: 'Sin notificaciones', body: 'No hay notificaciones para mostrar en esta bandeja.' };
  }

  load(): void {
    // Cambiar de bandeja, de página o del filtro de no leídas cancela la
    // consulta anterior: una respuesta tardía no puede pintar otra bandeja.
    this.request?.unsubscribe();
    this.loading = true;
    this.hasComplianceTasks = false;
    this.hasCollateralTasks = false;
    this.error = '';
    const query = createNotificationListQuery(this.page, this.unreadOnly);
    this.request = this.notificationsApi.notifications(
      query.page,
      query.limit,
      query.unreadOnly,
      this.category
    ).pipe(
      finalize(() => {
        this.loading = false;
        this.cdr.detectChanges();
      })
    ).subscribe({
      next: (response) => {
        const view = notificationListView(response);
        this.items = view.items;
        this.hasComplianceTasks = response.hasComplianceTasks === true;
        this.hasCollateralTasks = response.hasCollateralTasks === true;
        this.notificationState.setFromServer(view.unreadCount, response.actionCount);
        this.total = view.total;
        this.totalPages = view.totalPages;
      },
      error: (error) => {
        this.error = notificationApiErrorMessage(
          error,
          'Inténtalo nuevamente.'
        );
      }
    });
  }

  loadSettings(): void {
    this.settingsLoading = true;
    this.notificationsApi.notificationSettings().pipe(
      finalize(() => {
        this.settingsLoading = false;
        this.cdr.detectChanges();
      })
    ).subscribe({
      next: (settings) => {
        this.settings = settings;
        this.selectSettingsSection(this.settingsSection);
      },
      error: (error) => this.toast.error(
        notificationApiErrorMessage(
          error,
          'No pudimos cargar la configuración.'
        )
      )
    });
  }

  open(item: AppNotification): void {
    if (!canOpenNotification(this.openingId)) return;
    this.openingId = item.id;
    this.notificationsApi.openNotification(item.id).pipe(
      finalize(() => {
        this.openingId = '';
        this.cdr.detectChanges();
      })
    ).subscribe({
      next: (result) => {
        const wasUnread = isNotificationUnread(item);
        item.readAt = notificationReadAt(
          item.readAt,
          new Date().toISOString()
        );
        if (wasUnread) {
          this.notificationState.markOneRead(true, item.category === 'ACTION');
        }
        void this.router.navigateByUrl(result.url);
      },
      error: (error) => {
        item.readAt = notificationReadAt(
          item.readAt,
          new Date().toISOString()
        );
        // El servidor la marcó leída si existía: se recalcula allí el contador.
        this.notificationState.refreshNow();
        this.toast.error(notificationApiErrorMessage(
          error,
          'El recurso ya no está disponible.'
        ));
      }
    });
  }

  markAllRead(): void {
    if (!canMarkAllNotificationsRead(this.markingAll, this.unreadCount)) return;
    this.markingAll = true;
    this.notificationsApi.markAllNotificationsRead().pipe(
      finalize(() => {
        this.markingAll = false;
        this.cdr.detectChanges();
      })
    ).subscribe({
      next: () => {
        const readAt = new Date().toISOString();
        this.items = notificationsMarkedRead(this.items, readAt);
        this.notificationState.markAllRead();
        this.toast.success('Todas las notificaciones quedaron leídas.');
      },
      error: () => this.toast.error('No pudimos actualizar las notificaciones.')
    });
  }

  go(page: number): void {
    this.page = page;
    this.load();
  }

  openSettingsPage(): void {
    void this.router.navigateByUrl('/configuracion/notificaciones');
  }

  selectSettingsSection(section: NotificationSettingsSection): void {
    this.settingsSection = section;
    this.selectedEventType = (this.settings?.events ?? []).find(
      (event) => notificationSettingsSection(event.eventType) === section
    )?.eventType ?? '';
  }

  selectSetting(eventType: string): void {
    this.selectedEventType = eventType;
  }

  supportsAdvance(eventType: string): boolean {
    return supportsNotificationAdvance(eventType);
  }

  audienceKey(audience: NotificationAudience): string {
    return notificationAudienceKey(audience);
  }

  audienceLabel(audience: NotificationAudience): string {
    return notificationAudienceLabel(audience, this.settings);
  }

  addAudience(event: NotificationEventSetting): void {
    const value = this.recipientSelection[event.eventType];
    if (!hasNotificationRecipientSelection(value)) return;
    const audience = notificationAudienceFromSelection(value);
    event.audiences = addNotificationAudience(event.audiences, audience);
    this.recipientSelection[event.eventType] = '';
  }

  removeAudience(event: NotificationEventSetting, audience: NotificationAudience): void {
    event.audiences = removeNotificationAudience(event.audiences, audience);
  }

  saveSetting(event: NotificationEventSetting): void {
    const validationError = notificationSettingValidationError(event);
    if (validationError) {
      this.toast.error(validationError);
      return;
    }
    const update = notificationSettingUpdate(event);
    this.savingEvent = update.eventType;
    this.notificationsApi.updateNotificationSetting(
      update.eventType,
      update.enabled,
      update.mandatory,
      update.advanceDays,
      update.audiences
    ).pipe(
      finalize(() => {
        this.savingEvent = '';
        this.cdr.detectChanges();
      })
    ).subscribe({
      next: () => this.toast.success(`Regla “${event.label}” actualizada.`),
      error: (error) => this.toast.error(
        notificationApiErrorMessage(error, 'No pudimos guardar la regla.')
      )
    });
  }

  savePreference(event: NotificationEventSetting): void {
    const update = notificationPreferenceUpdate(event);
    this.notificationsApi.updateNotificationPreference(
      update.eventType,
      update.enabled
    ).subscribe({
      next: () => this.toast.success('Preferencia personal actualizada.'),
      error: (error) => {
        event.personalEnabled = true;
        this.toast.error(
          notificationApiErrorMessage(
            error,
            'No pudimos guardar tu preferencia.'
          )
        );
        this.cdr.detectChanges();
      }
    });
  }
}

type NotificationSettingsSection = 'COLLECTIONS' | 'CREDIT' | 'PAYMENTS' | 'SECURITY' | 'OPERATIONS';

function notificationSettingsSection(eventType: string): NotificationSettingsSection {
  if (eventType === 'INSTALLMENT_DUE_SOON'
    || eventType === 'INSTALLMENT_OVERDUE'
    || eventType === 'COLLECTION_TASK_DUE'
    || eventType === 'PAYMENT_PROMISE_DUE') {
    return 'COLLECTIONS';
  }
  if (eventType === 'PAYMENT_RECEIVED' || eventType === 'PAYMENT_REVERSED') {
    return 'PAYMENTS';
  }
  if (eventType === 'PASSWORD_CHANGED'
    || eventType === 'MFA_CHANGED'
    || eventType === 'NEW_SESSION'
    || eventType === 'ROLE_PERMISSIONS_CHANGED') {
    return 'SECURITY';
  }
  if (eventType === 'OPERATIONAL_ALERT') return 'OPERATIONS';
  return 'CREDIT';
}
