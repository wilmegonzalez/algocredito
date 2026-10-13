import { paymentMethodAvailability } from './payment-method-availability';
import type { AlgoBackPaymentMethod } from '../models/subscription.models';

const method = (patch: Partial<AlgoBackPaymentMethod> = {}): AlgoBackPaymentMethod => ({
  id: 1, brand: 'Visa', last4: '0747', isDefault: false, ...patch
});

describe('payment method precheck with AlgoBack #13/#21 contract', () => {
  it('an explicitly unverified card cannot enable commercial selection', () => {
    expect(paymentMethodAvailability([method({isVerified:false})])).not.toBe('AVAILABLE');
  });

  it('an explicitly inactive card cannot enable commercial selection', () => {
    expect(paymentMethodAvailability([method({isActive:false,isVerified:true})])).not.toBe('AVAILABLE');
  });
  it('a listed verified card enables selection only with matching backend chargeability', () => {
    expect(paymentMethodAvailability([method({isVerified:true})],{chargeable:true,methodId:1})).toBe('AVAILABLE');
  });

  it('uses the default marker for presentation, not to block a valid list', () => {
    expect(method({ isDefault: true }).isDefault).toBeTrue();
    expect(paymentMethodAvailability([method({ isDefault: true, isVerified:true })],{chargeable:true,methodId:1})).toBe('AVAILABLE');
  });

  it('does not infer expiry from fields absent from #13; server #21 decides chargeability', () => {
    expect(paymentMethodAvailability([method({isVerified:true})],{chargeable:false,methodId:1})).toBe('INELIGIBLE');
  });

  it('reports an empty active-method list as no registered method', () => {
    expect(paymentMethodAvailability([])).toBe('NONE');
  });

  it('does not treat unavailable chargeability as an empty list', () => {
    expect(paymentMethodAvailability([method({isVerified:true})],{chargeable:null,methodId:null})).toBe('ERROR');
  });
  it('never infers verification from missing metadata or a default marker', () => {
    expect(paymentMethodAvailability([method({isDefault:true})],{chargeable:true,methodId:1})).toBe('UNCONFIRMED');
    expect(paymentMethodAvailability([method({isVerified:false})],{chargeable:true,methodId:1})).toBe('UNVERIFIED');
  });
  it('cannot enable selection with chargeability for another method', () => {
    expect(paymentMethodAvailability([method({isVerified:true})],{chargeable:true,methodId:2})).toBe('UNCONFIRMED');
  });
});
