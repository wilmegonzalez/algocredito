import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { Subject, of, throwError } from 'rxjs';
import { HttpErrorResponse } from '@angular/common/http';
import { SodSupervisionPage } from './sod-supervision.page';
import { AuditPage } from './audit.page';
import { SecurityApiService } from '../data-access/security-api.service';
import { SessionService } from '../../../core/session.service';
import { BranchSelectionService } from '../../../core/branch-selection.service';
import { BrowserFileService } from '../../../shared/services/browser-file.service';
import {
  defaultSodFilters, sodFilterError, sodNoteLabel, sodQueryParams, sodReferenceLabel, sodScopeAvailable,
  sodSummaryCards, type SodResponse, type SodRow
} from '../domain/sod-supervision.logic';

/*
 * La supervisión solo observa: la pantalla pone nombres a lo que el servidor ya decidió y no saca conclusiones de
 * fraude. Se comprueba que el texto lo diga, que los filtros viajen al servidor y que el detalle y la exportación
 * funcionen sin inventar datos.
 */

function fila(patch: Partial<SodRow> = {}): SodRow {
  return {
    control: 'C07E', operationId: '0b2f7a90-1111-4c1e-bf71-6cdc18d14253', reference: 'REC-2026-000014',
    branchId: 'sucursal-1', branchName: 'Sucursal principal', currency: 'DOP', amount: '1500.00',
    occurredAt: '2026-11-08T15:40:00.000Z', classification: 'SAME_PERSON', note: 'PAYMENT_VOIDED',
    steps: [
      { step: 'RECORDED', actorIds: ['u1'], at: '2026-11-08T14:00:00.000Z', actors: [{ id: 'u1', name: 'Ana Cajera', system: false }] },
      { step: 'VOIDED', actorIds: ['u1'], at: '2026-11-08T15:40:00.000Z', actors: [{ id: 'u1', name: 'Ana Cajera', system: false }] }
    ],
    ...patch
  };
}

function respuesta(rows: SodRow[], patch: Partial<SodResponse> = {}): SodResponse {
  return {
    controls: ['C07E', 'C07I'], omitted: [], total: rows.length,
    summary: [{ control: 'C07E', classification: 'SAME_PERSON', count: rows.length }],
    rows, page: 1, limit: 25, from: '2026-10-11', to: '2026-11-09',
    options: { actors: [{ id: 'u1', name: 'Ana Cajera' }], branches: [{ id: 'b1', name: 'Norte' }, { id: 'b2', name: 'Sur' }] },
    ...patch
  };
}

describe('supervisión de funciones: lógica', () => {
  it('propone los últimos treinta días y valida el período antes de preguntar', () => {
    const filtros = defaultSodFilters(new Date(2026, 10, 9));
    expect(filtros.from).toBe('2026-10-11');
    expect(filtros.to).toBe('2026-11-09');
    expect(sodFilterError(filtros)).toBeNull();
    expect(sodFilterError({ from: '2026-11-09', to: '2026-11-01' })).toContain('anterior');
    expect(sodFilterError({ from: '2025-01-01', to: '2026-11-09' })).toContain('un año');
    expect(sodFilterError({ from: '', to: '2026-11-09' })).toContain('período');
  });

  it('solo envía los filtros con valor y recorta la búsqueda', () => {
    const params = sodQueryParams({ ...defaultSodFilters(new Date(2026, 10, 9)), control: 'C07I', search: '  CJ-1 ' }, 2, 25);
    expect(params).toEqual({ from: '2026-10-11', to: '2026-11-09', controls: 'C07I', search: 'CJ-1', page: '2', limit: '25' });
  });

  it('lee referencias técnicas como fechas y explica las notas sin códigos', () => {
    expect(sodReferenceLabel({ reference: 'PERIOD 2026-10-01 2026-10-31' })).toBe('Período 01/10/2026 – 31/10/2026');
    expect(sodReferenceLabel({ reference: 'FISCAL_YEAR 2025' })).toBe('Ejercicio 2025');
    expect(sodReferenceLabel({ reference: null })).toBe('Sin referencia');
    expect(sodNoteLabel({ control: 'C07E', note: 'SYSTEM_RECORDED' })).toContain('proceso del sistema');
    expect(sodNoteLabel({ control: 'C07I', note: 'FORMAL_ADJUSTMENT' })).toBe('Movimiento de Caja: Ajuste formal.');
    expect(sodNoteLabel({ control: 'C07F', note: 'AUTOMATIC_APPROVAL' })).toContain('automáticamente');
  });

  it('resume cada control consultado, también los que no tienen operaciones', () => {
    const cards = sodSummaryCards({
      controls: ['C07E', 'C07I'],
      summary: [
        { control: 'C07E', classification: 'SAME_PERSON', count: 2 },
        { control: 'C07E', classification: 'SEPARATED', count: 3 },
        { control: 'C07E', classification: 'INSUFFICIENT', count: 1 }
      ]
    });
    expect(cards).toEqual([
      { control: 'C07E', samePerson: 2, separated: 3, insufficient: 1, total: 6 },
      { control: 'C07I', samePerson: 0, separated: 0, insufficient: 0, total: 0 }
    ]);
  });

  it('se ofrece solo con acceso a toda la empresa y sin límite de cartera, como en el servidor', () => {
    expect(sodScopeAvailable({ roleCode: 'OWNER', permissions: ['*'], canViewAll: true })).toBeTrue();
    expect(sodScopeAvailable({ roleCode: 'OWNER', permissions: ['*'], canViewAll: false })).toBeFalse();
    expect(sodScopeAvailable({ roleCode: 'COLLECTOR', permissions: ['audit.view', 'portfolio.assigned'], canViewAll: true })).toBeFalse();
    expect(sodScopeAvailable({ roleCode: 'CUSTOM', permissions: ['audit.view', 'portfolio.assigned'], canViewAll: true })).toBeFalse();
  });
});

describe('supervisión de funciones: pantalla', () => {
  let peticiones: Array<Record<string, string>>;
  let api: { sodOperations: jasmine.Spy; sodOperationsCsv: jasmine.Spy };
  let descargas: Array<{ name: string }>;

  async function montar(respond: (params: Record<string, string>) => unknown = () => of(respuesta([fila()]))) {
    peticiones = [];
    descargas = [];
    api = {
      sodOperations: jasmine.createSpy('sodOperations').and.callFake((params: Record<string, string>) => {
        peticiones.push(params);
        return respond(params);
      }),
      sodOperationsCsv: jasmine.createSpy('sodOperationsCsv').and.returnValue(of(new Blob(['a;b'], { type: 'text/csv' })))
    };
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      imports: [SodSupervisionPage],
      providers: [
        provideRouter([]),
        { provide: SecurityApiService, useValue: api },
        { provide: BrowserFileService, useValue: { download: (_blob: Blob, name: string) => descargas.push({ name }) } }
      ]
    });
    const fixture = TestBed.createComponent(SodSupervisionPage);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    return fixture;
  }

  const texto = (fixture: ComponentFixture<unknown>) =>
    ((fixture.nativeElement as HTMLElement).textContent ?? '').replace(/\s+/g, ' ');

  it('explica que «misma persona» no es una falta y muestra cada paso con su persona', async () => {
    const fixture = await montar();
    const contenido = texto(fixture);
    expect(contenido).toContain('no indica por sí solo una irregularidad');
    expect(contenido).toContain('Anulación de cobro');
    expect(contenido).toContain('Registró: Ana Cajera');
    expect(contenido).toContain('Anuló: Ana Cajera');
    expect(contenido).toContain('Misma persona');
    expect(contenido).not.toMatch(/fraude|C07E|PAYMENT_VOIDED|SAME_PERSON/);
    expect(peticiones[0]['from']).toBeTruthy();
    expect(peticiones[0]['page']).toBe('1');
  });

  it('los filtros viajan al servidor al aplicarlos, no al escribirlos, y vuelven a la primera página', async () => {
    const fixture = await montar();
    const page = fixture.componentInstance;
    page.goToPage(3);
    expect(peticiones.at(-1)!['page']).toBe('3');
    page.filters.classification = 'INSUFFICIENT';
    page.filters.actorId = 'u1';
    page.goToPage(2);
    expect(peticiones.at(-1)!['classification']).toBeUndefined();
    page.applyFilters();
    expect(peticiones.at(-1)).toEqual(jasmine.objectContaining({ classification: 'INSUFFICIENT', actorId: 'u1', page: '1' }));
  });

  it('no consulta con un período inválido y lo dice', async () => {
    const fixture = await montar();
    const antes = peticiones.length;
    fixture.componentInstance.filters.to = '2020-01-01';
    fixture.componentInstance.applyFilters();
    fixture.detectChanges();
    expect(peticiones.length).toBe(antes);
    expect(texto(fixture)).toContain('no puede ser anterior');
  });

  it('una tarjeta del resumen filtra por su control y su resultado', async () => {
    const fixture = await montar();
    const botones = Array.from((fixture.nativeElement as HTMLElement).querySelectorAll<HTMLButtonElement>('.sod-card-split button'));
    botones.find((boton) => boton.textContent?.includes('misma persona') && !boton.disabled)!.click();
    expect(peticiones.at(-1)).toEqual(jasmine.objectContaining({ controls: 'C07E', classification: 'SAME_PERSON' }));
  });

  it('el detalle muestra pasos, veredicto, identificador y enlace a Auditoría; Escape lo cierra', async () => {
    const fixture = await montar();
    const host = fixture.nativeElement as HTMLElement;
    host.querySelector<HTMLButtonElement>('.sod-table button')!.click();
    fixture.detectChanges();
    const dialog = host.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(dialog).toBeTruthy();
    const contenido = (dialog.textContent ?? '').replace(/\s+/g, ' ');
    expect(contenido).toContain('REC-2026-000014');
    expect(contenido).toContain('Cobro anulado.');
    expect(contenido).toContain(fila().operationId);
    expect(dialog.querySelector('a[href*="/auditoria?search="]')).toBeTruthy();
    dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    fixture.detectChanges();
    expect(host.querySelector('[role="dialog"]')).toBeNull();
  });

  it('dice qué controles quedaron fuera por falta de permiso', async () => {
    const fixture = await montar(() => of(respuesta([fila()], { omitted: ['C07H'] })));
    expect(texto(fixture)).toContain('Sin permiso para consultar: Nómina');
  });

  it('sin acceso a toda la empresa explica por qué, sin tabla ni exportación', async () => {
    const fixture = await montar(() => throwError(() => new HttpErrorResponse({
      status: 403, error: { code: 'SOD_COMPANY_SCOPE_REQUIRED', message: 'x' }
    })));
    const contenido = texto(fixture);
    expect(contenido).toContain('Supervisión no disponible');
    expect(contenido).toContain('limitado a algunas sucursales');
    expect((fixture.nativeElement as HTMLElement).querySelector('.sod-table')).toBeNull();
    const exportar = (fixture.nativeElement as HTMLElement).querySelector<HTMLButtonElement>('app-page-header button')!;
    expect(exportar.disabled).toBeTrue();
  });

  it('un fallo distinto ofrece reintentar y conserva los filtros', async () => {
    let falla = true;
    const fixture = await montar(() => falla
      ? throwError(() => new HttpErrorResponse({ status: 500, error: { message: 'Algo falló.' } }))
      : of(respuesta([fila()])));
    expect(texto(fixture)).toContain('Reintentar');
    falla = false;
    (fixture.nativeElement as HTMLElement).querySelector<HTMLButtonElement>('.load-error button')!.click();
    fixture.detectChanges();
    expect(texto(fixture)).toContain('Registró: Ana Cajera');
  });

  it('una respuesta tardía no pisa la consulta más reciente', async () => {
    const lenta = new Subject<SodResponse>();
    let primera = true;
    const fixture = await montar(() => {
      if (primera) { primera = false; return lenta; }
      return of(respuesta([fila({ reference: 'RECIENTE' })]));
    });
    fixture.componentInstance.applyFilters();
    lenta.next(respuesta([fila({ reference: 'ANTIGUA' })]));
    fixture.detectChanges();
    expect(texto(fixture)).toContain('RECIENTE');
    expect(texto(fixture)).not.toContain('ANTIGUA');
  });

  it('exporta los filtros aplicados y explica un resultado demasiado grande', async () => {
    const fixture = await montar();
    fixture.componentInstance.exportCsv();
    expect(api.sodOperationsCsv).toHaveBeenCalledWith(jasmine.objectContaining({ from: jasmine.any(String) }));
    expect(api.sodOperationsCsv.calls.mostRecent().args[0]['page']).toBeUndefined();
    expect(descargas[0].name).toMatch(/^supervision-funciones-\d{4}-\d{2}-\d{2}-\d{4}-\d{2}-\d{2}\.csv$/);

    const cuerpo = new Blob([JSON.stringify({ code: 'SOD_EXPORT_TOO_LARGE', message: 'x' })], { type: 'application/json' });
    api.sodOperationsCsv.and.returnValue(throwError(() => new HttpErrorResponse({ status: 422, error: cuerpo })));
    fixture.componentInstance.exportCsv();
    await new Promise((resolve) => setTimeout(resolve, 20));
    fixture.detectChanges();
    expect(texto(fixture)).toContain('demasiadas operaciones');
  });

  it('sin operaciones distingue un período vacío de unos filtros sin resultado', async () => {
    const fixture = await montar(() => of(respuesta([], { summary: [] })));
    expect(texto(fixture)).toContain('Sin operaciones en el período');
    fixture.componentInstance.filters.classification = 'SAME_PERSON';
    fixture.componentInstance.applyFilters();
    fixture.detectChanges();
    expect(texto(fixture)).toContain('Sin resultados para estos filtros');
  });
});

describe('auditoría: enlace a la supervisión de funciones', () => {
  async function montarAuditoria(canViewAll: boolean, roleCode = 'OWNER', permissions = ['*']) {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      imports: [AuditPage],
      providers: [
        provideRouter([]),
        {
          provide: SecurityApiService,
          useValue: { auditLogs: () => of({ items: [], retentionMonths: 24, pagination: { page: 1, limit: 25, total: 0, totalPages: 1 },
            summary: {}, options: { actions: [], entityTypes: [], results: [], actors: [], branches: [] }, sections: ['INTERNAL'], actor: null }) }
        },
        { provide: SessionService, useValue: {
          session: () => ({ role: roleCode === 'OWNER' ? 'OWNER' : 'MEMBER', roleCode, permissions }),
          hasPermission: (permission: string) => permissions.includes('*') || permissions.includes(permission)
        } },
        { provide: BranchSelectionService, useValue: { context: () => ({ canViewAll }) } }
      ]
    });
    const fixture = TestBed.createComponent(AuditPage);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    return (fixture.nativeElement as HTMLElement).querySelector('a[href="/auditoria/segregacion"]');
  }

  it('se ofrece con acceso a toda la empresa y no con alcance parcial o de cartera', async () => {
    expect(await montarAuditoria(true)).toBeTruthy();
    expect(await montarAuditoria(false)).toBeNull();
    const permissions = ['audit.view', 'accounting.view', 'branches.view-all'];
    for (const roleCode of ['COLLECTOR', 'CUSTOM']) {
      expect(await montarAuditoria(true, roleCode, permissions)).toBeTruthy();
      expect(await montarAuditoria(true, roleCode, [...permissions, 'portfolio.assigned'])).toBeNull();
    }
  });
});
