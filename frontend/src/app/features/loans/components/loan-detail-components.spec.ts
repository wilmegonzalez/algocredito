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
import { loanOverview } from '../domain/loan-overview.logic';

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
  it('el atraso y los montos derivados salen una sola vez del resumen, sin modificar el préstamo', () => {
    const loan = loanFixture();
    const before = JSON.stringify(loan);
    const overview = loanOverview(loan);

    expect(overview.overdueAmount).toBe(2_000);
    expect(overview.worstDaysOverdue).toBe(5);
    expect(overview.nextDueDate).toContain('2026-07-05');
    expect(overview.nextInstallment?.installmentNumber).toBe(1);
    expect(JSON.stringify(loan)).toBe(before);
  });

  it('la pestaña Resumen enseña condiciones y, sin desembolsar, los requisitos; no repite cifras de saldo', () => {
    TestBed.configureTestingModule({ imports: [LoanSummaryComponent] });
    const mount = (loan: LoanDetail) => {
      const fixture = TestBed.createComponent(LoanSummaryComponent);
      fixture.componentRef.setInput('loan', loan);
      fixture.detectChanges();
      return (fixture.nativeElement as HTMLElement).textContent ?? '';
    };
    const active = mount({ ...loanFixture(), disbursementDate: '2026-06-01' });
    expect(active).toContain('Condiciones del crédito');
    expect(active).toContain('Capital de trabajo');
    expect(active).toContain('Mensual');
    expect(active).not.toContain('Requisitos para desembolsar');
    expect(active).not.toContain('SALDO PENDIENTE');

    const pending = mount({ ...loanFixture(), status: 'APPROVED_PENDING_DOCUMENTS', firstPaymentDate: undefined,
      readiness: { identityDocumentComplete: true, signedContractComplete: false, signedContractCopyComplete: false,
        missingRequirements: ['SIGNED_CONTRACT'] } } as unknown as LoanDetail);
    expect(pending).toContain('Requisitos para desembolsar');
    expect(pending).toContain('Planificada');
    expect(pending).toMatch(/Contrato firmado\s*pendiente/);
    expect(pending).toMatch(/Documento de identidad\s*completo/);
  });

  it('la cabecera nombra el estado una vez y no repite como siguiente paso el botón que ya ofrece', () => {
    TestBed.configureTestingModule({ imports: [LoanDetailHeaderComponent], providers: [provideRouter([])] });
    const mount = (inputs: Record<string, unknown>) => {
      const fixture = TestBed.createComponent(LoanDetailHeaderComponent);
      for (const [name, value] of Object.entries(inputs)) fixture.componentRef.setInput(name, value);
      fixture.detectChanges();
      const element = fixture.nativeElement as HTMLElement;
      return {
        labels: [...element.querySelectorAll('a, button')].map((node) => node.textContent?.trim() ?? ''),
        badges: element.querySelectorAll('app-status-badge').length,
        text: element.textContent ?? ''
      };
    };
    const active = mount({ loan: loanFixture(), canRegisterPayment: true });
    expect(active.labels.filter((label) => label.includes('Registrar pago')).length).toBe(1);
    expect(active.badges).toBe(1);
    expect(active.text).toContain('Registra los cobros');

    const ready = mount({ loan: { ...loanFixture(), status: 'READY_FOR_DISBURSEMENT' }, canDisburse: true });
    expect(ready.labels.filter((label) => label === 'Confirmar desembolso').length).toBe(1);

    // Sin permiso de desembolsar, el bloqueo se explica: no hay botón arriba que lo sustituya.
    const blocked = mount({ loan: { ...loanFixture(), status: 'READY_FOR_DISBURSEMENT' }, canDisburse: false });
    expect(blocked.text).toContain('Solo una persona con permiso de desembolsar');
  });

  it('delega acciones del encabezado mediante eventos tipados', () => {
    const component = new LoanDetailHeaderComponent();
    let action = '';
    component.actionRequested.subscribe((value) => { action = value; });

    component.actionRequested.emit('APPROVE');

    expect(action).toBe('APPROVE');
  });

  it('mantiene etiquetas de pagos en componente presentacional', () => {
    const component = new LoanHistoryComponent();
    component.loan = loanFixture();

    expect(component.methodLabel('CASH')).toBe('Efectivo');
    expect(component.paymentTypeLabel(component.loan.payments[0])).toBe('Pago de cuota');
    expect(component.paymentDate('2026-07-03T12:00:00Z')).toContain('2026');
  });

  it('centraliza etiquetas documentales y solicitudes de archivo', () => {
    const component = new LoanDocumentsComponent();
    let target = '';
    component.archiveRequested.subscribe((value) => { target = value.id; });

    component.archiveRequested.emit({ kind: 'DOCUMENT', id: 'doc-1', label: 'Adenda' });

    expect(component.documentTypeLabel('SIGNED_CONTRACT')).toBe('Contrato firmado');
    expect(target).toBe('doc-1');
  });

  it('un anexo elegido y no enviado se nombra, dice que falta adjuntarlo y se puede quitar', () => {
    TestBed.configureTestingModule({ imports: [LoanDocumentsComponent] });
    const fixture = TestBed.createComponent(LoanDocumentsComponent);
    fixture.componentRef.setInput('loanStatus', 'ACTIVE');
    fixture.componentRef.setInput('canManage', true);
    fixture.componentRef.setInput('documentFile', new File(['%PDF-1.4'], 'anexo-garantia.pdf', { type: 'application/pdf' }));
    fixture.componentRef.setInput('documentTitle', 'Anexo de garantía');
    let cleared = 0;
    fixture.componentInstance.supportingFileCleared.subscribe(() => { cleared += 1; });
    fixture.detectChanges();
    const element = fixture.nativeElement as HTMLElement;
    const notice = element.querySelector('[data-testid="pending-attachment"]');
    expect(notice?.textContent).toContain('anexo-garantia.pdf');
    expect(notice?.textContent).toContain('sin adjuntar todavía');
    expect(notice?.getAttribute('role')).toBe('status');
    const attach = [...element.querySelectorAll('button')].find((button) => button.textContent?.trim() === 'Adjuntar');
    expect(attach?.disabled).toBeFalse();
    (notice?.querySelector('button') as HTMLButtonElement).click();
    expect(cleared).toBe(1);

    fixture.componentRef.setInput('documentFile', null);
    fixture.detectChanges();
    expect(element.querySelector('[data-testid="pending-attachment"]')).toBeNull();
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
