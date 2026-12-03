import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import type { BusinessContractSignatures, LoanContract } from '../models/loans.models';
import { LoanBusinessSignaturesComponent } from './loan-business-signatures.component';

const view = (over: Partial<BusinessContractSignatures> = {}): BusinessContractSignatures => ({
  contractId: 'k1', contractVersion: 1, status: 'GENERATED', canRecord: true,
  legalValidityNotice: 'Registrar una firma documenta que se presentó; su validez jurídica no la acredita el sistema.',
  signatures: [{ id: 's1', contractVersion: 1, signerName: 'Ana Firmante', method: 'HANDWRITTEN', signedAt: '2026-11-26T10:00:00Z',
    evidenceSha256: 'a'.repeat(64), recordedByName: 'Oficial' }],
  representatives: [
    { powerId: 'p1', name: 'Ana Firmante', signatureMode: 'JOINT', requiredSignatures: 2, signed: true },
    { powerId: 'p2', name: 'Bruno Firmante', signatureMode: 'JOINT', requiredSignatures: 2, signed: false }],
  requirement: { satisfied: false, signers: 1, required: 2, mode: 'JOINT' }, ...over
});

describe('LoanBusinessSignaturesComponent (K4-B)', () => {
  const setup = (v: BusinessContractSignatures, canManage = true) => {
    TestBed.configureTestingModule({ imports: [LoanBusinessSignaturesComponent], providers: [provideHttpClient(), provideHttpClientTesting()] });
    const fixture = TestBed.createComponent(LoanBusinessSignaturesComponent);
    fixture.componentRef.setInput('contract', { id: 'k1', status: v.status } as LoanContract);
    fixture.componentRef.setInput('canManage', canManage);
    fixture.detectChanges();
    const http = TestBed.inject(HttpTestingController);
    http.expectOne((r) => r.url.endsWith('/loan-contracts/k1/business-signatures')).flush(v);
    fixture.detectChanges();
    return { fixture, http };
  };

  it('muestra el avance de las firmas mancomunadas y ofrece solo los representantes pendientes', () => {
    const { fixture } = setup(view());
    const text = fixture.nativeElement.textContent as string;
    expect(text).toContain('1 de 2 firma(s) requerida(s)');
    expect(text).toContain('validez jurídica');
    const options = Array.from(fixture.nativeElement.querySelectorAll('select[name="powerId"] option')).map((o) => (o as HTMLElement).textContent?.trim());
    expect(options).toEqual(['Bruno Firmante']);
  });

  it('envía la evidencia con el poder, la forma y la fecha de la firma', () => {
    const { fixture, http } = setup(view());
    const component = fixture.componentInstance;
    component.file = new File(['%PDF-1.4'], 'firma.pdf', { type: 'application/pdf' });
    component.draft.signedAt = '2026-11-26T09:30';
    component.record({ invalid: false, control: { markAllAsTouched: () => undefined } } as never);
    const request = http.expectOne((r) => r.method === 'PUT');
    expect(request.request.params.get('powerId')).toBe('p2');
    expect(request.request.params.get('method')).toBe('HANDWRITTEN');
    expect(request.request.headers.get('Idempotency-Key')).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('quien aprobó el préstamo no ve el formulario', () => {
    const { fixture } = setup(view({ canRecord: false }));
    expect(fixture.nativeElement.querySelector('form')).toBeNull();
    expect(fixture.nativeElement.textContent).toContain('Quien aprobó el préstamo');
  });
});
