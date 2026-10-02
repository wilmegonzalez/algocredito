import type { AlgoBackPaymentMethod, PaymentMethodAvailability } from '../models/subscription.models';

/** AlgoBack #13 lists active methods; the signed #21 check decides chargeability. */
export function paymentMethodAvailability(
  methods: readonly AlgoBackPaymentMethod[]
): PaymentMethodAvailability {
  return methods.length > 0 ? 'AVAILABLE' : 'NONE';
}
