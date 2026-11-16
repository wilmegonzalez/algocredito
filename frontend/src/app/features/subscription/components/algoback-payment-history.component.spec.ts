import { TestBed } from '@angular/core/testing';
import { of, Subject, throwError } from 'rxjs';
import { AlgoBackPaymentHistoryComponent } from './algoback-payment-history.component';
import { SubscriptionApiService } from '../data-access/subscription-api.service';
import type { AlgoBackBillingOverview } from '../models/subscription.models';

describe('AlgoBackPaymentHistoryComponent', () => {
  let api: jasmine.SpyObj<SubscriptionApiService>;
  const billing: AlgoBackBillingOverview = { authority: 'ALGOBACK', provisioningStatus: 'READY',
    subscriptionLinked: true, state: 'activa', freshness: 'FRESH' };
  beforeEach(() => {
    api = jasmine.createSpyObj<SubscriptionApiService>('SubscriptionApiService', ['algoBackPayments']);
    api.algoBackPayments.and.returnValue(of({ items: [], page: 1, limit: 25, total: 0, stale: false }));
    TestBed.configureTestingModule({ imports: [AlgoBackPaymentHistoryComponent],
      providers: [{ provide: SubscriptionApiService, useValue: api }] });
  });
  afterEach(() => TestBed.resetTestingModule());
  function mount() {
    const fixture = TestBed.createComponent(AlgoBackPaymentHistoryComponent);
    fixture.componentRef.setInput('billing', billing); fixture.detectChanges(); return fixture;
  }
  it('muestra origen USD, cobro DOP, tasa y e-CF con formato monetario', () => {
    api.algoBackPayments.and.returnValue(of({
      items: [{
        paymentId: 91, date: '2026-09-08T12:00:00Z', amount: 1234.5,
        currency: 'DOP', sourceAmount: 20, sourceCurrency: 'USD',
        exchangeRate: 61.725, method: 'tarjeta', status: 'completado',
        encf: 'E310000000001'
      }],
      page: 1, limit: 25, total: 1, stale: false
    }));

    const fixture = mount();
    // El detalle secundario se consulta bajo demanda sin saturar la tabla.
    expect(fixture.nativeElement.textContent).not.toContain('Precio del plan');
    const detail = fixture.nativeElement.querySelector('.history-row button') as HTMLButtonElement;
    expect(detail.getAttribute('aria-expanded')).toBe('false');
    detail.click();
    fixture.detectChanges();
    expect(detail.getAttribute('aria-expanded')).toBe('true');
    const text = fixture.nativeElement.textContent as string;
    expect(text).toContain('Precio del plan');
    expect(text).toContain('US$ 20.00');
    expect(text).toContain('Tipo de cambio');
    expect(text).toContain('RD$ 61.73 / US$1');
    expect(text).toContain('Monto');
    expect(text).toContain('RD$ 1,234.50');
    expect(text).toContain('Método');
    expect(text).toContain('Tarjeta');
    expect(text).not.toContain('2026-09-08T12:00:00Z');
    expect(text).toContain('Completado');
    expect(text).toContain('Comprobante fiscal');
    expect(text).toContain('E310000000001');
  });

  it('oculta conversión y e-CF cuando datos opcionales no vienen', () => {
    api.algoBackPayments.and.returnValue(of({
      items: [{
        paymentId: 92, date: '2026-09-09T12:00:00Z', amount: 35,
        currency: 'USD', sourceAmount: null, sourceCurrency: null,
        exchangeRate: null, method: null, status: 'pendiente', encf: null
      }],
      page: 1, limit: 25, total: 1, stale: false
    }));

    const fixture = mount();
    (fixture.nativeElement.querySelector('.history-row button') as HTMLButtonElement).click();
    fixture.detectChanges();
    const text = fixture.nativeElement.textContent as string;
    expect(text).toContain('US$ 35.00');
    expect(text).toContain('No informado');
    expect(text).not.toContain('Precio del plan');
    expect(text).not.toContain('Tipo de cambio');
    // La columna e-CF existe en la tabla, pero sin comprobante no inventa uno.
    expect((fixture.nativeElement.querySelector('.history-row .encf') as HTMLElement).textContent?.trim()).toBe('—');
    expect(text).not.toContain('No disponible');
  });
  it('presenta el pago AZUL como tarjeta sin atribuirle la tarjeta actual', () => {
    api.algoBackPayments.and.returnValue(of({items: [{paymentId: 164,
      date: '2026-10-14T00:00:00.000Z', amount: 72.28, currency: 'DOP',
      sourceAmount: 1, sourceCurrency: 'USD', exchangeRate: 61.25,
      method: 'azul', status: 'completado', encf: 'E320000000029'}],
      page: 1, limit: 25, total: 1, stale: false}));
    const fixture = mount();
    expect(fixture.nativeElement.querySelector('[data-label="Método de pago"]').textContent).toContain('Tarjeta');
    (fixture.nativeElement.querySelector('.history-row button') as HTMLButtonElement).click(); fixture.detectChanges();
    const text = fixture.nativeElement.textContent as string;
    expect(text).toContain('Procesado por'); expect(text).toContain('AZUL');
    expect(text).not.toContain('0747'); expect(text).not.toContain('Visa');
    expect(text).toContain('RD$ 72.28'); expect(text).toContain('US$ 1.00');
  });

  it('distingue consulta fallida de historial vacío y permite volver a consultar', () => {
    api.algoBackPayments.and.returnValue(throwError(() => new Error('offline')));
    const fixture = mount();
    expect(fixture.nativeElement.textContent).toContain('No pudimos consultar tus pagos');
    expect(fixture.nativeElement.textContent).not.toContain('No hay pagos para los criterios');
    api.algoBackPayments.and.returnValue(of({items: [], page: 1, limit: 25, total: 0, stale: false}));
    (fixture.nativeElement.querySelector('button') as HTMLButtonElement).click(); fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('No hay pagos para los criterios');
  });
  it('cancela la lectura anterior y no consulta sin suscripción', () => {
    const pending = new Subject<never>(); api.algoBackPayments.and.returnValue(pending);
    const fixture = mount(); expect(pending.observed).toBeTrue();
    fixture.componentRef.setInput('billing', {...billing, subscriptionLinked: false}); fixture.detectChanges();
    expect(pending.observed).toBeFalse(); expect(api.algoBackPayments).toHaveBeenCalledTimes(1);
  });
  it('pagina y filtra mediante API sin cargar las 5000 filas en el navegador',()=>{
    api.algoBackPayments.and.returnValue(of({items:[],page:1,limit:25,total:5000,stale:false}));
    const f=mount();const page=f.componentInstance;
    page.changePage(2);expect(api.algoBackPayments.calls.mostRecent().args[0]?.page).toBe(2);
    page.filters.q='E5000';page.filters.status='completado';page.applyFilters();
    expect(api.algoBackPayments.calls.mostRecent().args[0]).toEqual(jasmine.objectContaining({page:1,q:'E5000',status:'completado'}));
    page.filters.desde='2026-12-31';page.filters.hasta='2026-01-01';const count=api.algoBackPayments.calls.count();page.applyFilters();
    expect(api.algoBackPayments.calls.count()).toBe(count);expect(page.filterError).not.toBe('');
  });
  it('no consulta en segundo plano al cambiar pestañas sin cambios de datos',()=>{
    const f=TestBed.createComponent(AlgoBackPaymentHistoryComponent);f.componentRef.setInput('billing',billing);f.componentRef.setInput('active',false);f.detectChanges();
    expect(api.algoBackPayments).not.toHaveBeenCalled();f.componentRef.setInput('active',true);f.detectChanges();
    expect(api.algoBackPayments).toHaveBeenCalledTimes(1);f.componentRef.setInput('active',false);f.detectChanges();f.componentRef.setInput('active',true);f.detectChanges();
    expect(api.algoBackPayments).toHaveBeenCalledTimes(1);
  });

});
