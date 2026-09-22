import type {
  AppNotification,
  NotificationAudience,
  NotificationEventSetting,
  NotificationsResponse
} from '../models/notifications.models';
import {
  createNotificationListQuery,
  createNotificationsPageState
} from './notifications-page.factories';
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
} from './notifications-page.mappers';
import {
  notificationApiErrorMessage,
  notificationReadAt
} from './notifications-page.normalizers';
import {
  canMarkAllNotificationsRead,
  canOpenNotification,
  hasNotificationAudience,
  hasNotificationRecipientSelection,
  isNotificationConfigurationRoute,
  isNotificationUnread,
  supportsNotificationAdvance
} from './notifications-page.predicates';
import { notificationSettingValidationError } from './notifications-page.validators';

describe('notifications page domain', () => {
  it('crea estados iniciales frescos con los valores vigentes', () => {
    const state = createNotificationsPageState();
    const second = createNotificationsPageState();

    expect(state).toEqual({
      items: [],
      settings: null,
      recipientSelection: {},
      page: 1,
      total: 0,
      totalPages: 1,
      unreadOnly: false,
      loading: true,
      error: '',
      openingId: '',
      markingAll: false,
      settingsLoading: false,
      savingEvent: ''
    });
    expect(state.items).not.toBe(second.items);
    expect(state.recipientSelection).not.toBe(second.recipientSelection);
  });

  it('construye la consulta paginada sin normalizar sus entradas', () => {
    expect(createNotificationListQuery(7, true)).toEqual({
      page: 7,
      limit: 20,
      unreadOnly: true
    });
  });

  it('mapea la respuesta de listado exacta para la vista', () => {
    const response: NotificationsResponse = {
      items: [buildNotification()],
      unreadCount: 4,
      pagination: { page: 3, limit: 20, total: 47, totalPages: 3 }
    };

    const view = notificationListView(response);

    expect(view).toEqual({
      items: response.items,
      unreadCount: 4,
      total: 47,
      totalPages: 3
    });
    expect(view.items).toBe(response.items);
  });

  it('detecta el modo de configuración con el prefijo existente', () => {
    expect(isNotificationConfigurationRoute('/configuracion/notificaciones'))
      .toBeTrue();
    expect(isNotificationConfigurationRoute(
      '/configuracion/notificaciones?seccion=reglas'
    )).toBeTrue();
    expect(isNotificationConfigurationRoute('/notificaciones')).toBeFalse();
  });

  it('permite anticipación solo para los tres eventos vigentes', () => {
    expect(supportsNotificationAdvance('INSTALLMENT_DUE_SOON')).toBeTrue();
    expect(supportsNotificationAdvance('COLLECTION_TASK_DUE')).toBeTrue();
    expect(supportsNotificationAdvance('PAYMENT_PROMISE_DUE')).toBeTrue();
    expect(supportsNotificationAdvance('PAYMENT_RECEIVED')).toBeFalse();
  });

  it('construye claves y audiencias desde las selecciones exactas', () => {
    const role = notificationAudienceFromSelection('ROLE:role-1');
    const user = notificationAudienceFromSelection('USER:user-1');
    const owner = notificationAudienceFromSelection('TYPE:OWNER');

    expect(role).toEqual({ type: 'ROLE', roleId: 'role-1' });
    expect(user).toEqual({ type: 'USER', userId: 'user-1' });
    expect(owner).toEqual({ type: 'OWNER' });
    expect(notificationAudienceKey(role)).toBe('ROLE:role-1');
    expect(notificationAudienceKey(user)).toBe('USER:user-1');
    expect(notificationAudienceKey(owner)).toBe('TYPE:OWNER');
  });

  it('agrega sin duplicar y elimina audiencias por su clave', () => {
    const owner: NotificationAudience = { type: 'OWNER' };
    const role: NotificationAudience = { type: 'ROLE', roleId: 'role-1' };
    const original = [owner];

    expect(addNotificationAudience(original, role)).toEqual([owner, role]);
    expect(addNotificationAudience(original, owner)).toEqual([owner]);
    expect(removeNotificationAudience([owner, role], owner)).toEqual([role]);
    expect(original).toEqual([owner]);
    expect(hasNotificationAudience([owner, role], role)).toBeTrue();
    expect(hasNotificationAudience([owner], role)).toBeFalse();
  });

  it('resuelve etiquetas fijas, de rol y de usuario con sus fallbacks', () => {
    const directory = {
      roles: [{ id: 'role-1', code: 'COLLECTOR', name: 'Cobranza' }],
      users: [{ id: 'user-1', name: 'Ada', email: 'ada@example.com' }]
    };

    expect(notificationAudienceLabel({ type: 'OWNER' }, directory))
      .toBe('Propietario');
    expect(notificationAudienceLabel({ type: 'ADMIN' }, directory))
      .toBe('Administradores');
    expect(notificationAudienceLabel({ type: 'ASSIGNED_COLLECTOR' }, directory))
      .toBe('Cobrador asignado');
    expect(notificationAudienceLabel({ type: 'AFFECTED_USER' }, directory))
      .toBe('Usuario afectado');
    expect(notificationAudienceLabel({ type: 'ACTOR' }, directory))
      .toBe('Actor');
    expect(notificationAudienceLabel(
      { type: 'ROLE', roleId: 'role-1' },
      directory
    )).toBe('Rol: Cobranza');
    expect(notificationAudienceLabel(
      { type: 'USER', userId: 'user-1' },
      directory
    )).toBe('Ada');
    expect(notificationAudienceLabel(
      { type: 'ROLE', roleId: 'missing' },
      null
    )).toBe('Rol: Desconocido');
    expect(notificationAudienceLabel(
      { type: 'USER', userId: 'missing' },
      null
    )).toBe('Usuario');
  });

  it('valida únicamente la presencia visible de destinatarios', () => {
    const setting = buildSetting({ audiences: [] });
    expect(notificationSettingValidationError(setting))
      .toBe('Selecciona al menos un destinatario.');

    setting.audiences = [{ type: 'OWNER' }];
    setting.enabled = false;
    setting.mandatory = true;
    setting.advanceDays = 91;
    expect(notificationSettingValidationError(setting)).toBe('');
  });

  it('mapea reglas y preferencias sin alterar valores ni referencias', () => {
    const setting = buildSetting({
      eventType: 'PAYMENT_RECEIVED',
      enabled: false,
      mandatory: true,
      advanceDays: 91,
      personalEnabled: false,
      audiences: [{ type: 'ADMIN' }]
    });

    expect(notificationSettingUpdate(setting)).toEqual({
      eventType: 'PAYMENT_RECEIVED',
      enabled: false,
      mandatory: true,
      advanceDays: 91,
      audiences: setting.audiences
    });
    expect(notificationSettingUpdate(setting).audiences)
      .toBe(setting.audiences);
    expect(notificationPreferenceUpdate(setting)).toEqual({
      eventType: 'PAYMENT_RECEIVED',
      enabled: false
    });
  });

  it('marca lecturas con un solo instante y conserva timestamps previos', () => {
    const capturedAt = '2026-08-01T14:30:00.000Z';
    const previousAt = '2026-07-31T10:00:00.000Z';
    const unread = buildNotification({ id: 'unread' });
    const read = buildNotification({ id: 'read', readAt: previousAt });

    expect(notificationReadAt(undefined, capturedAt)).toBe(capturedAt);
    expect(notificationReadAt('', capturedAt)).toBe(capturedAt);
    expect(notificationReadAt(previousAt, capturedAt)).toBe(previousAt);
    expect(notificationsMarkedRead([unread, read], capturedAt)).toEqual([
      { ...unread, readAt: capturedAt },
      read
    ]);
    expect(unread.readAt).toBeUndefined();
  });

  it('normaliza errores con semántica de nullish y conserva mensaje vacío', () => {
    expect(notificationApiErrorMessage(
      { error: { message: 'Acceso rechazado.' } },
      'Alterno.'
    )).toBe('Acceso rechazado.');
    expect(notificationApiErrorMessage(
      { error: { message: '' } },
      'Alterno.'
    )).toBe('');
    expect(notificationApiErrorMessage({}, 'Alterno.')).toBe('Alterno.');
  });

  it('conserva los predicados de bloqueo, selección y lectura', () => {
    expect(canOpenNotification('')).toBeTrue();
    expect(canOpenNotification('notification-1')).toBeFalse();
    expect(canMarkAllNotificationsRead(false, 2)).toBeTrue();
    expect(canMarkAllNotificationsRead(true, 2)).toBeFalse();
    expect(canMarkAllNotificationsRead(false, 0)).toBeFalse();
    expect(hasNotificationRecipientSelection('TYPE:OWNER')).toBeTrue();
    expect(hasNotificationRecipientSelection('')).toBeFalse();
    expect(isNotificationUnread(buildNotification())).toBeTrue();
    expect(isNotificationUnread(buildNotification({ readAt: 'read' })))
      .toBeFalse();
  });
});

function buildNotification(
  overrides: Partial<AppNotification> = {}
): AppNotification {
  return {
    id: 'notification-1',
    eventType: 'PAYMENT_RECEIVED',
    title: 'Pago recibido',
    body: 'Se registró un pago.',
    metadata: {},
    createdAt: '2026-08-01T12:00:00.000Z',
    ...overrides
  };
}

function buildSetting(
  overrides: Partial<NotificationEventSetting> = {}
): NotificationEventSetting {
  return {
    eventType: 'INSTALLMENT_DUE_SOON',
    label: 'Cuota próxima',
    description: 'Cuota por vencer.',
    enabled: true,
    mandatory: false,
    systemMandatory: false,
    advanceDays: 3,
    personalEnabled: true,
    audiences: [{ type: 'OWNER' }],
    ...overrides
  };
}
