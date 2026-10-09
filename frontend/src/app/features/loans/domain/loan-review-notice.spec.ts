import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { LoanDetailHeaderComponent } from '../components/loan-detail-header.component';
import { loanReviewNotice } from './loan-review-notice';
import type { LoanDetail } from '../models/loans.models';

/*
 * El motivo por el que no se aprueba lo decide el backend; aquí solo se
 * traduce y se distingue: creador, editor de condiciones, falta de
 * constancia. El editor puede rechazar; el creador no revisa.
 */
describe('préstamo · motivo para no aprobar', () => {
  it('cada motivo tiene su texto y ninguno se mezcla', () => {
    expect(loanReviewNotice('CREATOR')).toContain('quien crea la solicitud no la aprueba');
    expect(loanReviewNotice('MATERIAL_EDITOR')).toContain('porque modificaste sus condiciones');
    expect(loanReviewNotice('EVIDENCE_INCOMPLETE')).toContain('lo aprueba el propietario');
    expect(loanReviewNotice(null)).toBe('');
    expect(new Set(['CREATOR', 'MATERIAL_EDITOR', 'EVIDENCE_INCOMPLETE'].map((code) =>
      loanReviewNotice(code as never))).size).toBe(3);
  });

  async function header(inputs: { canApprove: boolean; canReject: boolean; reviewNotice: string; awaiting?: boolean }) {
    await TestBed.configureTestingModule({ imports: [LoanDetailHeaderComponent], providers: [provideRouter([])] }).compileComponents();
    const fixture = TestBed.createComponent(LoanDetailHeaderComponent);
    fixture.componentRef.setInput('loan', {
      id: 'loan-1', loanNumber: 'PRE-2026-000001', clientName: 'Ana', status: 'PENDING_APPROVAL',
      balance: 0, principal: 1000, currency: 'DOP', readiness: null
    } as unknown as LoanDetail);
    fixture.componentRef.setInput('canApprove', inputs.canApprove);
    fixture.componentRef.setInput('canReject', inputs.canReject);
    fixture.componentRef.setInput('reviewNotice', inputs.reviewNotice);
    fixture.componentRef.setInput('awaitingOtherReviewer', inputs.awaiting ?? false);
    fixture.componentRef.setInput('reviewable', true);
    fixture.componentRef.setInput('approvable', true);
    fixture.detectChanges();
    const element = fixture.nativeElement as HTMLElement;
    const labels = Array.from(element.querySelectorAll('button')).map((button) => button.textContent?.trim());
    return { labels, text: (element.textContent ?? '').replace(/\s+/g, ' '), component: fixture.componentInstance };
  }

  it('editor de condiciones: puede rechazar, no aprobar, y se le dice por qué', async () => {
    const view = await header({ canApprove: false, canReject: true, reviewNotice: loanReviewNotice('MATERIAL_EDITOR') });
    expect(view.labels).toContain('Rechazar');
    expect(view.labels).not.toContain('Aprobar crédito');
    expect(view.component.workflow.waiting).toContain('porque modificaste sus condiciones');
  });

  it('creador: ni aprueba ni rechaza', async () => {
    const view = await header({ canApprove: false, canReject: false, reviewNotice: loanReviewNotice('CREATOR'), awaiting: true });
    expect(view.labels).not.toContain('Rechazar');
    expect(view.labels).not.toContain('Aprobar crédito');
    expect(view.component.workflow.waiting).toContain('quien crea la solicitud no la aprueba');
  });

  it('sin restricción: aprobar y rechazar', async () => {
    const view = await header({ canApprove: true, canReject: true, reviewNotice: '' });
    expect(view.labels).toContain('Rechazar');
    expect(view.labels).toContain('Aprobar crédito');
    expect(view.component.workflow.waiting).toBe('Aprobación por una persona con permiso de aprobar créditos.');
  });
});
