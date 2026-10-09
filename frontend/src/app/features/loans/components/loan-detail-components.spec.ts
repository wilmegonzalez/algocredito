import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { provideRouter } from '@angular/router';
import type { NgForm } from '@angular/forms';
import type { AuditLog } from '../../security/models/security.models';
import type { LoanDetail } from '../models/loans.models';
import { LoanActionDialogComponent } from './loan-action-dialog.component';
import { LoanArchiveDialogComponent } from './loan-archive-dialog.component';
import { LoanAuditComponent } from './loan-audit.component';
import { LoanDetailHeaderComponent } from './loan-detail-header.component';
import { LoanDocumentsComponent } from './loan-documents.component';
import { LoanHistoryComponent } from './loan-history.component';
import { LoanSummaryComponent } from './loan-summary.component';

function loanFixture(): LoanDetail {
  return {
    id: 'loan-1',
    loanNumber: 'PRE-001',
    clientId: 'client-1',
    clientName: 'Ana Pérez',
    phone: '8095550101',
    currency: 'DOP',
    principal: 10_000,
    annualInterestRate: 24,
    installmentCount: 2,
    frequency: 'MONTHLY',
    totalPayable: 12_000,
    totalInterest: 2_000,
    amountPaid: 3_000,
    balance: 9_000,
    status: 'ACTIVE',
    plannedFirstPaymentDate: '2026-07-01',
    firstPaymentDate: '2026-07-01',
    purpose: 'Capital de trabajo',
    guarantees: ['Pagaré'],
    charges: [],
    termsRevision: 1,
    createdAt: '2026-06-01T12:00:00Z',
    operationalDate: '2026-07-10',
    principalRemaining: 8_000,
    readiness: null,
    installments: [{
      id: 'installment-1',
      installmentNumber: 1,
      dueDate: '2026-07-05',
      principalAmount: 4_000,
      interestAmount: 1_000,
      totalAmount: 5_000,
      paidAmount: 3_000,
      remainingAmount: 2_000,
      balanceAfter: 6_000,
      status: 'PARTIAL',
      isOverdue: true
    }],
    payments: [{
      id: 'payment-1',
      receiptNumber: 'REC-001',
      amount: 3_000,
      currency: 'DOP',
      paymentDate: '2026-07-03T12:00:00Z',
      method: 'CASH',
      paymentType: 'INSTALLMENT',
      receivedBy: 'María Cobradora',
      status: 'CONFIRMED',
      allocations: [{ installmentId: 'installment-1', installmentNumber: 1, amount: 3_000 }]
    }]
  };
}

function validForm(): NgForm {
  return {
    invalid: false,
    control: { markAllAsTouched: () => undefined }
  } as unknown as NgForm;
}

describe('componentes del detalle de préstamo', () => {
  it('presenta progreso, atraso y montos derivados sin modificar el préstamo', () => {
    const component = new LoanSummaryComponent();
    component.loan = loanFixture();

    expect(component.progress).toBe(25);
    expect(component.overdueAmount).toBe(2_000);
    expect(component.overdueDays).toBe(5);
    expect(component.nextInstallment?.installmentNumber).toBe(1);
  });

  it('delega acciones del encabezado mediante eventos tipados', () => {
    const component = new LoanDetailHeaderComponent();
    let action = '';
    component.actionRequested.subscribe((value) => { action = value; });

    component.actionRequested.emit('APPROVE');

    expect(action).toBe('APPROVE');
  });

  it('mantiene etiquetas de pagos y condiciones en componente presentacional', () => {
    const component = new LoanHistoryComponent();
    component.loan = loanFixture();

    expect(component.methodLabel('CASH')).toBe('Efectivo');
    expect(component.paymentTypeLabel(component.loan.payments[0])).toBe('Pago de cuota');
    expect(component.frequencyLabel('MONTHLY')).toBe('Mensual');
  });

  it('centraliza etiquetas documentales y solicitudes de archivo', () => {
    const component = new LoanDocumentsComponent();
    let target = '';
    component.archiveRequested.subscribe((value) => { target = value.id; });

    component.archiveRequested.emit({ kind: 'DOCUMENT', id: 'doc-1', label: 'Adenda' });

    expect(component.documentTypeLabel('SIGNED_CONTRACT')).toBe('Contrato firmado');
    expect(target).toBe('doc-1');
  });

  it('filtra metadatos vacíos en la auditoría', () => {
    const component = new LoanAuditComponent();
    const event = {
      id: 'audit-1',
      action: 'LOAN_UPDATED',
      entityType: 'LOAN',
      metadata: { reason: 'Corrección', ignored: null },
      createdAt: '2026-07-01T12:00:00Z',
      result: 'SUCCESS'
    } as AuditLog;

    expect(component.metadataEntries(event)).toEqual([['reason', 'Corrección']]);
  });

  it('construye edición tipada y conserva garantías como lista', () => {
    /*
     * El diálogo pide el catálogo de denominaciones cuando se desembolsa en
     * efectivo, así que ya no se construye suelto: necesita un contexto de
     * inyección. Aquí se prueba el modo EDIT, que ni lo consulta, pero el
     * componente se crea igual.
     */
    TestBed.configureTestingModule({ providers: [provideHttpClient()] });
    const component = TestBed.runInInjectionContext(
      () => new LoanActionDialogComponent()
    );
    component.mode = 'EDIT';
    component.loan = loanFixture();
    component.ngOnInit();
    component.reason = 'Renegociación autorizada';
    let guarantees: string[] = [];
    component.submitted.subscribe((value) => { guarantees = value.edit?.guarantees ?? []; });

    component.submit(validForm());

    expect(guarantees).toEqual(['Pagaré']);
  });

  it('emite el motivo de archivo sin borrar el objetivo', () => {
    const component = new LoanArchiveDialogComponent();
    component.target = { kind: 'CONTRACT', id: 'contract-1', label: 'Contrato' };
    component.reason = 'Versión reemplazada';
    let reason = '';
    component.submitted.subscribe((value) => { reason = value; });

    component.submit(validForm());

    expect(reason).toBe('Versión reemplazada');
    expect(component.target.id).toBe('contract-1');
  });

  it('a quien creó la solicitud no le ofrece aprobar ni rechazar; a otro revisor sí', () => {
    TestBed.configureTestingModule({
      imports: [LoanDetailHeaderComponent],
      providers: [provideRouter([])]
    });
    const mount = (awaitingOtherReviewer: boolean) => {
      const fixture = TestBed.createComponent(LoanDetailHeaderComponent);
      fixture.componentRef.setInput('loan', { ...loanFixture(), status: 'PENDING_APPROVAL' });
      fixture.componentRef.setInput('canApprove', !awaitingOtherReviewer);
      fixture.componentRef.setInput('awaitingOtherReviewer', awaitingOtherReviewer);
      fixture.componentRef.setInput('reviewable', true);
      fixture.componentRef.setInput('approvable', true);
      fixture.detectChanges();
      const element = fixture.nativeElement as HTMLElement;
      const buttons = [...element.querySelectorAll('button')].map((button) => button.textContent?.trim());
      return { buttons, text: element.textContent ?? '' };
    };

    const own = mount(true);
    expect(own.buttons).not.toContain('Aprobar crédito');
    expect(own.buttons).not.toContain('Rechazar');
    expect(own.text).toContain('Requiere revisión por otro usuario');

    const other = mount(false);
    expect(other.buttons).toContain('Aprobar crédito');
    expect(other.buttons).toContain('Rechazar');
  });
});
