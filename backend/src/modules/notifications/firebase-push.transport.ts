import { GoogleAuth } from 'google-auth-library';
import { config } from '../../core/config/environment.js';

export type PushSendResult =
  | { sent: true; providerMessageId: string | null }
  | { sent: false; permanent: boolean; error: string };

const safeBodies: Record<string, string> = {
  INSTALLMENT_DUE_SOON: 'Tienes una cuota próxima por gestionar.',
  INSTALLMENT_OVERDUE: 'Tienes una cuota vencida por gestionar.',
  PAYMENT_RECEIVED: `Se registró un pago. Abre ${config.APP_DISPLAY_NAME} para ver el detalle.`,
  PAYMENT_PROMISE_DUE: 'Tienes una promesa de pago próxima.',
  COLLECTION_TASK_DUE: 'Tienes una gestión de cobranza pendiente.',
  LOAN_APPROVED: 'Un préstamo fue aprobado.',
  LOAN_REJECTED: 'Un préstamo cambió de estado.',
  LOAN_RETURNED: 'Un préstamo requiere revisión.',
  LOAN_DISBURSED: 'Un préstamo fue desembolsado.',
  DOCUMENTS_PENDING: 'Hay documentos pendientes de completar.',
  CONTRACT_AVAILABLE: 'Hay un contrato disponible.',
  PASSWORD_CHANGED: 'La contraseña de tu cuenta cambió.',
  MFA_CHANGED: 'La protección MFA de tu cuenta cambió.',
  NEW_SESSION: 'Se inició una nueva sesión en tu cuenta.',
  OPERATIONAL_ALERT: 'Hay una alerta operativa que requiere revisión.'
};

export class FirebasePushTransport {
  private readonly auth = new GoogleAuth({
    scopes: ['https://www.googleapis.com/auth/firebase.messaging']
  });

  get enabled(): boolean {
    return Boolean(config.FIREBASE_PROJECT_ID);
  }

  async send(input: {
    token: string;
    notificationId: string;
    eventType: string;
    title: string;
    actionUrl: string | null;
    resourceType: string | null;
    resourceId: string | null;
  }): Promise<PushSendResult> {
    if (!config.FIREBASE_PROJECT_ID) {
      return { sent: false, permanent: false, error: 'Push no configurado' };
    }
    try {
      const authClient = await this.auth.getClient();
      const access = await authClient.getAccessToken();
      if (!access.token) throw new Error('FCM no entregó credencial OAuth.');
      const response = await fetch(
        `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(config.FIREBASE_PROJECT_ID)}/messages:send`,
        {
          method: 'POST',
          headers: {
            authorization: `Bearer ${access.token}`,
            'content-type': 'application/json'
          },
          body: JSON.stringify({
            message: {
              token: input.token,
              notification: {
                title: input.title,
                body: safeBodies[input.eventType]
                  ?? `Tienes una actualización en ${config.APP_DISPLAY_NAME}.`
              },
              data: {
                notificationId: input.notificationId,
                eventType: input.eventType,
                actionUrl: input.actionUrl ?? '/inicio',
                resourceType: input.resourceType ?? '',
                resourceId: input.resourceId ?? ''
              },
              android: { priority: 'high' },
              apns: { payload: { aps: { sound: 'default' } } }
            }
          })
        }
      );
      const payload = await response.json().catch(() => ({})) as {
        name?: string;
        error?: { message?: string; details?: Array<{ errorCode?: string }> };
      };
      if (response.ok) {
        return { sent: true, providerMessageId: payload.name ?? null };
      }
      const errorCode = payload.error?.details
        ?.map((item) => item.errorCode)
        .find(Boolean);
      return {
        sent: false,
        permanent: response.status === 404
          || ['UNREGISTERED', 'INVALID_ARGUMENT'].includes(errorCode ?? ''),
        error: (errorCode ?? payload.error?.message ?? `FCM ${response.status}`).slice(0, 300)
      };
    } catch (error) {
      return {
        sent: false,
        permanent: false,
        error: (error instanceof Error ? error.message : 'Error FCM').slice(0, 300)
      };
    }
  }
}
