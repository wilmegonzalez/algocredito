import { TestBed, fakeAsync, tick, type ComponentFixture } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { of, Subject, throwError, type Observable } from 'rxjs';
import { LoansPage } from './loans.page';
import { LoansApiService } from '../data-access/loans-api.service';
import { SessionService } from '../../../core/session.service';
import { LOAN_LIST_VIEW_STORAGE_KEY } from '../domain/loans-page.logic';
import type { Loan, LoanProduct, LoanSimulation, LoanSimulationRequest } from '../models/loans.models';

/*
 * Las tres formas de ver la cartera.
 *
 * Lo que se comprueba aquí es que las tres dibujen los mismos préstamos y que
 * en las tres se pueda entrar al crédito: una vista que se ve pero no lleva a
 * ninguna parte es peor que no tenerla.
 */

const PRESTAMOS: Loan[] = [
  {
    id: '11111111-1111-4111-8111-111111111111',
    loanNumber: 'PRE-2026-0001',
    clientId: 'c1', clientName: 'Ana Pérez', currency: 'DOP',
    principal: 50_000, annualInterestRate: 24, installmentCount: 12,
    frequency: 'MONTHLY', totalPayable: 60_000, totalInterest: 10_000,
    amountPaid: 15_000, balance: 45_000, status: 'ACTIVE'
  },
  {
    id: '22222222-2222-4222-8222-222222222222',
    loanNumber: 'PRE-2026-0002',
    clientId: 'c2', clientName: 'Luis Gómez', currency: 'DOP',
    principal: 20_000, annualInterestRate: 18, installmentCount: 8,
    frequency: 'WEEKLY', totalPayable: 22_000, totalInterest: 2_000,
    amountPaid: 0, balance: 0, status: 'PENDING_APPROVAL'
  }
];

/** Cuántas veces se ha pedido la cartera al servidor. */
let peticiones = 0;
/** Se lee en cada petición: así una recarga puede fallar y otra no. */
let fallaLaCarga = false;

async function montar(
  fallar = false,
  simulateLoan: (request: LoanSimulationRequest) => Observable<LoanSimulation | null> = () => of(null)
): Promise<ComponentFixture<LoansPage>> {
  peticiones = 0;
  fallaLaCarga = fallar;
  TestBed.configureTestingModule({
    imports: [LoansPage],
    providers: [
      provideRouter([]),
      {
        provide: LoansApiService,
        useValue: {
          loans: () => {
            peticiones += 1;
            return fallaLaCarga
              ? throwError(() => ({
                  error: { message: 'No pudimos cargar los préstamos.' }
                }))
              : of({
                  items: PRESTAMOS,
                  pagination: { page: 1, limit: 25, total: 2, totalPages: 1 }
                });
          },
          loanProducts: () => of([]),
          simulateLoan,
          loanClientOptions: () => of({
            items: [], page: 1, pageSize: 15, hasMore: false
          })
        }
      },
      {
        provide: SessionService,
        useValue: {
          session: () => ({ permissions: ['*'], organization: { currency: 'DOP', policies: {} } }),
          hasPermission: () => true
        }
      }
    ]
  });
  const fixture = TestBed.createComponent(LoansPage);
  fixture.detectChanges();
  await fixture.whenStable();
  fixture.detectChanges();
  return fixture;
}

/** Pulsa el botón de una vista, como haría quien usa la pantalla. */
function elegirVista(
  fixture: ComponentFixture<LoansPage>, etiqueta: string
): void {
  const botones = (fixture.nativeElement as HTMLElement)
    .querySelectorAll<HTMLButtonElement>('.view-switch button');
  const boton = [...botones]
    .find((candidato) => candidato.textContent?.includes(etiqueta));
  if (!boton) throw new Error(`No existe la vista ${etiqueta}.`);
  boton.click();
  fixture.detectChanges();
}

function texto(fixture: ComponentFixture<LoansPage>): string {
  return (fixture.nativeElement as HTMLElement).textContent ?? '';
}

describe('pantalla de préstamos', () => {
  beforeEach(() => {
    localStorage.removeItem(LOAN_LIST_VIEW_STORAGE_KEY);
    TestBed.resetTestingModule();
  });

  afterAll(() => localStorage.removeItem(LOAN_LIST_VIEW_STORAGE_KEY));

  it('invalida enseguida la estimación y cancela la anterior si cambia el importe', async () => {
    const requests: Array<{ params: LoanSimulationRequest; response: Subject<LoanSimulation> }> = [];
    const fixture = await montar(false, params => {
      const response = new Subject<LoanSimulation>();
      requests.push({ params, response });
      return response;
    });
    const page = fixture.componentInstance;
    fakeAsync(() => {
      page.openForm();
      page.selectedProduct = { id: 'product', minimumInterestRate: null, maximumInterestRate: null } as LoanProduct;
      Object.assign(page.model, { productId: 'product', principal: 12000, annualInterestRate: 24, installmentCount: 6 });
      page.saveDraft();
      tick(350);
      expect(requests[0].params.principal).toBe(12000);
      const first = { principal: 12000 } as LoanSimulation;
      requests[0].response.next(first);
      expect(page.simulation).toBe(first);

      page.model.purpose = 'Propósito sin efecto en la simulación';
      page.saveDraft();
      tick(350);
      expect(requests.length).toBe(1);
      expect(page.simulation).toBe(first);

      page.model.principal = 15000;
      page.saveDraft();
      expect(page.simulation).toBeNull();
      expect(page.simulationLoading).toBeTrue();
      requests[0].response.next(first);
      expect(page.simulation).toBeNull();
      tick(350);
      expect(requests[1].params.principal).toBe(15000);
      const last = { principal: 15000 } as LoanSimulation;
      requests[1].response.next(last);
      expect(page.simulation).toBe(last);
      page.discardDraft();
      expect(page.simulation).toBeNull();
    })();
  });

  it('empieza en fichas y la ficha entera abre el préstamo', async () => {
    const fixture = await montar();
    const element = fixture.nativeElement as HTMLElement;
    const fichas = element.querySelectorAll<HTMLAnchorElement>(
      'a.loan-card:not(.skeleton)'
    );
    expect(fichas.length).toBe(2);
    /*
     * Antes solo se podía entrar por una línea al pie de la ficha. El objetivo
     * real es la ficha: si deja de ser el enlace, esto falla.
     */
    expect(fichas[0].getAttribute('href'))
      .toBe(`/prestamos/${PRESTAMOS[0].id}`);
    expect(fichas[0].getAttribute('aria-label')).toContain('PRE-2026-0001');
  });

  it('la tabla enseña los mismos préstamos y lleva a cada uno', async () => {
    const fixture = await montar();
    elegirVista(fixture, 'Tabla');
    const element = fixture.nativeElement as HTMLElement;
    const filas = element.querySelectorAll('.loan-table tbody tr');
    expect(filas.length).toBe(2);
    const enlaces = element.querySelectorAll<HTMLAnchorElement>(
      '.loan-table .row-link'
    );
    expect([...enlaces].map((enlace) => enlace.getAttribute('href'))).toEqual([
      `/prestamos/${PRESTAMOS[0].id}`,
      `/prestamos/${PRESTAMOS[1].id}`
    ]);
    expect(element.querySelectorAll('a.loan-card').length)
      .toBe(0, 'La tabla no puede quedar encima de las fichas.');
    // Y cada fila tiene su enlace visible para abrirla.
    expect(element.querySelectorAll('.loan-table .row-open').length).toBe(2);
  });

  /*
   * Ningún enlace de la tabla puede capturar clics fuera de su fila.
   *
   * Estirar una capa invisible sobre la fila hacía la fila entera pulsable,
   * pero depende de que `position: relative` en un `<tr>` cree bloque
   * contenedor. Cuando no lo crea, la capa se estira hasta el primer
   * antecesor posicionado y se come la pantalla: pulsar el buscador abría un
   * préstamo. Esto lo detecta midiendo, no leyendo el CSS.
   */
  it('ningún enlace de la tabla se sale de su fila', async () => {
    const fixture = await montar();
    elegirVista(fixture, 'Tabla');
    const element = fixture.nativeElement as HTMLElement;
    const filas = element.querySelectorAll('.loan-table tbody tr');
    expect(filas.length).toBe(2);
    for (const fila of Array.from(filas)) {
      const limite = fila.getBoundingClientRect();
      for (const enlace of Array.from(fila.querySelectorAll('a'))) {
        const caja = enlace.getBoundingClientRect();
        expect(caja.width).toBeLessThanOrEqual(limite.width + 1);
        expect(caja.height).toBeLessThanOrEqual(limite.height + 1);
      }
    }

    // Y el encabezado de la pantalla sigue siendo pulsable: nada lo tapa.
    const titulo = element.querySelector('h1')!.getBoundingClientRect();
    const encima = document.elementFromPoint(
      titulo.left + titulo.width / 2, titulo.top + titulo.height / 2
    );
    expect(encima?.closest('a[href^="/prestamos/"]'))
      .toBeNull('algo del listado está tapando el título de la pantalla');
  });

  it('la lista compacta pone un préstamo por línea', async () => {
    const fixture = await montar();
    elegirVista(fixture, 'Lista');
    const filas = (fixture.nativeElement as HTMLElement)
      .querySelectorAll<HTMLAnchorElement>('a.loan-row');
    expect(filas.length).toBe(2);
    expect(filas[1].getAttribute('href'))
      .toBe(`/prestamos/${PRESTAMOS[1].id}`);
  });

  /*
   * Un préstamo sin desembolsar no tiene saldo. Las tres vistas tienen que
   * decir «monto solicitado»: si una enseñara «saldo pendiente» del mismo
   * crédito, quien compare dos pantallas creería que el dinero ya salió.
   */
  it('sin desembolsar ninguna vista habla de saldo', async () => {
    const fixture = await montar();
    for (const vista of ['Fichas', 'Tabla', 'Lista']) {
      elegirVista(fixture, vista);
      expect(texto(fixture)).toContain('Monto solicitado');
      // Y el saldo del que sí desembolsó sigue estando: no es que la vista
      // haya dejado de enseñar importes.
      expect(texto(fixture)).toContain('Saldo pendiente');
    }
  });

  /*
   * Con la carga fallida, la pantalla decía dos cosas a la vez: el aviso de
   * error arriba y «Crea tu primer préstamo» debajo. Lo segundo es falso —la
   * empresa tiene cartera, no se pudo leer— y es lo que hacía parecer que el
   * módulo estaba roto de raíz.
   */
  it('un fallo de carga no se disfraza de cartera vacía', async () => {
    const fixture = await montar(true);
    const element = fixture.nativeElement as HTMLElement;
    expect(element.querySelector('.load-failed')).toBeTruthy();
    expect(texto(fixture)).toContain('No pudimos cargar la cartera');
    expect(texto(fixture)).not.toContain('Crea tu primer préstamo');
  });

  /*
   * Cambiar de vista con la carga fallida no redibuja nada: no hay datos. El
   * botón parecía muerto, así que reintenta, que es lo que se está pidiendo.
   */
  it('cambiar de vista tras un fallo reintenta la carga', async () => {
    const fixture = await montar(true);
    expect(peticiones).toBe(1);
    elegirVista(fixture, 'Tabla');
    expect(peticiones).toBe(2);
  });

  it('con datos en pantalla el fallo se avisa sin taparlos', async () => {
    const fixture = await montar();
    // La cartera ya está dibujada y ahora falla una recarga.
    fallaLaCarga = true;
    const filtro = (fixture.nativeElement as HTMLElement)
      .querySelectorAll<HTMLButtonElement>('.filter-tabs button')[1];
    filtro?.click();
    fixture.detectChanges();
    const element = fixture.nativeElement as HTMLElement;
    expect(element.querySelector('.load-error')).toBeTruthy();
    expect(element.querySelectorAll('a.loan-card').length)
      .toBe(2, 'los datos ya leídos siguen siendo buenos');
    // Y no se cuela el estado de fallo a pantalla completa: hay datos.
    expect(element.querySelector('.load-failed')).toBeNull();
  });

  it('la vista elegida se recuerda para la próxima visita', async () => {
    const primera = await montar();
    elegirVista(primera, 'Tabla');
    expect(localStorage.getItem(LOAN_LIST_VIEW_STORAGE_KEY)).toBe('TABLE');

    TestBed.resetTestingModule();
    const segunda = await montar();
    expect(segunda.componentInstance.listView).toBe('TABLE');
    expect((segunda.nativeElement as HTMLElement).querySelector('.loan-table'))
      .toBeTruthy();
  });

  it('una preferencia inventada vuelve a fichas', async () => {
    localStorage.setItem(LOAN_LIST_VIEW_STORAGE_KEY, 'TARJETAS');
    const fixture = await montar();
    expect(fixture.componentInstance.listView).toBe('CARDS');
    expect((fixture.nativeElement as HTMLElement).querySelector('a.loan-card'))
      .toBeTruthy();
  });
});
