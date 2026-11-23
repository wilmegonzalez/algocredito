import { Subject, of, throwError } from 'rxjs';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { HttpErrorResponse } from '@angular/common/http';
import { ReconciliationExceptionsComponent } from './reconciliation-exceptions.component';
import { OperationsApiService } from '../data-access/operations-api.service';
import { ToastService } from '../../../core/toast.service';
import type {
  ReconciliationFindingDetail,
  ReconciliationPage
} from '../models/operations.models';

const finding = {
  id: 'f1', findingType: 'ALLOCATION_SUM_MISMATCH', severity: 'CRITICAL' as const,
  clientName: null, loanNumber: 'PRE-2026-000001', loanId: 'l1', paymentId: 'p1', currency: 'USD',
  expectedAmount: '50.00', foundAmount: '40.00', differenceAmount: '-10.00',
  detectedAt: '2026-11-20T15:00:00Z', operationalDate: '2026-11-20',
  reviewStatus: 'PENDING_REVIEW', reviewedByName: null, reviewNotes: null
};

function page(items = [finding]): ReconciliationPage {
  return {
    items,
    summary: { total: items.length, critical: 1, warning: 0, pending: items.length, lastDetectionAt: null },
    pagination: { page: 1, limit: 25, total: items.length, totalPages: 1 }
  } as unknown as ReconciliationPage;
}

function detail(overrides: Partial<ReconciliationFindingDetail> = {}): ReconciliationFindingDetail {
  return {
    ...finding,
    payment: {
      id: 'p1', receiptNumber: 'REC-2026-000010', amount: '50.00', currency: 'USD', method: 'TRANSFER',
      status: 'CONFIRMED', paymentDate: '2026-11-20T15:00:00Z', operationalDate: '2026-11-20',
      reference: 'TRX-1', recordedBy: 'Cajera', voidedAt: null
    },
    history: [{
      id: 'h1', action: 'RECONCILIATION_FINDING_NOTED', createdAt: '2026-11-20T16:00:00Z',
      actorName: 'Ana Revisora', from: null, to: null, notes: 'Se pidió el extracto', resolutionReference: null
    }],
    resolutionCandidates: [{ id: 'r1', kind: 'REVERSAL', label: 'Anulación del cobro REC-2026-000011', at: '2026-11-20T17:00:00Z' }],
    resolution: null,
    ...overrides
  };
}

describe('Excepciones de conciliación', () => {
  let api: jasmine.SpyObj<OperationsApiService>;

  async function mount(options: { canReview?: boolean } = {}) {
    api = jasmine.createSpyObj<OperationsApiService>('OperationsApiService',
      ['findings', 'finding', 'addFindingNote', 'reviewFinding', 'duplicatePayments', 'runDetection']);
    api.findings.and.returnValue(of(page()));
    api.finding.and.returnValue(of(detail()));
    await TestBed.configureTestingModule({
      imports: [ReconciliationExceptionsComponent],
      providers: [provideRouter([]), { provide: OperationsApiService, useValue: api },
        { provide: ToastService, useValue: jasmine.createSpyObj('ToastService', ['success', 'error']) }]
    }).compileComponents();
    const fixture = TestBed.createComponent(ReconciliationExceptionsComponent);
    fixture.componentInstance.canReview = options.canReview ?? true;
    fixture.detectChanges();
    return fixture;
  }

  it('lista con etiquetas legibles y la moneda del préstamo', async () => {
    const fixture = await mount();
    const text = fixture.nativeElement.textContent as string;
    expect(text).toContain('La distribución no suma el pago');
    expect(text).toContain('Crítica');
    expect(text).toContain('Pendiente');
    expect(text).not.toContain('PENDING_REVIEW');
    expect(text).toContain('US$');
    expect(text).not.toContain('RD$');
  });

  it('envía los filtros al servidor y una respuesta tardía no pisa la vigente', async () => {
    const fixture = await mount();
    const slow = new Subject<ReconciliationPage>();
    const fast = new Subject<ReconciliationPage>();
    api.findings.and.returnValues(slow, fast);
    const component = fixture.componentInstance;
    component.filters.reviewStatus = 'UNDER_REVIEW';
    component.applyFilters();
    component.filters.q = 'PRE-2026';
    component.applyFilters();
    expect(api.findings.calls.mostRecent().args[0]).toEqual(jasmine.objectContaining({
      reviewStatus: 'UNDER_REVIEW', q: 'PRE-2026', page: '1', limit: '25'
    }));
    fast.next(page([]));
    slow.next(page());
    expect(component.page?.items.length).toBe(0);
  });

  it('el detalle muestra cobro, historial con autor y acciones según el estado', async () => {
    const fixture = await mount();
    fixture.componentInstance.open(finding);
    fixture.detectChanges();
    const region = fixture.nativeElement.querySelector('.detail') as HTMLElement;
    expect(region.textContent).toContain('REC-2026-000010');
    expect(region.textContent).toContain('Ana Revisora');
    expect(region.textContent).toContain('Se pidió el extracto');
    expect(fixture.componentInstance.availableActions).toEqual(['NOTE', 'UNDER_REVIEW', 'RESOLVED', 'ACCEPTED', 'FALSE_POSITIVE']);
  });

  it('una excepción cerrada solo admite notas o volver a investigarla; sin permiso, ninguna acción', async () => {
    const fixture = await mount();
    api.finding.and.returnValue(of(detail({ reviewStatus: 'RESOLVED' })));
    fixture.componentInstance.open(finding);
    expect(fixture.componentInstance.availableActions).toEqual(['NOTE', 'UNDER_REVIEW']);
    fixture.componentInstance.canReview = false;
    expect(fixture.componentInstance.availableActions).toEqual([]);
  });

  it('la nota envía el estado visto; resolver exige un reverso y una justificación', async () => {
    const fixture = await mount();
    const component = fixture.componentInstance;
    component.open(finding);
    api.addFindingNote.and.returnValue(of({ id: 'f1', reviewStatus: 'PENDING_REVIEW' }));
    component.startAction('NOTE');
    component.notes = 'abc';
    expect(component.canSubmitAction).toBeFalse();
    component.notes = 'Revisado con el banco';
    component.submitAction();
    expect(api.addFindingNote).toHaveBeenCalledWith('f1', { notes: 'Revisado con el banco', expectedStatus: 'PENDING_REVIEW' });

    api.reviewFinding.and.returnValue(of({}));
    component.startAction('RESOLVED');
    expect(component.resolutionReference).toBe('r1');
    component.notes = 'Duplicado anulado';
    component.submitAction();
    expect(api.reviewFinding).toHaveBeenCalledWith('f1', jasmine.objectContaining({
      reviewStatus: 'RESOLVED', resolutionReference: 'r1', expectedStatus: 'PENDING_REVIEW'
    }));
  });

  it('si otra persona la cambió, avisa y recarga el estado actual', async () => {
    const fixture = await mount();
    const component = fixture.componentInstance;
    component.open(finding);
    api.reviewFinding.and.returnValue(throwError(() => new HttpErrorResponse({
      status: 409, error: { code: 'FINDING_STALE', message: 'Otra persona cambió esta excepción mientras la revisabas.' }
    })));
    api.finding.calls.reset();
    component.startAction('ACCEPTED');
    component.notes = 'Se acepta la diferencia';
    component.submitAction();
    expect(component.formError).toContain('Otra persona');
    expect(api.finding).toHaveBeenCalled();
  });

  it('duplicados: un rango invertido no consulta; uno válido sí', async () => {
    const fixture = await mount();
    const component = fixture.componentInstance;
    api.duplicatePayments.and.returnValue(of({ items: [], windowMinutes: 30, pagination: { page: 1, limit: 25, total: 0, totalPages: 1 } }));
    component.duplicateFilters = { windowMinutes: '30', from: '2026-02-01', to: '2026-01-01' };
    component.showView('duplicates');
    expect(api.duplicatePayments).not.toHaveBeenCalled();
    component.duplicateFilters.to = '2026-03-01';
    component.loadDuplicates(1);
    expect(api.duplicatePayments).toHaveBeenCalledWith({ page: '1', limit: '25', windowMinutes: '30', from: '2026-02-01', to: '2026-03-01' });
  });
});
