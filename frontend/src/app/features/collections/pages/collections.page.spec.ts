import { TestBed, fakeAsync, tick, type ComponentFixture } from '@angular/core/testing';
import type { NgForm } from '@angular/forms';
import { ActivatedRoute, convertToParamMap } from '@angular/router';
import { of, throwError } from 'rxjs';
import { CollectionsPage } from './collections.page';
import { CollectionsApiService } from '../data-access/collections-api.service';
import { SessionService } from '../../../core/session.service';
import { ToastService } from '../../../core/toast.service';
import { BrandService } from '../../../core/brand.service';
import {
  COLLECTION_LIST_VIEW_STORAGE_KEY,
  COLLECTION_PAGE_SIZE_STORAGE_KEY
} from '../domain/collections-page.logic';
import type { DelinquencyItem } from '../models/collections.models';

/*
 * La pantalla de mora y cobranza, con la misma mecánica que Préstamos, Roles
 * y Usuarios: buscar, filtrar y tres vistas. Lo propio de aquí es que la lista
 * se pagina en el servidor, así que la búsqueda y el tamaño de página tienen
 * que viajar en la petición, no filtrar lo que ya se bajó.
 */

function moroso(patch: Partial<DelinquencyItem> = {}): DelinquencyItem {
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
    principalOverdue: 1000,
    interestOverdue: 50,
    contractualChargesOverdue: 10,
    overdueAmount: 1060,
    upcomingAmount: 0,
    lateFeeAmount: 3,
    fixedPenaltyAmount: 0,
    lateCharges: 3,
    riskLevel: 'LOW',
    ...patch
  };
}

const CARTERA: DelinquencyItem[] = [
  moroso(),
  moroso({
    id: 'prestamo-2', loanNumber: 'PRE-2026-0002', clientName: 'Luis Gómez',
    daysOverdue: 0, principalOverdue: 0, interestOverdue: 0,
    contractualChargesOverdue: 0, lateCharges: 0, overdueAmount: 0,
    nextDueDate: '2026-10-03', riskLevel: 'CURRENT'
  })
];

/** Lo que pidió la pantalla en cada llamada al servidor. */
let llamadas: { status: string; page: number; limit: number; search: string }[] = [];
let gestionesGuardadas: { loanId: string; body: Record<string, unknown> }[] = [];

async function montar(
  respuesta: { items: DelinquencyItem[]; total: number; totalPages: number }
  = { items: CARTERA, total: 2, totalPages: 1 },
  hasPermission: (permission: string) => boolean = () => true
): Promise<ComponentFixture<CollectionsPage>> {
  llamadas = [];
  gestionesGuardadas = [];
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    imports: [CollectionsPage],
    providers: [
      {
        provide: CollectionsApiService,
        useValue: {
          delinquencyPortfolio: (
            status: string, page: number, limit: number, search: string
          ) => {
            llamadas.push({ status, page, limit, search });
            return of({
              items: respuesta.items,
              pagination: {
                page, limit,
                total: respuesta.total,
                totalPages: respuesta.totalPages
              }
            });
          },
          dailySummary: () => of({operationalDate:'2026-09-05',dueToday:3,clientsInArrears:2,promises:1,collected:0,pending:2,amounts:[]}),
          loanCollectionHistory: () => of({actions:[],promises:[],agreements:[]}),
          createCollectionAction: (loanId: string, body: Record<string, unknown>) => {
            gestionesGuardadas.push({ loanId, body });
            return of({});
          }
        }
      },
      {
        provide: ActivatedRoute,
        useValue: { snapshot: { queryParamMap: convertToParamMap({}) } }
      },
      { provide: SessionService, useValue: { hasPermission } },
      { provide: ToastService, useValue: { success: () => {}, error: () => {} } },
      { provide: BrandService, useValue: { fileSlug: () => 'algocredito' } }
    ]
  });
  const fixture = TestBed.createComponent(CollectionsPage);
  fixture.detectChanges();
  await fixture.whenStable();
  fixture.detectChanges();
  return fixture;
}

function texto(fixture: ComponentFixture<CollectionsPage>): string {
  return ((fixture.nativeElement as HTMLElement).textContent ?? '')
    .replace(/\s+/g, ' ');
}

function pulsar(
  fixture: ComponentFixture<CollectionsPage>, selector: string, contiene: string
): void {
  const botones = (fixture.nativeElement as HTMLElement)
    .querySelectorAll<HTMLButtonElement>(selector);
  const boton = [...botones].find((item) => item.textContent?.trim() === contiene)
    ?? [...botones].find((item) => item.textContent?.includes(contiene));
  if (!boton) throw new Error(`No existe el botón ${contiene}`);
  boton.click();
  fixture.detectChanges();
}

describe('mora y cobranza', () => {
  beforeEach(() => {
    localStorage.removeItem(COLLECTION_LIST_VIEW_STORAGE_KEY);
    localStorage.removeItem(COLLECTION_PAGE_SIZE_STORAGE_KEY);
  });
  afterAll(() => {
    localStorage.removeItem(COLLECTION_LIST_VIEW_STORAGE_KEY);
    localStorage.removeItem(COLLECTION_PAGE_SIZE_STORAGE_KEY);
  });

  it('abre en la tabla y ofrece las mismas tres vistas', async () => {
    const fixture = await montar();
    const element = fixture.nativeElement as HTMLElement;
    const vistas = [...element.querySelectorAll('.view-switch button')]
      .map((boton) => boton.textContent?.trim());
    expect(vistas).toEqual(['Fichas', 'Tabla', 'Lista']);
    expect(element.querySelectorAll('.collections-table tbody tr').length).toBe(2);
  });

  it('las fichas y la lista enseñan los mismos préstamos', async () => {
    const fixture = await montar();
    const element = fixture.nativeElement as HTMLElement;

    pulsar(fixture, '.view-switch button', 'Fichas');
    expect(element.querySelectorAll('.collection-card').length).toBe(2);
    expect(element.querySelectorAll('.collections-table tbody tr').length).toBe(0);

    pulsar(fixture, '.view-switch button', 'Lista');
    expect(element.querySelectorAll('.collection-row').length).toBe(2);
  });

  it('la vista elegida se recuerda para la próxima visita', async () => {
    const primera = await montar();
    pulsar(primera, '.view-switch button', 'Fichas');
    expect(localStorage.getItem(COLLECTION_LIST_VIEW_STORAGE_KEY)).toBe('CARDS');
    const segunda = await montar();
    expect(segunda.componentInstance.listView).toBe('CARDS');
  });

  /*
   * La cartera se pagina: buscar sobre lo ya descargado escondería al moroso
   * que cayó en la página dos, que es justo a quien se busca.
   */
  it('manda la búsqueda al servidor y vuelve a la primera página', fakeAsync(() => {
    let fixture!: ComponentFixture<CollectionsPage>;
    void montar().then((creada) => fixture = creada);
    tick();

    fixture.componentInstance.go(1);
    llamadas = [];
    const campo = (fixture.nativeElement as HTMLElement)
      .querySelector<HTMLInputElement>('.collections-search input')!;
    campo.value = 'altagracia';
    campo.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    // Antes del reposo no se ha consultado nada: una consulta por tecla son
    // diez viajes para una palabra.
    expect(llamadas.length).toBe(0);
    tick(300);
    fixture.detectChanges();
    expect(llamadas.length).toBe(1);
    expect(llamadas[0]!.search).toBe('altagracia');
    expect(llamadas[0]!.page).toBe(1);
  }));

  it('el tamaño de página viaja al servidor y se recuerda', async () => {
    const fixture = await montar({ items: CARTERA, total: 120, totalPages: 5 });
    llamadas = [];
    pulsar(fixture, '.page-size button', '50');

    expect(llamadas[0]!.limit).toBe(50);
    // Se vuelve a la primera: la página tres de 25 en 25 no es la de 50 en 50.
    expect(llamadas[0]!.page).toBe(1);
    expect(localStorage.getItem(COLLECTION_PAGE_SIZE_STORAGE_KEY)).toBe('50');
  });

  it('limpiar filtros descarta la búsqueda pendiente y permite repetir el último término', fakeAsync(() => {
    let fixture!: ComponentFixture<CollectionsPage>;
    void montar().then((creada) => fixture = creada);
    tick();
    const page = fixture.componentInstance;

    page.onSearch('Ana');
    tick(300);
    page.resetFilters();
    page.onSearch('Ana');
    tick(300);
    expect(llamadas.at(-1)?.search).toBe('Ana');

    page.onSearch('Luis');
    page.resetFilters();
    const antes = llamadas.length;
    tick(300);
    expect(llamadas.length).toBe(antes);
    expect(llamadas.at(-1)?.search).toBe('');
  }));

  it('la barra de páginas dice qué tramo se está viendo', async () => {
    const fixture = await montar({ items: CARTERA, total: 120, totalPages: 5 });
    expect(texto(fixture)).toContain('1–25 de 120 préstamos');

    // Y salta a una página concreta sin pasar por las intermedias.
    llamadas = [];
    (fixture.nativeElement as HTMLElement)
      .querySelector<HTMLButtonElement>('[aria-label="Ir a la página 4"]')!.click();
    fixture.detectChanges();
    expect(llamadas[0]!.page).toBe(4);
  });

  it('suma en una sola cifra lo que hay que cobrar hoy', async () => {
    const fixture = await montar();
    // 1000 capital + 50 interés + 10 cargos + 3 de mora.
    expect(texto(fixture)).toContain('1,063.00');
    // Y no obliga a leer un cero para saber que alguien está al día.
    expect(texto(fixture)).toContain('Sin atraso');
  });

  it('oculta el identificador técnico y conserva el envío para evitar duplicados', async () => {
    const fixture = await montar();
    const component = fixture.componentInstance;
    component.openAction(CARTERA[0]!);
    fixture.detectChanges();

    const contenido = texto(fixture);
    expect(contenido).not.toContain('Identificador offline');
    expect(contenido).not.toContain('Evita duplicados al reintentar o sincronizar');
    expect((fixture.nativeElement as HTMLElement).querySelector('[name="offlineId"]'))
      .toBeNull();

    const offlineId = component.model.offlineId;
    component.model.outcome = 'Cliente contactado';
    component.saveAction({
      invalid: false,
      control: { markAllAsTouched: () => {} }
    } as unknown as NgForm);

    expect(gestionesGuardadas).toHaveSize(1);
    expect(gestionesGuardadas[0]!.body['offlineId']).toBe(offlineId);
  });

  it('con la carga fallida enseña el fallo, no «no hay morosos»', async () => {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      imports: [CollectionsPage],
      providers: [
        {
          provide: CollectionsApiService,
          useValue: {
            // Un error de verdad, para que `finalize` corra y la pantalla
            // salga del esqueleto igual que en producción.
            delinquencyPortfolio: () => throwError(() => ({ status: 500 })),
            dailySummary: () => throwError(() => ({status:500}))
          }
        },
        {
          provide: ActivatedRoute,
          useValue: { snapshot: { queryParamMap: convertToParamMap({}) } }
        },
        { provide: SessionService, useValue: { hasPermission: () => true } },
        { provide: ToastService, useValue: { success: () => {}, error: () => {} } },
        { provide: BrandService, useValue: { fileSlug: () => 'algocredito' } }
      ]
    });
    const fixture = TestBed.createComponent(CollectionsPage);
    fixture.detectChanges();
    const contenido = ((fixture.nativeElement as HTMLElement).textContent ?? '')
      .replace(/\s+/g, ' ');
    expect(contenido).toContain('No pudimos cargar la cartera');
    expect(contenido).not.toContain('No hay préstamos en seguimiento');
  });
  it('muestra indicadores del backend sin calcularlos desde la página de cartera', async () => {
    const fixture = await montar();
    expect(texto(fixture)).toContain('Cuotas que vencen hoy');
    expect(texto(fixture)).toContain('Clientes con atraso');
    expect(texto(fixture)).toContain('Promesas por revisar');
    expect(fixture.componentInstance.daily?.dueToday).toBe(3);
    expect(fixture.componentInstance.items.length).toBe(2);
    fixture.componentInstance.setStatus('TODAY'); fixture.detectChanges();
    expect(llamadas.at(-1)?.status).toBe('TODAY');
    expect(llamadas.at(-1)?.page).toBe(1);
  });
  it('retira las filas anteriores si falla la consulta del nuevo filtro', async () => {
    const fixture = await montar();
    const api = TestBed.inject(CollectionsApiService);
    const request = spyOn(api, 'delinquencyPortfolio').and.returnValue(
      throwError(() => ({ status: 500 }))
    );
    fixture.componentInstance.setStatus('TODAY');
    fixture.detectChanges();
    expect(texto(fixture)).toContain('No pudimos cargar la cartera');
    expect(texto(fixture)).not.toContain('Ana Pérez');
    expect(texto(fixture)).not.toContain('Gestionar');

    request.and.returnValue(of({
      items: [CARTERA[1]],
      pagination: { page: 1, limit: 25, total: 1, totalPages: 1 }
    }));
    pulsar(fixture, '.load-failed button', 'Reintentar');
    expect(request.calls.mostRecent().args).toEqual(['TODAY', 1, 25, '']);
    expect(texto(fixture)).toContain('Luis Gómez');
  });
  it('el historial se consulta al abrirlo y puede verse sin registrar una gestión', async () => {
    const fixture = await montar();
    fixture.componentInstance.openHistory(CARTERA[0]); fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[role=dialog]').textContent).toContain('Historial y compromisos');
    expect(texto(fixture)).toContain('Sin gestiones, promesas ni acuerdos registrados');
    fixture.componentInstance.closeHistory(); fixture.detectChanges();
    expect(fixture.componentInstance.historyItem).toBeNull();
    expect(gestionesGuardadas.length).toBe(0);
  });
  it('ofrece un único acceso al historial por préstamo en cada vista', async () => {
    const fixture = await montar();
    for (const view of ['CARDS','TABLE','COMPACT'] as const) {
      fixture.componentInstance.setListView(view); fixture.detectChanges();
      const historyButtons = [...fixture.nativeElement.querySelectorAll('button')] as HTMLButtonElement[];
      expect(historyButtons.filter(button => button.textContent?.trim() === 'Historial y compromisos').length).toBe(CARTERA.length);
    }
  });
  it('un usuario de consulta ve el historial pero no puede abrir el registro de gestión', async () => {
    const fixture = await montar(undefined, permission => permission === 'collections.view');
    expect(texto(fixture)).not.toContain('Gestionar');
    fixture.componentInstance.openAction(CARTERA[0]);
    expect(fixture.componentInstance.selected).toBeNull();
    fixture.componentInstance.openHistory(CARTERA[0]); fixture.detectChanges();
    const dialog = fixture.nativeElement.querySelector('[role=dialog]');
    expect(dialog.textContent).not.toContain('Registrar gestión');
    expect(dialog.textContent).not.toContain('Promesas y acuerdos');
    expect(gestionesGuardadas.length).toBe(0);
  });

});
