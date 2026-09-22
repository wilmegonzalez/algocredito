import {
  cashierCashSummary, closureChecklist, closureOutcome, countSummary, declarationDifference
} from './cashier-day';
import type { CashDifference, CashFundDelivery, CashSessionDetail } from '../models/cash.models';
import { formatMoney } from '../../../shared/utils/currency';

/**
 * La jornada del cajero en palabras: la cuenta de la gaveta cuadra con el
 * esperado del servidor, la lista previa al cierre sale de hechos reales
 * (entregas vivas, diferencias propias), el conteo dice en vivo cuánto falta
 * o sobra, y el resultado del cierre trae hora, saldo, diferencia y referencia.
 */
describe('jornada del cajero', () => {
  const money = (amount: number, currency: string) => formatMoney(amount, currency);

  const detail = (patch: Partial<CashSessionDetail['summary'][number]> = {}, movements: CashSessionDetail['movements'] = []) => ({
    session: { currency: 'DOP' },
    summary: [{
      code: 'CASH', name: 'Efectivo', paymentCount: 3, expectedAmount: 23500, paymentAmount: 4000,
      openingAmount: 20000, movementAmount: -500, custodyAmount: 0,
      requiresReference: false, requiresEvidence: false, requiresBankReconciliation: false, ...patch
    }],
    movements
  }) as unknown as CashSessionDetail;

  const movement = (direction: 'INFLOW' | 'OUTFLOW', amount: number, status = 'POSTED') => ({
    id: `m-${direction}-${amount}`, direction, amount, status, currency: 'DOP', movementType: 'OTHER',
    category: 'x', reason: 'x', createdBy: 'x', createdAt: '2026-09-18T10:00:00Z'
  }) as unknown as CashSessionDetail['movements'][number];

  it('saldo inicial + entradas − salidas cuadra con el esperado que fija el servidor', () => {
    const summary = cashierCashSummary(detail({}, [movement('OUTFLOW', 500)]))!;
    expect(summary).toEqual({ currency: 'DOP', opening: 20000, entries: 4000, outflows: 500, expected: 23500 });
    expect(summary.opening + summary.entries - summary.outflows).toBe(summary.expected);
  });

  it('las entregas del oficial entran y las devoluciones salen; lo reversado no cuenta', () => {
    const received = cashierCashSummary(detail({ custodyAmount: 5000, expectedAmount: 29000 }, [movement('INFLOW', 100, 'REVERSED')]))!;
    expect(received.entries).toBe(9000);
    expect(received.outflows).toBe(0);
    const returned = cashierCashSummary(detail({ custodyAmount: -3000, expectedAmount: 21000 }))!;
    expect(returned.entries).toBe(4000);
    expect(returned.outflows).toBe(3000);
    expect(cashierCashSummary(null)).toBeNull();
  });

  const delivery = (patch: Partial<CashFundDelivery>): CashFundDelivery => ({
    id: 'd1', branchId: 'b1', branchName: 'Principal', custodyId: 'c1', cashSessionId: 's1', cashRegisterId: 'r1',
    cashRegisterName: 'Caja 02', officerUserId: 'o1', officerName: 'Luis Gómez', cashierUserId: 'u1', cashierName: 'María',
    currency: 'DOP', deliveryType: 'ADDITIONAL', direction: 'OFFICER_TO_CASHIER', amount: 5000, deliveryCode: 'ENT-000031',
    status: 'PENDING_CONFIRMATION', reason: 'x', registeredAt: '2026-09-18T10:00:00Z', ...patch
  });
  const difference = (patch: Partial<CashDifference>): CashDifference => ({
    id: 'x1', status: 'PENDING_EXPLANATION', amount: '500.00', currency: 'DOP', responsibleUserId: 'u1', ...patch
  } as CashDifference);

  it('la lista previa al cierre: todo en orden', () => {
    const list = closureChecklist({ sessionId: 's1', userId: 'u1', deliveries: [], differences: [], money });
    expect(list.items.map((item) => [item.code, item.ok])).toEqual([['DELIVERIES', true], ['RETURNS', true], ['DIFFERENCES', true]]);
    expect(list.blockers).toEqual([]);
  });

  it('una entrega sin confirmar bloquea y lleva a confirmarla; la de otra jornada no cuenta', () => {
    const list = closureChecklist({
      sessionId: 's1', userId: 'u1', differences: [], money,
      deliveries: [delivery({}), delivery({ id: 'd2', cashSessionId: 'otra' }), delivery({ id: 'd3', status: 'CONFIRMED' })]
    });
    const item = list.items.find((entry) => entry.code === 'DELIVERIES')!;
    expect(item.ok).toBeFalse();
    expect(item.blocking).toBeTrue();
    expect(item.label).toBe('Hay una entrega de efectivo sin confirmar');
    expect(item.detail).toBe('ENT-000031 · RD$ 5,000.00 de Luis Gómez');
    expect(item.action).toEqual({ label: 'Confirmar entrega', deliveryId: 'd1' });
    expect(list.blockers).toEqual(['Hay una entrega de efectivo sin confirmar']);
  });

  it('una devolución sin confirmar por el oficial también bloquea el cierre', () => {
    const list = closureChecklist({
      sessionId: 's1', userId: 'u1', differences: [], money,
      deliveries: [delivery({ direction: 'CASHIER_TO_OFFICER', deliveryType: 'RETURN', deliveryCode: 'DEV-000004', amount: 8000 })]
    });
    const item = list.items.find((entry) => entry.code === 'RETURNS')!;
    expect(item.blocking).toBeTrue();
    expect(item.label).toBe('Una devolución espera la confirmación del oficial');
    expect(item.detail).toBe('DEV-000004 · RD$ 8,000.00');
  });

  it('una diferencia propia por explicar se enseña con su importe y no bloquea declarar', () => {
    const list = closureChecklist({
      sessionId: 's1', userId: 'u1', deliveries: [], money,
      differences: [difference({}), difference({ id: 'x2', responsibleUserId: 'otro' }), difference({ id: 'x3', status: 'UNDER_REVIEW' })]
    });
    const item = list.items.find((entry) => entry.code === 'DIFFERENCES')!;
    expect(item.ok).toBeFalse();
    expect(item.blocking).toBeFalse();
    expect(item.label).toBe('Existe una diferencia de RD$ 500.00 por explicar');
    expect(item.action).toEqual({ label: 'Revisar diferencia', differenceId: 'x1' });
    expect(list.blockers).toEqual([]);
  });

  it('el conteo por denominaciones dice en vivo cuánto falta o sobra', () => {
    const line = {
      declaredAmount: 0,
      denominationLines: [
        { denominationId: 'a', faceValue: 2000, kind: 'BILL' as const, quantity: 10 },
        { denominationId: 'b', faceValue: 1000, kind: 'BILL' as const, quantity: 3 },
        { denominationId: 'c', faceValue: 500, kind: 'BILL' as const, quantity: 0 }
      ]
    };
    expect(countSummary(line, 23500)).toEqual({ counted: 23000, expected: 23500, difference: -500, kind: 'SHORTAGE' });
    line.denominationLines[2].quantity = 1;
    expect(countSummary(line, 23500).kind).toBe('BALANCED');
    line.denominationLines[2].quantity = 2;
    expect(countSummary(line, 23500)).toEqual(jasmine.objectContaining({ difference: 500, kind: 'OVERAGE' }));
    // Sin billetes, cuenta lo declarado.
    expect(countSummary({ declaredAmount: 1200, denominationLines: [] }, 1250).difference).toBe(-50);
  });

  it('la diferencia de toda la declaración suma todos los métodos', () => {
    const total = declarationDifference(
      [
        { method: 'CASH', declaredAmount: 23000, denominationLines: [] },
        { method: 'TRANSFER', declaredAmount: 1100, denominationLines: [] }
      ],
      [{ code: 'CASH', expectedAmount: 23500 }, { code: 'TRANSFER', expectedAmount: 1000 }]
    );
    expect(total).toBe(-400);
  });

  it('el resultado del cierre trae hora, saldo, diferencia y referencia legible', () => {
    const sent = closureOutcome({
      result: { revision: 1, declaredTotal: '23000.00', differenceTotal: '-500.00', submittedAt: '2026-09-18T21:05:00Z' },
      sessionCode: 'CAJ-000017', currency: 'DOP', now: '2026-09-18T21:06:00Z'
    });
    expect(sent).toEqual({ closedDirectly: false, at: '2026-09-18T21:05:00Z', declaredTotal: 23000, differenceTotal: -500, reference: 'CAJ-000017 · declaración 1', currency: 'DOP' });
    const direct = closureOutcome({ result: { closedDirectly: true, closedAt: '2026-09-18T21:07:00Z' }, sessionCode: 'CAJ-000017', currency: 'DOP', now: 'x' });
    expect(direct.closedDirectly).toBeTrue();
    expect(direct.at).toBe('2026-09-18T21:07:00Z');
    expect(direct.reference).toBe('CAJ-000017');
  });
});
