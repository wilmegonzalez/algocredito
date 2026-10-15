import {
  algoBackSubscriptionStateLabel, billingOverviewStateLabel, paymentCycleLabel,
  paymentMethodSummary, paymentPlanLabel, paymentStatusLabel, provisioningStatusLabel,
  subscriptionStatusLabel, billingPaymentDateLabel, paymentStatusTone
} from './subscription-presentation';
import type { AlgoBackBillingOverview, AlgoBackProvisioningStatus, AlgoBackSubscriptionState,
  SubscriptionStatus } from '../models/subscription.models';

describe('subscription presentation', () => {
  it('traduce todos los estados de provisioning sin exponer sus códigos', () => {
    const states: AlgoBackProvisioningStatus[] = [
      'PENDING', 'WAITING_FISCAL_ID', 'TENANT_CREATING', 'TENANT_CREATED',
      'SUBSCRIPTION_CREATING', 'PAYMENT_SETUP_PENDING', 'READY',
      'FAILED_RETRYABLE', 'FAILED_TERMINAL', 'RECONCILIATION_REQUIRED', 'LINKED', 'IN_PROGRESS'
    ];
    for (const state of states) {
      expect(provisioningStatusLabel(state)).not.toBe(state);
      expect(provisioningStatusLabel(state)).not.toContain('_');
    }
    expect(provisioningStatusLabel('TENANT_CREATED'))
      .toContain('todavía no hay una suscripción contratada');
  });

  it('traduce todos los estados remotos de suscripción', () => {
    const states: AlgoBackSubscriptionState[] = [
      'activa', 'suspendida', 'cancelada', 'cancelada_pendiente', 'expirada', 'vencida'
    ];
    for (const state of states) {
      expect(algoBackSubscriptionStateLabel(state)).not.toBe(state);
      expect(algoBackSubscriptionStateLabel(state)).not.toContain('_');
    }
    expect(algoBackSubscriptionStateLabel('cancelada_pendiente')).toBe('Cancelación programada');
  });

  it('traduce cada estado local de suscripción y el corte pendiente remoto', () => {
    const statuses: SubscriptionStatus[] = [
      'TRIALING', 'ACTIVE', 'GRACE_PERIOD', 'PAST_DUE', 'SUSPENDED',
      'CANCELED', 'CANCELLED', 'EXPIRED'
    ];
    for (const status of statuses) {
      expect(subscriptionStatusLabel(status)).not.toBe(status);
      expect(subscriptionStatusLabel(status)).not.toContain('_');
    }
    expect(subscriptionStatusLabel('ACTIVE', 'cancelada_pendiente'))
      .toBe('Cancelación programada');
  });

  it('presenta el estado de cuenta sin inventar una suscripción para TENANT_CREATED', () => {
    const billing: AlgoBackBillingOverview = {
      authority: 'ALGOBACK', provisioningStatus: 'TENANT_CREATED',
      subscriptionLinked: false, freshness: 'ABSENT'
    };
    expect(billingOverviewStateLabel(billing))
      .toBe('Cuenta vinculada; todavía no hay una suscripción contratada');
  });

  it('traduce valores visibles de cobro, plan, ciclo y método', () => {
    expect(paymentStatusLabel('fallido')).toBe('Fallido');
    expect(paymentStatusLabel('INTERNAL_STATUS')).toBe('En revisión');
    expect(paymentPlanLabel('profesional')).toBe('Profesional');
    expect(paymentPlanLabel('INTERNAL_PLAN')).toBe('Plan pendiente de confirmar');
    expect(paymentCycleLabel('mensual')).toBe('Mensual');
    expect(paymentCycleLabel('YEARLY')).toBe('Ciclo pendiente');
    expect(paymentMethodSummary('tarjeta')).toBe('Tarjeta');
    expect(paymentMethodSummary('azul')).toBe('Tarjeta');
    expect(paymentMethodSummary(' AZUL ')).toBe('Tarjeta');
    expect(paymentMethodSummary('PROVIDER_INTERNAL_CODE')).toBe('No informado');
    expect(paymentMethodSummary('visa ****0747')).toBe('Visa •••• 0747');
    expect(paymentMethodSummary('VISA')).toBe('Visa');
  });
});

describe('presentación del historial de pagos', () => {
  it('presenta fechas sin correrlas por el huso y conserva valores no interpretables', () => {
    expect(billingPaymentDateLabel('2026-10-03')).toContain('2026');
    expect(billingPaymentDateLabel('2026-10-03')).toContain('3');
    expect(billingPaymentDateLabel('2026-10-14T03:30:00.000Z')).toContain('13');
    expect(billingPaymentDateLabel('pago-sin-fecha')).toBe('pago-sin-fecha');
    expect(billingPaymentDateLabel(null)).toBe('Fecha no informada');
  });

  it('asigna tono solo para presentación y deja neutro lo desconocido', () => {
    expect(paymentStatusTone('completado')).toBe('POSITIVE');
    expect(paymentStatusTone('pendiente')).toBe('WARNING');
    expect(paymentStatusTone('fallido')).toBe('NEGATIVE');
    expect(paymentStatusTone('anulado')).toBe('NEUTRAL');
    expect(paymentStatusTone('otro')).toBe('NEUTRAL');
  });
});
