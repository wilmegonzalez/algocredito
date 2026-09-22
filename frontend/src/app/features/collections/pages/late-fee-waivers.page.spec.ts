import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { of, throwError } from 'rxjs';
import { LateFeeWaiversPage } from './late-fee-waivers.page';
import { CollectionsApiService } from '../data-access/collections-api.service';
import { SessionService } from '../../../core/session.service';
import { ConfirmationService } from '../../../core/confirmation.service';
import { ToastService } from '../../../core/toast.service';
import {
  WAIVER_TAB_STORAGE_KEY,
  WAIVER_VIEW_STORAGE_KEY
} from '../domain/late-fee-waivers.logic';
import type { LateFeeWaiver, LateFeeWorkbench } from '../models/collections.models';

/*
 * La pantalla de condonación tiene que explicar que la mora sigue corriendo.
 *
 * El caso que lo motivó: se condonó toda la mora de un día y al siguiente
 * había más. La cuenta era correcta —la cuota seguía vencida— pero la
 * pantalla no lo decía en ninguna parte, así que parecía un fallo.
 */

const CUOTA = {
  id: 'cuota-1',
  installmentNumber: 1,
  dueDate: '2026-08-31',
  outstandingAmount: 1_531.32,
  lateFeeOutstanding: 1.51,
  daysOverdue: 4,
  lateFeeDaily: 1.51
};

const BANCO: LateFeeWorkbench = {
  operationalDate: '2026-09-04',
  totalLateFee: 1.51,
  totalDailyAccrual: 1.51,
  items: [{
    loanId: 'prestamo-1',
    loanNumber: 'PRE-2026-3192A29608',
    currency: 'DOP',
    clientId: 'cliente-1',
    clientName: 'Cliente Moroso a6d460',
    clientDocument: null,
    lateFeeTotal: 1.51,
    lateFeeDailyTotal: 1.51,
    installments: [CUOTA]
  }]
};

const CONDONACIONES: LateFeeWaiver[] = [{
  id: 'waiver-1',
  loanId: 'prestamo-1',
  loanNumber: 'PRE-2026-3192A29608',
  clientName: 'Cliente Moroso a6d460',
  installmentNumber: 1,
  amount: 4.53,
  accruedAtWaiver: 4.53,
  reason: 'Cliente notificó retraso bancario comprobado',
  operationalDate: '2026-09-03',
  waivedBy: 'Usuario Demo',
  waivedAt: '2026-09-03T14:00:00Z'
} as LateFeeWaiver];

async function montar(
  banco: LateFeeWorkbench = BANCO
): Promise<ComponentFixture<LateFeeWaiversPage>> {
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    imports: [LateFeeWaiversPage],
    providers: [
      {
        provide: CollectionsApiService,
        useValue: {
          lateFeeWorkbench: () => of(banco),
          lateFeeWaivers: () => of({
            items: CONDONACIONES,
            pagination: { page: 1, limit: 20, total: 1, totalPages: 1 }
          }),
          waiveLateFee: () => of({ id: 'nuevo' })
        }
      },
      { provide: SessionService, useValue: { hasPermission: () => true } },
      { provide: ConfirmationService, useValue: { ask: async () => false } },
      { provide: ToastService, useValue: { success: () => {}, error: () => {} } }
    ]
  });
  const fixture = TestBed.createComponent(LateFeeWaiversPage);
  fixture.detectChanges();
  await fixture.whenStable();
  fixture.detectChanges();
  return fixture;
}

function texto(fixture: ComponentFixture<LateFeeWaiversPage>): string {
  return ((fixture.nativeElement as HTMLElement).textContent ?? '')
    .replace(/\s+/g, ' ');
}

/** Cambia de sección pulsando su pestaña, como haría quien usa la pantalla. */
function abrirSeccion(
  fixture: ComponentFixture<LateFeeWaiversPage>, nombre: string
): void {
  const pestanas = (fixture.nativeElement as HTMLElement)
    .querySelectorAll<HTMLButtonElement>('.waiver-tabs button');
  const pestana = [...pestanas].find((item) => item.textContent?.includes(nombre));
  if (!pestana) throw new Error(`No existe la sección ${nombre}`);
  pestana.click();
  fixture.detectChanges();
}

describe('condonación de mora', () => {
  beforeEach(() => {
    localStorage.removeItem(WAIVER_TAB_STORAGE_KEY);
    localStorage.removeItem(WAIVER_VIEW_STORAGE_KEY);
  });
  afterAll(() => {
    localStorage.removeItem(WAIVER_TAB_STORAGE_KEY);
    localStorage.removeItem(WAIVER_VIEW_STORAGE_KEY);
  });

  it('dice cuánto crece la mora cada día', async () => {
    const fixture = await montar();
    expect(texto(fixture)).toContain('mañana sumará RD$ 1.51');
    // Y por cuota, que es donde se decide condonar.
    expect((fixture.nativeElement as HTMLElement)
      .querySelector('.daily-accrual')?.textContent?.trim())
      .toContain('1.51');
  });

  /*
   * Sin este aviso, quien condona el total espera una cuota limpia. La mora
   * del día siguiente es correcta, pero llega sin avisar.
   */
  it('avisa en el formulario de que condonar no detiene el reloj', async () => {
    const fixture = await montar();
    const boton = (fixture.nativeElement as HTMLElement)
      .querySelector<HTMLButtonElement>('.row-action button');
    boton?.click();
    fixture.detectChanges();
    const dialogo = (fixture.nativeElement as HTMLElement)
      .querySelector('.waiver-warning.accrual')?.textContent ?? '';
    expect(dialogo.replace(/\s+/g, ' '))
      .toContain('seguirá sumando RD$ 1.51 cada día');
  });

  /*
   * «Total» a secas, junto a una mora viva en la misma pantalla, se lee como
   * una contradicción. Lo que fue total es la mora de aquel día.
   */
  it('la condonación total del historial se fecha', async () => {
    const fixture = await montar();
    abrirSeccion(fixture, 'Condonaciones concedidas');
    const etiqueta = (fixture.nativeElement as HTMLElement)
      .querySelector('.waiver-tag');
    expect(etiqueta?.textContent?.trim()).toBe('Total de ese día');
    expect(etiqueta?.getAttribute('title')).toContain('siguió devengando');
  });

  it('una penalidad que no crece no anuncia crecimiento diario', async () => {
    // Modo FLAT: se cobra una vez, así que no hay nada que anunciar.
    const fixture = await montar({
      ...BANCO,
      totalDailyAccrual: 0,
      items: [{
        ...BANCO.items[0]!,
        lateFeeDailyTotal: 0,
        installments: [{ ...CUOTA, lateFeeDaily: 0 }]
      }]
    });
    expect(texto(fixture)).not.toContain('mañana sumará');
    expect((fixture.nativeElement as HTMLElement)
      .querySelector('.daily-accrual')?.textContent?.trim()).toBe('—');
  });

  /*
   * Lo que se puede perdonar y lo que ya se perdonó son decisiones distintas.
   * Juntas en un solo desplazamiento, el historial quedaba enterrado al final.
   */
  it('separa la mora pendiente de las condonaciones concedidas', async () => {
    const fixture = await montar();
    const element = fixture.nativeElement as HTMLElement;

    // Abre en lo pendiente, que es donde se decide.
    expect(element.querySelector('.waiver-loan')).not.toBeNull();
    expect(element.querySelector('.waiver-history')).toBeNull();

    abrirSeccion(fixture, 'Condonaciones concedidas');
    expect(element.querySelector('.waiver-history')).not.toBeNull();
    expect(element.querySelector('.waiver-loan')).toBeNull();

    // Y la sección elegida se recuerda para la próxima visita.
    expect(localStorage.getItem(WAIVER_TAB_STORAGE_KEY)).toBe('GRANTED');
    const segunda = await montar();
    expect(segunda.componentInstance.tab).toBe('GRANTED');
  });

  it('busca por cliente sin salir de la mora pendiente', async () => {
    const fixture = await montar();
    const campo = (fixture.nativeElement as HTMLElement)
      .querySelector<HTMLInputElement>('.waiver-search input')!;
    campo.value = 'no existe este cliente';
    campo.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    expect(texto(fixture)).toContain('No hay préstamos con esta búsqueda');
    // El total de la cabecera sigue siendo el de la cartera, no cero.
    expect(texto(fixture)).toContain('de mora pendiente');
  });

  it('enseña todas las cuotas juntas cuando se pide esa vista', async () => {
    const fixture = await montar();
    const element = fixture.nativeElement as HTMLElement;
    const vistas = [...element.querySelectorAll('.view-switch button')]
      .map((boton) => boton.textContent?.trim());
    expect(vistas).toEqual(['Por préstamo', 'Todas las cuotas']);

    [...element.querySelectorAll<HTMLButtonElement>('.view-switch button')]
      .find((boton) => boton.textContent?.includes('Todas las cuotas'))!.click();
    fixture.detectChanges();
    expect(element.querySelector('.waiver-table')).not.toBeNull();
    expect(element.querySelector('.waiver-loan')).toBeNull();
  });

  /*
   * El historial se pagina en el servidor. Sin barra, con más de veinte
   * condonaciones el resto no existía para quien mirara esta pantalla.
   */
  it('el historial se puede recorrer entero', async () => {
    TestBed.resetTestingModule();
    const pedidas: number[] = [];
    TestBed.configureTestingModule({
      imports: [LateFeeWaiversPage],
      providers: [
        {
          provide: CollectionsApiService,
          useValue: {
            lateFeeWorkbench: () => of(BANCO),
            lateFeeWaivers: (page: number) => {
              pedidas.push(page);
              return of({
                items: CONDONACIONES,
                pagination: { page, limit: 20, total: 64, totalPages: 4 }
              });
            },
            waiveLateFee: () => of({ id: 'nuevo' })
          }
        },
        { provide: SessionService, useValue: { hasPermission: () => true } },
        { provide: ConfirmationService, useValue: { ask: async () => false } },
        { provide: ToastService, useValue: { success: () => {}, error: () => {} } }
      ]
    });
    const fixture = TestBed.createComponent(LateFeeWaiversPage);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    abrirSeccion(fixture, 'Condonaciones concedidas');

    expect(texto(fixture)).toContain('1–20 de 64 condonaciones');
    (fixture.nativeElement as HTMLElement)
      .querySelector<HTMLButtonElement>('[aria-label="Ir a la página 3"]')!.click();
    fixture.detectChanges();
    expect(pedidas).toEqual([1, 3]);
  });

  /*
   * La clave de idempotencia es del intento, no del clic: si la respuesta se
   * pierde y se vuelve a confirmar, viaja la misma clave y el servidor no
   * condona dos veces. Al confirmar de verdad, la siguiente es otra.
   */
  it('reutiliza la clave de idempotencia al reintentar y la renueva tras confirmar', async () => {
    const claves: string[] = [];
    let fallar = true;
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      imports: [LateFeeWaiversPage],
      providers: [
        {
          provide: CollectionsApiService,
          useValue: {
            lateFeeWorkbench: () => of(BANCO),
            lateFeeWaivers: () => of({ items: CONDONACIONES, pagination: { page: 1, limit: 20, total: 1, totalPages: 1 } }),
            waiveLateFee: (_loanId: string, body: { idempotencyKey: string }) => {
              claves.push(body.idempotencyKey);
              return fallar ? throwError(() => ({ status: 0, error: {} })) : of({ id: 'nuevo' });
            }
          }
        },
        { provide: SessionService, useValue: { hasPermission: () => true } },
        { provide: ConfirmationService, useValue: { ask: async () => true } },
        { provide: ToastService, useValue: { success: () => {}, error: () => {} } }
      ]
    });
    const fixture = TestBed.createComponent(LateFeeWaiversPage);
    fixture.detectChanges();
    await fixture.whenStable();
    const page = fixture.componentInstance;
    const loan = BANCO.items[0]!;
    page.abrir(loan, loan.installments[0]!);
    page.motivo = 'Cliente notificó retraso bancario comprobado';

    await page.confirmar();
    await page.confirmar();
    expect(claves.length).toBe(2);
    expect(claves[0]).toBe(claves[1]);

    fallar = false;
    page.abrir(loan, loan.installments[0]!);
    page.motivo = 'Cliente notificó retraso bancario comprobado';
    await page.confirmar();
    expect(claves[2]).toBe(claves[0]);

    page.abrir(loan, loan.installments[0]!);
    page.motivo = 'Segunda condonación, otra intención';
    await page.confirmar();
    expect(claves.length).toBe(4);
    expect(claves[3]).not.toBe(claves[0]);
  });
});
