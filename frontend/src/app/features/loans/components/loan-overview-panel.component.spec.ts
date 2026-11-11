import { TestBed } from '@angular/core/testing';
import type { Installment, LoanDetail } from '../models/loans.models';
import { LoanOverviewPanelComponent } from './loan-overview-panel.component';

function loan(installments: Installment[], extra: Partial<LoanDetail> = {}): LoanDetail {
  return { id: 'l1', currency: 'DOP', operationalDate: '2026-08-17', principalRemaining: 0, installments, ...extra } as unknown as LoanDetail;
}

async function render(detail: LoanDetail): Promise<string> {
  await TestBed.configureTestingModule({ imports: [LoanOverviewPanelComponent] }).compileComponents();
  const fixture = TestBed.createComponent(LoanOverviewPanelComponent);
  fixture.componentRef.setInput('loan', detail);
  fixture.detectChanges();
  return (fixture.nativeElement as HTMLElement).textContent ?? '';
}

const pending = { principal: 100000, totalPayable: 124000, totalInterest: 24000, installmentCount: 12, frequency: 'MONTHLY',
  plannedFirstPaymentDate: '2026-09-15', disbursementDate: null } as Partial<LoanDetail>;

describe('resumen del préstamo sin desembolsar', () => {
  it('presenta las condiciones pactadas, sin saldo, mora ni «Liquidado»', async () => {
    const text = await render(loan([], pending));
    expect(text).not.toContain('Liquidado');
    expect(text).not.toContain('SALDO PENDIENTE');
    expect(text).not.toContain('MORA');
    expect(text).toContain('MONTO A DESEMBOLSAR');
    expect(text).toContain('100,000.00');
    expect(text).toContain('124,000.00');
    expect(text).toContain('24,000.00');
    expect(text).toContain('12');
    expect(text).toContain('El cronograma se genera al desembolsar');
  });

  it('desembolsado sin cuotas todavía no dice «Liquidado» ni «0 / 0»', async () => {
    const text = await render(loan([], { disbursementDate: '2026-08-01' }));
    expect(text).not.toContain('Liquidado');
    expect(text).not.toContain('0 / 0');
    expect(text).toContain('Sin cuotas aún');
    expect(text).toContain('Sin cronograma');
  });

  it('con todas las cuotas pagadas sigue diciendo «Liquidado» y enseña lo cobrado', async () => {
    const paid = { id: 'i1', installmentNumber: 1, dueDate: '2026-07-01', principalAmount: 1000, interestAmount: 240,
      totalAmount: 1240, paidAmount: 1240, remainingAmount: 0, status: 'PAID' } as Installment;
    const text = await render(loan([paid], { disbursementDate: '2026-06-01', amountPaid: 1240 }));
    expect(text).toContain('Liquidado');
    expect(text).toContain('1 / 1');
    expect(text).toContain('Cobrado');
    expect(text).toContain('1,240.00');
  });
});
