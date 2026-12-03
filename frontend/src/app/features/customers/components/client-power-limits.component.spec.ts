import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import type { PowerLimit } from '../models/business-lending.models';
import { ClientPowerLimitsComponent } from './client-power-limits.component';

const power = { id: 'p1', representativeName: 'Ana Pérez', signatureMode: 'JOINT', requiredSignatures: 2, status: 'APPROVED',
  acts: ['LOAN_REQUEST', 'CONTRACT_SIGN'], limits: null };
const limit = (status: PowerLimit['status'], preparedById: string): PowerLimit => ({
  id: 'l1', powerId: 'p1', version: 1, acts: ['LOAN_REQUEST'], currency: 'DOP', maxAmount: '500000.00', maxTermMonths: 24, notes: null,
  status, preparedById, preparedByName: 'Preparadora', preparedAt: '2026-11-26T10:00:00Z', reviewedByName: null, reviewedAt: null,
  reviewNotes: null, revokedAt: null, revokeReason: null
});

describe('ClientPowerLimitsComponent (K4-A)', () => {
  const setup = (limits: PowerLimit[], actorId: string) => {
    TestBed.configureTestingModule({ imports: [ClientPowerLimitsComponent], providers: [provideHttpClient(), provideHttpClientTesting()] });
    const fixture = TestBed.createComponent(ClientPowerLimitsComponent);
    fixture.componentRef.setInput('clientId', 'c1');
    fixture.detectChanges();
    const http = TestBed.inject(HttpTestingController);
    http.expectOne((r) => r.url.endsWith('/representation-powers')).flush({ items: [power], canManage: true });
    http.expectOne((r) => r.url.endsWith('/representation-limits')).flush({ items: limits, canPrepare: true, canReview: true, actorId });
    fixture.detectChanges();
    return { fixture, http };
  };

  it('quien preparó los límites no ve la acción de aprobar', () => {
    const { fixture } = setup([limit('PENDING_REVIEW', 'u1')], 'u1');
    const text = fixture.nativeElement.textContent as string;
    expect(text).not.toContain('Aprobar');
    expect(text).toContain('persona distinta');
    expect(text).toContain('DOP 500000.00');
  });

  it('otra persona puede aprobar; el rechazo exige motivo', () => {
    const { fixture, http } = setup([limit('PENDING_REVIEW', 'u1')], 'u2');
    const buttons = Array.from(fixture.nativeElement.querySelectorAll('button')) as HTMLButtonElement[];
    expect(buttons.some((b) => b.textContent?.includes('Aprobar'))).toBeTrue();
    buttons.find((b) => b.textContent?.includes('Rechazar'))!.click();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('form[aria-label="Motivo"]')).not.toBeNull();
    fixture.componentInstance.confirm();
    http.expectNone((r) => r.url.includes('/review'));
  });

  it('prepara límites con los actos del poder y monto sin separadores', () => {
    const { fixture, http } = setup([], 'u1');
    const component = fixture.componentInstance;
    component.start(power as never);
    component.draft.maxAmount = '1,000,000.00';
    component.submit({ invalid: false, control: { markAllAsTouched: () => undefined } } as never, power as never);
    const request = http.expectOne((r) => r.method === 'POST' && r.url.endsWith('/representation-powers/p1/limits'));
    expect(request.request.body.acts).toEqual(['LOAN_REQUEST', 'CONTRACT_SIGN']);
    expect(request.request.body.maxAmount).toBe('1000000.00');
  });
});
