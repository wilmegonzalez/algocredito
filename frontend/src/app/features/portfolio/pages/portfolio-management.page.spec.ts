import { provideRouter } from '@angular/router';
import { TestBed } from '@angular/core/testing';
import { of } from 'rxjs';
import { PortfolioApiService } from '../data-access/portfolio-api.service';
import { ConfirmationService } from '../../../core/confirmation.service';
import { SessionService } from '../../../core/session.service';
import { ToastService } from '../../../core/toast.service';
import { PortfolioManagementPage } from './portfolio-management.page';

describe('PortfolioManagementPage', () => {
  const api = {
    portfolioManagementOptions: jasmine.createSpy().and.returnValue(of({
      products: [],
      agingBuckets: [{ code: 'DAYS_1_30', name: '1 a 30 días' }],
      guaranteeTypes: [],
      users: [{
        id: '38fe7ce9-c307-4b98-96dd-00d428c1e926',
        name: 'Cobrador Uno',
        email: 'cobrador@example.test',
        roleName: 'Cobrador',
        roleCode: 'COLLECTOR'
      }],
      targets: [],
      capabilities: {
        structuredGeography: true,
        branches: true,
        routes: true,
        campaigns: true,
        asynchronousAssignments: true,
        asynchronousExports: false
      }
    })),
    portfolioSegments: jasmine.createSpy().and.returnValue(of([])),
    previewPortfolio: jasmine.createSpy().and.returnValue(of({
      operationalDate: '2026-07-29',
      items: [],
      summary: [],
      pagination: { page: 1, limit: 25, total: 0, totalPages: 1 }
    })),
    portfolioAssignmentHistory: jasmine.createSpy().and.returnValue(of({
      items: [],
      pagination: { page: 1, limit: 10, total: 0, totalPages: 1 }
    }))
  };

  beforeEach(async () => {
    Object.values(api).forEach((spy) => spy.calls.reset());
    await TestBed.configureTestingModule({
      imports: [PortfolioManagementPage],
      providers: [
        provideRouter([]),
        { provide: PortfolioApiService, useValue: api },
        {
          provide: SessionService,
          useValue: {
            hasPermission: (permission: string) => [
              'portfolio.segments.view',
              'portfolio.segments.manage',
              'portfolio.targets.manage',
              'portfolio.assign',
              'portfolio.export'
            ].includes(permission)
          }
        },
        { provide: ConfirmationService, useValue: { ask: () => Promise.resolve(true) } },
        {
          provide: ToastService,
          useValue: { success: jasmine.createSpy(), error: jasmine.createSpy() }
        }
      ]
    }).compileComponents();
  });

  it('consulta filtros y paginación en backend y usa su fecha operativa', () => {
    const fixture = TestBed.createComponent(PortfolioManagementPage);
    fixture.detectChanges();

    expect(api.previewPortfolio).toHaveBeenCalled();
    expect(api.portfolioAssignmentHistory).toHaveBeenCalledWith(1, 10, '');
    expect(fixture.componentInstance.startsOn).toBe('2026-07-29');
    expect(fixture.nativeElement.textContent).toContain('Los filtros se ejecutan en PostgreSQL');
  });

  it('expone filtros combinables, selección y destinos sin cargar toda la cartera', () => {
    const fixture = TestBed.createComponent(PortfolioManagementPage);
    fixture.detectChanges();
    const text = fixture.nativeElement.textContent;

    [
      'Monto original mínimo',
      'Capital mínimo',
      'Antigüedad',
      'Tipos de garantía',
      'Relación saldo/garantía',
      'Provincia',
      'Cobrador actual',
      'Promesas de pago',
      'Sin gestión reciente',
      'Sucursal',
      'Zona o ruta',
      'Campaña'
    ].forEach((label) => expect(text).toContain(label));
  });

  it('cambia de vista mediante los botones de navegación interna', async () => {
    const fixture = TestBed.createComponent(PortfolioManagementPage);
    fixture.autoDetectChanges(true);
    await fixture.whenStable();

    const host = fixture.nativeElement as HTMLElement;
    const navigation = host.querySelector<HTMLElement>('nav[aria-label="Flujo de gestión de cartera"]');
    if (!navigation) throw new Error('No se encontró la navegación de cartera');
    expect(navigation.textContent).toContain('Selección');
    expect(navigation.textContent).toContain('Resultados');
    expect(navigation.textContent).toContain('Asignación');
    expect(navigation.textContent).toContain('Historial');

    const historyButton = navigation.querySelector<HTMLButtonElement>('[data-portfolio-section="HISTORY"]');
    if (!historyButton) throw new Error('No se encontró el botón Historial');
    historyButton.click();
    await fixture.whenStable();

    expect(fixture.componentInstance.activeSection).toBe('HISTORY');
    expect(host.textContent).toContain('Historial de responsables');
    expect(host.textContent).not.toContain('Criterios de selección');

    const selectionButton = navigation.querySelector<HTMLButtonElement>('[data-portfolio-section="SELECTION"]');
    if (!selectionButton) throw new Error('No se encontró el botón Selección');
    selectionButton.click();
    await fixture.whenStable();
    expect(host.textContent).toContain('Criterios de selección');
  });

  it('oculta acciones de administración cuando faltan permisos', async () => {
    TestBed.resetTestingModule();
    await TestBed.configureTestingModule({
      imports: [PortfolioManagementPage],
      providers: [
        provideRouter([]),
        { provide: PortfolioApiService, useValue: api },
        { provide: SessionService, useValue: { hasPermission: () => false } },
        { provide: ConfirmationService, useValue: { ask: () => Promise.resolve(false) } },
        {
          provide: ToastService,
          useValue: { success: jasmine.createSpy(), error: jasmine.createSpy() }
        }
      ]
    }).compileComponents();

    const fixture = TestBed.createComponent(PortfolioManagementPage);
    fixture.detectChanges();
    const text = fixture.nativeElement.textContent;

    expect(text).not.toContain('Guardar segmento');
    expect(text).not.toContain('Asignar cartera');
    expect(text).not.toContain('Crear equipo, sucursal, ruta o campaña');
    expect(text).not.toContain('Exportar CSV');
  });
});
