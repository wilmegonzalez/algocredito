import {
  COLLECTION_LIST_VIEWS,
  COLLECTION_PAGE_SIZES,
  chargesTotal,
  isPastDue,
  overdueLabel,
  readCollectionListView,
  readCollectionPageSize,
  riskHint,
  riskLabel,
  totalDueNow
} from './collections-page.logic';
import type { DelinquencyItem } from '../models/collections.models';

function prestamo(patch: Partial<DelinquencyItem> = {}): DelinquencyItem {
  return {
    id: 'prestamo-1',
    loanNumber: 'PRE-2026-0001',
    clientId: 'cliente-1',
    clientName: 'Ana Pérez',
    phone: '8095550101',
    currency: 'DOP',
    operationalDate: '2026-09-05',
    nextDueDate: '2026-08-31',
    daysOverdue: 5,
    principalOverdue: 1475.94,
    interestOverdue: 55.38,
    contractualChargesOverdue: 0,
    overdueAmount: 1531.32,
    upcomingAmount: 0,
    lateFeeAmount: 3.02,
    fixedPenaltyAmount: 0,
    lateCharges: 3.02,
    riskLevel: 'LOW',
    ...patch
  };
}

describe('mora y cobranza', () => {
  it('vuelve a la tabla cuando lo guardado no es una vista', () => {
    expect(readCollectionListView('CARDS')).toBe('CARDS');
    expect(readCollectionListView('COMPACT')).toBe('COMPACT');
    expect(readCollectionListView('GALERIA')).toBe('TABLE');
    expect(readCollectionListView(null)).toBe('TABLE');
  });

  it('ofrece las mismas tres vistas que los demás listados', () => {
    expect(COLLECTION_LIST_VIEWS.map((view) => view.value))
      .toEqual(['CARDS', 'TABLE', 'COMPACT']);
  });

  it('solo acepta tamaños de página que el servidor admite', () => {
    expect(COLLECTION_PAGE_SIZES).toEqual([25, 50, 100]);
    expect(readCollectionPageSize('50')).toBe(50);
    // 500 supera el máximo del backend; 0 y la basura no son un tamaño.
    expect(readCollectionPageSize('500')).toBe(25);
    expect(readCollectionPageSize('0')).toBe(25);
    expect(readCollectionPageSize('muchos')).toBe(25);
    expect(readCollectionPageSize(null)).toBe(25);
  });

  it('nombra el riesgo en español y explica de cuántos días habla', () => {
    expect(riskLabel('CRITICAL')).toBe('Crítico');
    expect(riskLabel('CURRENT')).toBe('Al día');
    // Un nivel que no conozca se enseña tal cual antes que en blanco.
    expect(riskLabel('DESCONOCIDO')).toBe('DESCONOCIDO');
    expect(riskHint('MEDIUM')).toContain('31');
    expect(riskHint('MEDIUM')).toContain('60');
    expect(riskHint('CRITICAL')).toContain('90');
  });

  it('dice «Sin atraso» en vez de obligar a leer un cero', () => {
    expect(overdueLabel(0)).toBe('Sin atraso');
    expect(overdueLabel(1)).toBe('1 día');
    expect(overdueLabel(5)).toBe('5 días');
  });

  it('suma en un solo número lo que hay que cobrar hoy', () => {
    // Estaba repartido en tres columnas que había que sumar de cabeza.
    const item = prestamo({
      principalOverdue: 1000, interestOverdue: 50,
      contractualChargesOverdue: 10, lateCharges: 3
    });
    expect(totalDueNow(item)).toBe(1063);
    expect(chargesTotal(item)).toBe(13);
  });

  /*
   * La fecha operativa la fija la empresa en el servidor. Comparar contra el
   * reloj del navegador marcaría vencidas cuotas que el sistema considera al
   * día en un equipo con la hora corrida.
   */
  it('mide el vencimiento contra la fecha operativa, no contra el reloj local', () => {
    expect(isPastDue(prestamo({
      nextDueDate: '2026-08-31', operationalDate: '2026-09-05'
    }))).toBe(true);
    expect(isPastDue(prestamo({
      nextDueDate: '2026-10-03', operationalDate: '2026-09-05'
    }))).toBe(false);
    // El mismo día no está vencido todavía.
    expect(isPastDue(prestamo({
      nextDueDate: '2026-09-05', operationalDate: '2026-09-05'
    }))).toBe(false);
    // Sin cuota futura no hay nada que vencer.
    expect(isPastDue(prestamo({ nextDueDate: undefined }))).toBe(false);
  });
});
