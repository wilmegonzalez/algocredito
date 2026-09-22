import {
  readWaiverTab,
  readWaiverView,
  visibleLateFeeTotal,
  visibleWaiverLoans,
  waiverInstallmentCount,
  waiverRows
} from './late-fee-waivers.logic';
import type { LateFeeLoan } from '../models/collections.models';

function cuota(id: string, lateFeeOutstanding: number) {
  return {
    id,
    installmentNumber: Number(id.slice(-1)),
    dueDate: '2026-08-31',
    outstandingAmount: 1500,
    lateFeeOutstanding,
    daysOverdue: 5,
    lateFeeDaily: 1.5
  };
}

function prestamo(patch: Partial<LateFeeLoan> = {}): LateFeeLoan {
  return {
    loanId: 'prestamo-1',
    loanNumber: 'PRE-2026-0001',
    currency: 'DOP',
    clientId: 'cliente-1',
    clientName: 'Ana Pérez',
    clientDocument: '001-1234567-8',
    lateFeeTotal: 3,
    lateFeeDailyTotal: 1.5,
    installments: [cuota('cuota-1', 3)],
    ...patch
  } as LateFeeLoan;
}

describe('condonación de mora, decisiones de pantalla', () => {
  it('abre en lo pendiente y por préstamo, pase lo que pase en el navegador', () => {
    expect(readWaiverTab('GRANTED')).toBe('GRANTED');
    expect(readWaiverTab('BASURA')).toBe('PENDING');
    expect(readWaiverTab(null)).toBe('PENDING');
    expect(readWaiverView('ALL')).toBe('ALL');
    expect(readWaiverView('CUALQUIERA')).toBe('BY_LOAN');
  });

  it('busca por cliente, número de préstamo y documento', () => {
    const cartera = [
      prestamo(),
      prestamo({
        loanId: 'prestamo-2', loanNumber: 'PRE-2026-0002',
        clientName: 'Luis Gómez', clientDocument: '002-7654321-9'
      })
    ];
    expect(visibleWaiverLoans(cartera, 'luis').map((l) => l.loanId))
      .toEqual(['prestamo-2']);
    expect(visibleWaiverLoans(cartera, 'PRE-2026-0001').map((l) => l.loanId))
      .toEqual(['prestamo-1']);
    expect(visibleWaiverLoans(cartera, '002-7654321').map((l) => l.loanId))
      .toEqual(['prestamo-2']);
    // Sin búsqueda no se esconde a nadie.
    expect(visibleWaiverLoans(cartera, '   ').length).toBe(2);
  });

  /*
   * La pregunta de la vista plana es dónde está el dinero. En orden de número
   * de préstamo había que recorrerla entera para responderla.
   */
  it('pone primero la cuota con más mora', () => {
    const cartera = [
      prestamo({ installments: [cuota('cuota-1', 3), cuota('cuota-2', 40)] }),
      prestamo({
        loanId: 'prestamo-2',
        installments: [cuota('cuota-3', 12)]
      })
    ];
    expect(waiverRows(cartera).map((fila) => fila.installment.id))
      .toEqual(['cuota-2', 'cuota-3', 'cuota-1']);
    // Y cada fila sabe de qué préstamo viene, para poder condonarla ahí mismo.
    expect(waiverRows(cartera)[0]!.loan.loanId).toBe('prestamo-1');
    expect(waiverInstallmentCount(cartera)).toBe(3);
  });

  it('suma la mora de lo que se está viendo, no la de la cartera entera', () => {
    const cartera = [
      prestamo({ lateFeeTotal: 3 }),
      prestamo({ loanId: 'prestamo-2', clientName: 'Luis Gómez', lateFeeTotal: 40 })
    ];
    expect(visibleLateFeeTotal(cartera)).toBe(43);
    expect(visibleLateFeeTotal(visibleWaiverLoans(cartera, 'luis'))).toBe(40);
  });
});
