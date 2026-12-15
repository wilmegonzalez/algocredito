import type { RequestHandler } from 'express';
import { eventTypesOf, notificationCategory, notificationMetadata } from './notification-events.js';
import { grantsPermission } from '../../core/security/permissions.js';
import {
  assignedPortfolioOnly,
  authOf
} from '../../shared/http/request-helpers.js';
import { audit } from '../../shared/utils.js';
import { runWithBranchContext } from '../../core/database/branch-request-context.js';
import { branchContextOf } from '../branches/branch-access.service.js';
import { hasCollateralRenewalTasks } from '../guarantees/collateral-valuation.service.js';
import { complianceReminders } from '../compliance/compliance-reminders.service.js';
import { canReadArchivedClients } from '../customers/client-lifecycle.rules.js';
import {
  NOTIFICATION_EVENT_CATALOG,
  SYSTEM_MANDATORY_NOTIFICATION_EVENTS,
  type NotificationAudience
} from './notification-events.js';
import {
  notificationEventTypeSchema,
  notificationIdSchema,
  notificationListSchema,
  notificationPreferenceSchema,
  notificationSettingSchema
} from './notifications.schemas.js';
import * as repository from './notifications.repository.js';

const resourcePermission: Record<string, string> = {
  loan: 'loans.view',
  client: 'clients.view',
  payment: 'payments.view',
  profile: 'notifications.view',
  operational_alert: 'organization.view',
  account_autodebit_alert: 'accounts.view',
  customer_account: 'accounts.view'
};

export const getNotifications: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const query = notificationListSchema.parse(req.query);
    const can = (permission: string) => grantsPermission(auth.permissions, permission);
    // La bandeja mira el acceso de hoy en todas las sucursales autorizadas,
    // no solo en la sucursal elegida en pantalla (la RLS del contexto ALL ya
    // las limita a las suyas).
    const context = branchContextOf(req);
    const result = await runWithBranchContext({ ...context, mode: 'ALL', branchId: null }, () =>
      repository.notificationsRepository.withTenant(
        auth.tenantId,
        (client) => repository.listNotifications(
          client,
          auth.tenantId,
          auth.userId,
          query.page,
          query.limit,
          query.unreadOnly === 'true',
          query.category ? eventTypesOf(query.category) : [],
          {
            loans: can('loans.view'),
            payments: can('payments.view'),
            clients: can('clients.view'),
            organization: can('organization.view'),
            assignedOnly: assignedPortfolioOnly(req),
            readArchivedClients: auth.isTenantOwner === true || canReadArchivedClients(auth.permissions),
            accounts: can('accounts.view')
          },
          eventTypesOf('ACTION')
        )
      ));
    const hasComplianceTasks = query.page === 1 && query.unreadOnly !== 'true'
      && (!query.category || query.category === 'ACTION') && (await complianceReminders(req)).length > 0;
    const hasCollateralTasks = query.page===1 && query.unreadOnly!=='true' &&
      (!query.category || query.category==='ACTION') && await hasCollateralRenewalTasks(req);
    res.json({
      ...result,
      ...(hasCollateralTasks ? { hasCollateralTasks: true } : {}),
      ...(hasComplianceTasks ? { hasComplianceTasks: true } : {}),
      // Los avisos guardados antes de la lista permitida también salen sin
      // la metadata técnica de la auditoría.
      items: result.items.map((item: { eventType: string; metadata?: unknown }) => ({
        ...item,
        metadata: notificationMetadata(item.metadata),
        category: notificationCategory(item.eventType)
      }))
    });
  } catch (error) {
    next(error);
  }
};

export const getUnreadCount: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const counts = await repository.notificationsRepository.withTenant(
      auth.tenantId,
      (client) => repository.unreadCount(client, auth.tenantId, auth.userId, eventTypesOf('ACTION'))
    );
    // `actionCount` es lo único que merece un número en el icono: lo que
    // pide algo de la persona. Lo informativo y lo de sistema no.
    res.json({ unreadCount: counts.count, actionCount: counts.action });
  } catch (error) {
    next(error);
  }
};

export const postOpenNotification: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const notificationId = notificationIdSchema.parse(req.params.notificationId);
    const result = await repository.notificationsRepository.withTenant(
      auth.tenantId,
      async (client) => {
        const notification = await repository.markNotificationRead(
          client, auth.tenantId, auth.userId, notificationId
        );
        if (!notification) return { error: 'NOT_FOUND' } as const;
        const permission = resourcePermission[notification.resourceType ?? ''];
        if (!permission || !grantsPermission(auth.permissions, permission)) {
          return { error: 'FORBIDDEN' } as const;
        }
        const exists = await repository.resourceExistsForUser(client, {
          tenantId: auth.tenantId,
          userId: auth.userId,
          resourceType: notification.resourceType,
          resourceId: notification.resourceId,
          assignedOnly: assignedPortfolioOnly(req)
        });
        if (!exists) return { error: 'NOT_FOUND' } as const;
        return { url: notification.actionUrl || '/inicio', notification };
      }
    );
    if ('error' in result) {
      res.status(result.error === 'FORBIDDEN' ? 403 : 404).json({
        message: result.error === 'FORBIDDEN'
          ? 'Ya no tienes permiso para abrir este recurso.'
          : 'La notificación o el recurso ya no está disponible.'
      });
      return;
    }
    res.json(result);
  } catch (error) {
    next(error);
  }
};

export const postMarkAllRead: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const updated = await repository.notificationsRepository.withTenant(
      auth.tenantId,
      (client) => repository.markAllNotificationsRead(
        client, auth.tenantId, auth.userId
      )
    );
    res.json({ updated });
  } catch (error) {
    next(error);
  }
};

export const getNotificationSettings: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const canManageCompany = grantsPermission(
      auth.permissions,
      'notifications.manage'
    );
    const data = await repository.notificationsRepository.withTenant(
      auth.tenantId,
      (client) => repository.notificationSettings(
        client,
        auth.tenantId,
        auth.userId,
        canManageCompany
      )
    );
    const byEvent = new Map(data.settings.map((item) => [item.eventType, item]));
    res.json({
      events: NOTIFICATION_EVENT_CATALOG.map((definition) => ({
        ...definition,
        enabled: byEvent.get(definition.eventType)?.enabled ?? true,
        mandatory: byEvent.get(definition.eventType)?.mandatory
          ?? SYSTEM_MANDATORY_NOTIFICATION_EVENTS.has(definition.eventType),
        systemMandatory:
          SYSTEM_MANDATORY_NOTIFICATION_EVENTS.has(definition.eventType),
        advanceDays: byEvent.get(definition.eventType)?.advanceDays
          ?? definition.defaultAdvanceDays
          ?? 0,
        personalEnabled: (
          byEvent.get(definition.eventType)?.mandatory
          ?? SYSTEM_MANDATORY_NOTIFICATION_EVENTS.has(definition.eventType)
        )
          ? true
          : byEvent.get(definition.eventType)?.personalEnabled ?? true,
        audiences: byEvent.get(definition.eventType)?.audiences
          ?? definition.defaultAudiences,
        updatedAt: byEvent.get(definition.eventType)?.updatedAt ?? null
      })),
      roles: data.roles,
      users: data.users,
      canManageCompany
    });
  } catch (error) {
    next(error);
  }
};

export const putNotificationSetting: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const eventType = notificationEventTypeSchema.parse(req.params.eventType);
    const data = notificationSettingSchema.parse(req.body);
    if (
      SYSTEM_MANDATORY_NOTIFICATION_EVENTS.has(eventType)
      && (!data.mandatory || !data.enabled)
    ) {
      res.status(409).json({
        message: 'Este evento de seguridad es obligatorio para toda empresa.'
      });
      return;
    }
    const result = await repository.notificationsRepository.withTenant(
      auth.tenantId,
      async (client) => {
        const valid = await repository.validateAudienceReferences(
          client,
          auth.tenantId,
          data.audiences as NotificationAudience[]
        );
        if (!valid) return null;
        const previous = await client.query(
          `SELECT enabled, is_mandatory AS mandatory,
                  advance_days AS "advanceDays", audiences
           FROM notification_event_settings
           WHERE tenant_id = $1 AND event_type = $2`,
          [auth.tenantId, eventType]
        );
        const saved = await repository.saveNotificationSetting(
          client,
          auth.tenantId,
          auth.userId,
          eventType,
          data.enabled,
          data.mandatory,
          data.advanceDays,
          data.audiences as NotificationAudience[]
        );
        await audit(
          client,
          auth.tenantId,
          auth.userId,
          'NOTIFICATION_SETTING_UPDATED',
          'organization',
          auth.tenantId,
          {
            eventType,
            previous: previous.rows[0] ?? null,
            current: {
              enabled: data.enabled,
              mandatory: data.mandatory,
              advanceDays: data.advanceDays,
              audiences: data.audiences
            }
          }
        );
        return saved;
      }
    );
    if (!result) {
      res.status(400).json({
        message: 'Algún rol o usuario destinatario no pertenece a esta empresa.'
      });
      return;
    }
    res.json(result);
  } catch (error) {
    next(error);
  }
};

export const putNotificationPreference: RequestHandler = async (
  req,
  res,
  next
) => {
  try {
    const auth = authOf(req);
    const eventType = notificationEventTypeSchema.parse(req.params.eventType);
    const data = notificationPreferenceSchema.parse(req.body);
    const result = await repository.notificationsRepository.withTenant(
      auth.tenantId,
      async (client) => {
        const saved = await repository.saveNotificationPreference(
          client,
          auth.tenantId,
          auth.userId,
          eventType,
          data.enabled
        );
        if ('error' in saved) return saved;
        await audit(
          client,
          auth.tenantId,
          auth.userId,
          'NOTIFICATION_PREFERENCE_UPDATED',
          'user',
          auth.userId,
          { eventType, enabled: data.enabled }
        );
        return saved;
      }
    );
    if ('error' in result) {
      res.status(result.error === 'MANDATORY' ? 409 : 404).json({
        message: result.error === 'MANDATORY'
          ? 'Esta notificación es obligatoria y no puede desactivarse.'
          : 'La regla de notificación no está disponible.'
      });
      return;
    }
    res.json(result);
  } catch (error) {
    next(error);
  }
};
