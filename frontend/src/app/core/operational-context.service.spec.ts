import { HttpClient } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { of, throwError } from 'rxjs';
import { OperationalContextService, localCalendarDate } from './operational-context.service';

describe('OperationalContextService', () => {
  /*
   * La fecha operativa es la del servidor. Mientras no llega, la fecha civil
   * local: nunca el día UTC, que a las 8 de la noche en Santo Domingo ya es
   * mañana y adelantaba un día la vigencia de una función operativa.
   */
  it('usa la fecha operativa del servidor y, sin ella, la fecha civil local', () => {
    const http = jasmine.createSpyObj<HttpClient>('HttpClient', ['get']);
    http.get.and.returnValue(of({
      operationalDate: '2026-09-22', functionCode: 'CASHIER', cashierCode: 'CJ-000027',
      branch: null, primaryBranch: null, viewingAllBranches: false, register: null, session: null
    }));
    TestBed.configureTestingModule({ providers: [{ provide: HttpClient, useValue: http }] });
    const service = TestBed.inject(OperationalContextService);

    expect(service.operationalDate()).toBe(localCalendarDate());
    service.load();
    expect(service.operationalDate()).toBe('2026-09-22');
    expect(service.functionLabel()).toBe('Cajero');
    service.clear();
    expect(service.functionCode()).toBe('GENERAL');
  });

  it('sin respuesta del servidor la función es General y la fecha la local', () => {
    const http = jasmine.createSpyObj<HttpClient>('HttpClient', ['get']);
    http.get.and.returnValue(throwError(() => new Error('down')));
    TestBed.configureTestingModule({ providers: [{ provide: HttpClient, useValue: http }] });
    const service = TestBed.inject(OperationalContextService);
    service.load();
    expect(service.functionCode()).toBe('GENERAL');
    expect(service.operationalDate()).toBe(localCalendarDate());
  });

  it('la fecha civil local no pasa por UTC', () => {
    // 23:30 del 21 de septiembre hora local: en UTC-4 ya es 22 en UTC.
    const night = new Date(2026, 8, 21, 23, 30);
    expect(localCalendarDate(night)).toBe('2026-09-21');
    expect(localCalendarDate(new Date(2026, 0, 5, 0, 10))).toBe('2026-01-05');
  });
});
