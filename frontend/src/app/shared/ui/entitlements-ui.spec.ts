import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ModuleWriteAccessDirective } from './module-write-access.directive';
import { SessionService } from '../../core/session.service';
import { DpopService } from '../../core/dpop.service';
import { FEATURE_KEYS, type EffectiveEntitlements, type FeatureKey } from '../models/entitlements.contract';
import type { Session } from '../models/auth-session.models';

@Component({ standalone: true, imports: [ModuleWriteAccessDirective],
  template: '<button appModuleWriteAccess="payroll" (click)="calls = calls + 1">Crear nómina</button>' })
class EntitlementHost { calls = 0; }

describe('entitlements canónicos en controles reales', () => {
  it('permite FULL de cero dólares y deshabilita exclusión/revocación desde backend', () => {
    TestBed.configureTestingModule({ providers: [{ provide: DpopService,
      useValue: { setNonce: () => Promise.resolve() } }] });
    const session = TestBed.inject(SessionService);
    const full: EffectiveEntitlements = {
      version: 1, source: 'ALGOBACK_SUBSCRIPTION', planCode: 'INTERNAL_FULL', status: 'ACTIVE',
      features: Object.fromEntries(FEATURE_KEYS.map(key => [key, true])) as Record<FeatureKey, boolean>,
      limits: { users: null, clients: null, activeLoans: null, branches: null, loanProducts: null },
      scope: 'PLAN', canWrite: true, readOnlyReason: null, freshness: 'FRESH', confirmedAt: '2026-10-03'
    };
    const set = (entitlements: EffectiveEntitlements) => session.save({ dpopNonce: '',
      deployment: { subscriptionsEnabled: true }, subscription: { priceMonthly: 0,
        canWrite: entitlements.canWrite, entitlements } } as Session);
    set(full);
    const fixture = TestBed.createComponent(EntitlementHost);
    fixture.detectChanges();
    const button = fixture.nativeElement.querySelector('button') as HTMLButtonElement;
    expect(button.disabled).toBeFalse(); button.click();
    expect(fixture.componentInstance.calls).toBe(1);
    set({ ...full, features: { ...full.features, payroll: false } }); fixture.detectChanges();
    expect(button.disabled).toBeTrue(); expect(button.getAttribute('aria-disabled')).toBe('true');
    button.click(); expect(fixture.componentInstance.calls).toBe(1);
    set({ ...full, canWrite: false, status: 'CANCELLED', readOnlyReason: 'SUBSCRIPTION_INACTIVE' });
    fixture.detectChanges(); expect(button.disabled).toBeTrue();
    button.click(); expect(fixture.componentInstance.calls).toBe(1);
  });
});
