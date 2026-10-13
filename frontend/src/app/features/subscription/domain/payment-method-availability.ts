import type { AlgoBackPaymentMethod, PaymentMethodAvailability, PaymentMethodCheck } from '../models/subscription.models';

/** #13 alone cannot prove expiry; #21 alone cannot prove verification. */
export function paymentMethodAvailability(
  methods: readonly AlgoBackPaymentMethod[], check?: PaymentMethodCheck
): PaymentMethodAvailability {
  if (methods.length === 0) return 'NONE';
  if (!check || check.chargeable === null) return 'ERROR';
  if (!check.chargeable) return 'INELIGIBLE';
  const selected=methods.find(method=>method.id===check.methodId);
  if (!selected) return 'UNCONFIRMED';
  if (selected.isActive === false) return 'INELIGIBLE';
  if (selected.isVerified === false) return 'UNVERIFIED';
  if (selected.isVerified !== true) return 'UNCONFIRMED';
  return 'AVAILABLE';
}
