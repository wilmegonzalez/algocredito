import { paymentMethodAvailability } from './payment-method-availability';
import type { AlgoBackPaymentMethod } from '../models/subscription.models';

const method = (patch: Partial<AlgoBackPaymentMethod> = {}): AlgoBackPaymentMethod => ({
  id: 1, brand: 'Visa', last4: '0747', isDefault: false, ...patch
});

describe('payment method precheck with AlgoBack #13/#21 contract', () => {
  it('#13 returns active methods only; any returned method lets the UX continue', () => {
    expect(paymentMethodAvailability([method()])).toBe('AVAILABLE');
  });

  it('uses the default marker for presentation, not to block a valid list', () => {
    expect(method({ isDefault: true }).isDefault).toBeTrue();
    expect(paymentMethodAvailability([method({ isDefault: true })])).toBe('AVAILABLE');
  });

  it('does not infer expiry from fields absent from #13; server #21 decides chargeability', () => {
    expect(paymentMethodAvailability([method()])).toBe('AVAILABLE');
  });

  it('reports an empty active-method list as no registered method', () => {
    expect(paymentMethodAvailability([])).toBe('NONE');
  });
});
