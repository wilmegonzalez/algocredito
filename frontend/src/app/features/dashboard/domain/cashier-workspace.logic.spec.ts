import {
  activityLabel, activityLink, activitySign, cashierStateView, hasCashToShow, splitActions
} from './cashier-workspace.logic';
import type { HomeCashier, HomeCashierActivity } from '../models/dashboard.models';

/**
 * El puesto de caja traduce el estado real a palabras y decide qué acción
 * va primero; no calcula importes ni inventa pasos. Estas pruebas cubren
 * cada estado que manda el servidor, la actividad sin códigos y el enlace
 * al recibo.
 */
describe('puesto de caja', () => {
  const base: HomeCashier = {
    assignment: { registerId: 'r1', registerCode: 'CAJA-02', registerName: 'Caja 02', branchId: 'b1', branchName: 'Principal', currency: 'DOP' },
    session: null, state: 'NO_SESSION', openingDelivery: null, recentActivity: [],
    closurePending: false, differences: 0, differencesInReview: 0
  };

  it('sin caja asignada dice a quién pedirla y por qué no puede cobrar', () => {
    const view = cashierStateView({ ...base, assignment: null, state: 'NO_ASSIGNMENT' });
    expect(view.label).toBe('Sin caja asignada');
    expect(view.nextStep).toContain('oficial de caja');
    expect(view.blockedReason).toContain('no puedes cobrar');
    expect(hasCashToShow('NO_ASSIGNMENT')).toBeFalse();
  });

  it('sin jornada explica cómo se abre: confirmando el fondo si ya llegó', () => {
    expect(cashierStateView(base).nextStep).toBe('Esperando la entrega del fondo inicial por tu oficial de caja.');
    const withDelivery = cashierStateView({
      ...base, openingDelivery: { id: 'd1', reference: 'ENT-000031', amount: '20000.00', currency: 'DOP', officerName: 'Luis' }
    });
    expect(withDelivery.nextStep).toContain('ENT-000031');
    expect(withDelivery.nextStep).toContain('confírmalo para abrir la caja');
    expect(cashierStateView({ ...base, state: 'PENDING_FUNDING' }).label).toBe('Esperando fondo');
  });

  it('cada estado de la jornada tiene nombre, tono y siguiente paso', () => {
    expect(cashierStateView({ ...base, state: 'OPEN' })).toEqual(jasmine.objectContaining({ label: 'Abierta', tone: 'POSITIVE', blockedReason: '' }));
    expect(cashierStateView({ ...base, state: 'OPEN' }).nextStep).toContain('Registra los cobros');
    expect(cashierStateView({ ...base, state: 'CLOSURE_OVERDUE' })).toEqual(jasmine.objectContaining({ label: 'Jornada anterior sin cerrar', tone: 'NEGATIVE' }));
    expect(cashierStateView({ ...base, state: 'IN_REVIEW' }).nextStep).toContain('oficial de caja');
    expect(cashierStateView({ ...base, state: 'APPROVED' }).nextStep).toContain('cierre definitivo');
    expect(cashierStateView({ ...base, state: 'REJECTED' })).toEqual(jasmine.objectContaining({ label: 'Cierre rechazado', tone: 'NEGATIVE' }));
    expect(cashierStateView({ ...base, state: 'REJECTED' }).nextStep).toContain('declara el cierre de nuevo');
    for (const state of ['PENDING_FUNDING', 'OPEN', 'CLOSURE_OVERDUE', 'IN_REVIEW', 'APPROVED', 'REJECTED'] as const) {
      expect(hasCashToShow(state)).toBeTrue();
    }
  });

  it('la acción principal es la primera primaria habilitada; el resto son secundarias', () => {
    const { primary, secondary } = splitActions([
      { code: 'VIEW_RECEIPTS', label: 'Ver recibos', route: '/pagos', enabled: true, tone: 'secondary' },
      { code: 'REGISTER_PAYMENT', label: 'Registrar pago', route: '/pagos', enabled: true, tone: 'primary' },
      { code: 'OLD', label: 'Bloqueada', route: '/x', enabled: false, tone: 'primary' }
    ]);
    expect(primary?.code).toBe('REGISTER_PAYMENT');
    expect(secondary.map((action) => action.code)).toEqual(['VIEW_RECEIPTS']);
    expect(splitActions([]).primary).toBeNull();
  });

  const item = (partial: Partial<HomeCashierActivity>): HomeCashierActivity => ({
    id: 'x', kind: 'PAYMENT', at: '2026-09-18T14:34:00Z', reference: 'REC-000425', subject: 'Juan Pérez',
    detail: null, amount: '4000.00', currency: 'DOP', direction: 'IN', status: 'CONFIRMED', ...partial
  });

  it('la actividad se nombra sin códigos y con signo según lo que hizo con la gaveta', () => {
    expect(activityLabel(item({}))).toBe('Pago');
    expect(activitySign(item({}))).toBe('+');
    expect(activityLabel(item({ kind: 'PAYMENT_VOID', status: 'VOIDED' }))).toBe('Pago anulado');
    expect(activitySign(item({ kind: 'PAYMENT_VOID', status: 'VOIDED' }))).toBe('−');
    expect(activityLabel(item({ kind: 'DELIVERY', status: 'PENDING_CONFIRMATION' }))).toBe('Entrega por confirmar');
    expect(activitySign(item({ kind: 'DELIVERY', status: 'PENDING_CONFIRMATION' }))).toBe('');
    expect(activityLabel(item({ kind: 'DELIVERY' }))).toBe('Fondo recibido');
    expect(activityLabel(item({ kind: 'RETURN', direction: 'OUT' }))).toBe('Efectivo entregado');
    expect(activitySign(item({ kind: 'RETURN', direction: 'OUT' }))).toBe('−');
    expect(activityLabel(item({ kind: 'TRANSFER', status: 'REJECTED', direction: 'OUT' }))).toBe('Traslado rechazado');
    expect(activityLabel(item({ kind: 'TRANSFER', status: 'RECEIVED' }))).toBe('Traslado recibido');
    expect(activityLabel(item({ kind: 'MOVEMENT', detail: 'AUTHORIZED_EXPENSE', direction: 'OUT', status: 'POSTED' }))).toBe('Gasto autorizado');
    expect(activityLabel(item({ kind: 'MOVEMENT', detail: 'ADDITIONAL_FUND', status: 'REVERSED' }))).toBe('Fondo adicional (reversado)');
    expect(activityLabel(item({ kind: 'MOVEMENT', detail: 'ALGO_NUEVO', status: 'POSTED' }))).toBe('Movimiento');
  });

  it('solo los cobros abren un recibo, por su número', () => {
    expect(activityLink(item({}))).toEqual({ label: 'Ver recibo', route: '/pagos', query: { search: 'REC-000425' } });
    expect(activityLink(item({ kind: 'PAYMENT_VOID' }))?.query).toEqual({ search: 'REC-000425' });
    expect(activityLink(item({ kind: 'DELIVERY' }))).toBeNull();
    expect(activityLink(item({ kind: 'MOVEMENT' }))).toBeNull();
  });
});
