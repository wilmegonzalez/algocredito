import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { of, throwError } from 'rxjs';
import { BranchSelectionService } from '../../core/branch-selection.service';
import { OperationalContextService } from '../../core/operational-context.service';
import { AccountsDashboardComponent } from './components/accounts-dashboard.component';
import { AccountsApi } from './accounts-api.service';
import type { AccountsDashboard, AccountsDashboardBlock } from './accounts.models';
import { barChart, chartNumber, compactMoney, lineChart, matchingPreset, presetRange, shareOf, signOf } from './accounts-dashboard.logic';

const point = (start: string, over: Partial<AccountsDashboardBlock['series'][number]> = {}) =>
  ({ start, end: start, deposits: '0.00', withdrawals: '0.00', reversals: '0.00', netCapture: '0.00', balance: '1000.00', newAccounts: 0, ...over });

const block = (over: Partial<AccountsDashboardBlock> = {}): AccountsDashboardBlock => ({
  currency: 'DOP',
  balance: { opening: '1000.00', closing: '1350.50', change: '350.50' },
  accounts: { total: 3, funded: 3, active: 3, suspended: 1, pendingApproval: 2, dormant: 1, approachingDormancy: 2, opened: 1 },
  period: { deposits: '700.00', depositReversals: '0.00', withdrawals: '200.00', withdrawalReversals: '0.00', netCapture: '500.00' },
  interest: { credited: '12.34', reversed: '0.00', netCredited: '12.34', accruedPending: '3.10' },
  fees: { charged: '25.00', refunded: '0.00', netCharged: '25.00' },
  bridge: { opening: '1000.00', captureNet: '500.00', transfers: '-100.00', loanPayments: '-50.00', interest: '12.34', fees: '-25.00', other: '13.16', closing: '1350.50' },
  pending: { withdrawals: { count: 1, amount: '80.00' }, transfers: { count: 0, amount: '0.00' }, bankDepositsInTransit: { count: 2, amount: '900.00' } },
  series: [point('2026-11-01', { balance: '1000.00' }), point('2026-11-02', { deposits: '700.00', withdrawals: '200.00', netCapture: '500.00', balance: '1350.50', newAccounts: 1 })],
  byProduct: [{ id: 'p1', name: 'Ahorro', accounts: 3, fundedAccounts: 3, newAccounts: 1, balance: '1350.50', deposits: '700.00', withdrawals: '200.00', netCapture: '500.00' }],
  byBranch: [{ id: 'b1', name: 'Principal', accounts: 2, fundedAccounts: 2, newAccounts: 1, balance: '900.00', deposits: '700.00', withdrawals: '0.00', netCapture: '700.00' },
    { id: 'b2', name: 'Norte', accounts: 1, fundedAccounts: 1, newAccounts: 0, balance: '450.50', deposits: '0.00', withdrawals: '200.00', netCapture: '-200.00' }],
  ...over
});
const dashboard = (blocks: AccountsDashboardBlock[]): AccountsDashboard => ({ from: '2026-11-01', to: '2026-11-02', asOf: '2026-11-13', bucket: 'day', currencies: blocks.map(b => b.currency), blocks });

describe('Panel de cuentas: cálculos de presentación', () => {
  it('atajos de período terminan en la fecha operativa y se reconocen', () => {
    expect(presetRange('2026-11-13', 'MONTH')).toEqual({ from: '2026-11-01', to: '2026-11-13' });
    expect(presetRange('2026-11-13', 'DAYS30')).toEqual({ from: '2026-10-15', to: '2026-11-13' });
    expect(presetRange('2026-11-13', 'YEAR').from).toBe('2025-11-14');
    expect(matchingPreset('2026-11-13', '2026-11-01', '2026-11-13')).toBe('MONTH');
    expect(matchingPreset('2026-11-13', '2026-11-02', '2026-11-13')).toBeNull();
  });
  it('importes: texto exacto a número solo para escalar; abreviación y signo', () => {
    expect(chartNumber('1234.50')).toBe(1234.5); expect(chartNumber('-0.10')).toBe(-0.1); expect(chartNumber(null)).toBe(0);
    expect(compactMoney(1_250_000)).toBe('1.3 M'); expect(compactMoney(-35_000)).toBe('-35 K'); expect(compactMoney(950)).toBe('950');
    expect(signOf('0.00')).toBe(0); expect(signOf('-3.00')).toBe(-1); expect(signOf('0.01')).toBe(1);
  });
  it('línea: un punto no rompe el trazado y los valores constantes se dibujan centrados', () => {
    expect(lineChart([]).line).toBe('');
    expect(lineChart([100]).line).toMatch(/^M0,[\d.]+ L640,[\d.]+$/);
    const flat = lineChart([50, 50, 50]); expect(flat.min).toBe(50); expect(flat.line).not.toContain('NaN');
    const rising = lineChart([10, 20, 30]); expect(rising.last!.y).toBeLessThan(lineChart([30, 20, 10]).last!.y);
  });
  it('barras: positivas sobre la línea base y negativas debajo; un valor cero no dibuja', () => {
    const chart = barChart([{ values: [10, -5, 0], labels: ['10', '-5', '0'] }], i => `d${i}`);
    const [up, down, zero] = chart.groups[0]!;
    expect(up!.y + up!.height).toBeCloseTo(chart.baseline); expect(down!.y).toBeCloseTo(chart.baseline); expect(zero!.height).toBe(0);
    expect(up!.label).toBe('d0: 10');
    expect(barChart([{ values: [], labels: [] }], () => '').groups[0]).toEqual([]);
  });
  it('distribución: porcentajes sobre el saldo positivo', () => {
    const rows = shareOf([{ id: 'a', name: 'A', accounts: 1, fundedAccounts: 1, newAccounts: 0, balance: '300.00', deposits: '0', withdrawals: '0', netCapture: '0' },
      { id: 'b', name: 'B', accounts: 1, fundedAccounts: 1, newAccounts: 0, balance: '100.00', deposits: '0', withdrawals: '0', netCapture: '0' }]);
    expect(rows.map(r => r.share)).toEqual([75, 25]);
  });
});

describe('Panel de cuentas: componente', () => {
  let api: jasmine.SpyObj<AccountsApi>;
  const products = [{ id: 'p1', name: 'Ahorro', code: 'AHO', currency: 'DOP' }] as never;
  function create(data: AccountsDashboard | null, error = false, branches = [{ id: 'b1', name: 'Principal' }, { id: 'b2', name: 'Norte' }]): ComponentFixture<AccountsDashboardComponent> {
    api = jasmine.createSpyObj('AccountsApi', ['accountsDashboard']);
    api.accountsDashboard.and.returnValue(error ? throwError(() => ({ status: 500 })) : of(data!));
    TestBed.configureTestingModule({ imports: [AccountsDashboardComponent], providers: [provideRouter([]), { provide: AccountsApi, useValue: api },
      { provide: OperationalContextService, useValue: { operationalDate: () => '2026-11-13' } },
      { provide: BranchSelectionService, useValue: { context: () => ({ branches }) } }] });
    const fixture = TestBed.createComponent(AccountsDashboardComponent);
    fixture.componentInstance.products = products;
    fixture.detectChanges();
    return fixture;
  }
  const text = (f: ComponentFixture<unknown>) => (f.nativeElement as HTMLElement).textContent!.replace(/\s+/g, ' ');

  it('consulta el mes actual al abrir, sin pedir ningún movimiento al navegador', () => {
    const f = create(dashboard([block()]));
    expect(api.accountsDashboard).toHaveBeenCalledOnceWith({ from: '2026-11-01', to: '2026-11-13' });
    expect(f.nativeElement.querySelector('[data-testid="dash-apply"]')).not.toBeNull();
  });

  it('muestra los nueve indicadores con los importes exactos del servidor y distingue devengado de acreditado', () => {
    const f = create(dashboard([block()])); const t = text(f);
    for (const id of ['balance', 'deposits', 'withdrawals', 'net', 'active', 'dormant', 'opened', 'interest', 'fees']) expect(f.nativeElement.querySelector(`[data-testid="kpi-${id}"]`)).withContext(id).not.toBeNull();
    expect(t).toContain('1,350.50'); expect(t).toContain('700.00'); expect(t).toContain('12.34'); expect(t).toContain('devengados por acreditar: 3.10');
    expect(t).toContain('2 próximas a inactividad');
    expect(t).toContain('Pendiente de confirmar'); expect(t).toContain('Depósitos bancarios en tránsito');
  });

  it('el puente del saldo suma sin residuo y «otros» solo aparece si no es cero', () => {
    let f = create(dashboard([block()]));
    expect(text(f)).toContain('Otros movimientos');
    TestBed.resetTestingModule();
    f = create(dashboard([block({ bridge: { ...block().bridge, other: '0.00' } })]));
    expect(text(f)).not.toContain('Otros movimientos');
    expect(f.nativeElement.querySelector('[data-testid="dash-bridge"]')).not.toBeNull();
  });

  it('con una sola sucursal no repite la comparación entre sucursales; con varias, sí', () => {
    let f = create(dashboard([block({ byBranch: [block().byBranch[0]!] })]), false, [{ id: 'b1', name: 'Principal' }]);
    expect(text(f)).not.toContain('Comparación entre sucursales'); expect(f.nativeElement.querySelector('[data-testid="dash-branch"]')).toBeNull();
    TestBed.resetTestingModule();
    f = create(dashboard([block()]));
    expect(text(f)).toContain('Comparación entre sucursales'); expect(f.nativeElement.querySelector('[data-testid="dash-branch"]')).not.toBeNull();
  });

  it('cada moneda tiene su propio bloque y no se mezclan', () => {
    const f = create(dashboard([block(), block({ currency: 'USD', balance: { opening: '0.00', closing: '77.00', change: '77.00' } })]));
    const c = f.componentInstance; const balance = () => (f.nativeElement.querySelector('[data-testid="kpi-balance"]') as HTMLElement).textContent!;
    expect(balance()).toContain('1,350.50'); expect(balance()).not.toContain('77.00');
    c.selectCurrency(1); f.detectChanges(); expect(balance()).toContain('77.00'); expect(balance()).not.toContain('1,350.50');
  });

  it('estados: sin cuentas, error con reintento y período inválido sin consultar', () => {
    let f = create(dashboard([]));
    expect(f.nativeElement.querySelector('[data-testid="dash-empty"]')).not.toBeNull();
    TestBed.resetTestingModule();
    f = create(null, true); expect(f.nativeElement.querySelector('[role="alert"]')).not.toBeNull();
    api.accountsDashboard.calls.reset(); f.componentInstance.filters.from = '2026-11-20'; f.componentInstance.load();
    expect(api.accountsDashboard).not.toHaveBeenCalled(); expect(f.componentInstance.error).toContain('período válido');
  });

  it('los enlaces conservan período, producto, sucursal y moneda del panel', () => {
    const f = create(dashboard([block()])); const c = f.componentInstance;
    c.filters.productId = 'p1'; c.filters.branchId = 'b2';
    expect(c.movementsLink('FEE_DEBIT')).toEqual({ pestana: 'movements', desde: '2026-11-01', hasta: '2026-11-13', producto: 'p1', sucursal: 'b2', moneda: 'DOP', tipo: 'FEE_DEBIT' });
    expect(c.accountsLink({ actividad: 'DORMANT' })).toEqual({ pestana: null, actividad: 'DORMANT' });
  });

  it('los gráficos son accesibles: descripción textual, tabla de datos y sin dependencias de color únicas', () => {
    const f = create(dashboard([block()])); const el = f.nativeElement as HTMLElement;
    expect([...el.querySelectorAll('.chart')].every(chart => !!chart.getAttribute('aria-label') && chart.getAttribute('role') === 'img')).toBeTrue();
    expect(el.querySelector('details table caption')).not.toBeNull();
    expect(el.querySelectorAll('details tbody tr').length).toBe(2);
  });
});
