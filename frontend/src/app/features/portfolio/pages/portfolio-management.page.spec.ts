import { provideRouter } from '@angular/router';
import { TestBed } from '@angular/core/testing';
import { of, Subject } from 'rxjs';
import { PortfolioApiService } from '../data-access/portfolio-api.service';
import { ConfirmationService } from '../../../core/confirmation.service';
import { SessionService } from '../../../core/session.service';
import { ToastService } from '../../../core/toast.service';
import { PortfolioManagementPage } from './portfolio-management.page';
import type { PortfolioAssignmentHistory } from '../models/portfolio.models';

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
    expect(fixture.nativeElement.textContent).toContain('Consulta los resultados cuando termines');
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

  it('conserva solo el historial solicitado más recientemente al cambiar el estado', () => {
    const fixture = TestBed.createComponent(PortfolioManagementPage);
    fixture.detectChanges();
    const page = fixture.componentInstance;
    const older = new Subject<PortfolioAssignmentHistory>();
    const current = new Subject<PortfolioAssignmentHistory>();
    const emptyHistory = { items: [], pagination: { page: 1, limit: 10, total: 0, totalPages: 1 } };
    api.portfolioAssignmentHistory.and.returnValues(older, current);
    try {
      page.historyStatus = 'ACTIVE';
      page.loadHistory(3);
      page.historyStatus = 'ENDED';
      page.loadHistory(1);

      expect(older.observed).toBeFalse();
      expect(page.historyLoading).toBeTrue();
      const result = { ...emptyHistory, pagination: { ...emptyHistory.pagination, total: 2 } };
      current.next(result);
      current.complete();
      older.next({ ...emptyHistory, pagination: { ...emptyHistory.pagination, page: 3 } });
      older.complete();
      expect(page.history).toEqual(result);
      expect(page.historyLoading).toBeFalse();
    } finally {
      api.portfolioAssignmentHistory.and.returnValue(of(emptyHistory));
    }
  });
  it('mantiene cerrados los grupos avanzados y no consulta al marcar o limpiar criterios',()=>{
    const fixture=TestBed.createComponent(PortfolioManagementPage);fixture.detectChanges();const page=fixture.componentInstance;
    const before=api.previewPortfolio.calls.count();
    expect(fixture.nativeElement.querySelectorAll('.filter-group').length).toBe(6);
    expect(fixture.nativeElement.querySelectorAll('.filter-group[open]').length).toBe(0);
    page.toggleCriterion('agingBucketCodes','DAYS_1_30');page.toggleCriterion('currencies','DOP');
    expect(page.activeFilterCount).toBe(2);expect(page.filterCount('aging')).toBe(1);expect(page.criteriaChanged).toBeTrue();
    page.clearGroup('aging');expect(page.criteria.currencies).toEqual(['DOP']);expect(page.criteria.agingBucketCodes).toEqual([]);
    expect(api.previewPortfolio.calls.count()).toBe(before);
  });
  it('una búsqueda captura criterios independientes y retira selección solo si cambian',()=>{
    const fixture=TestBed.createComponent(PortfolioManagementPage);fixture.detectChanges();const page=fixture.componentInstance;
    page.selectedLoanIds.add('loan');page.search(2);expect(page.selectedLoanIds.has('loan')).toBeTrue();
    page.criteria.search='Ana';page.search(1);expect(page.selectedLoanIds.size).toBe(0);expect(page.criteriaChanged).toBeFalse();
    const sent=api.previewPortfolio.calls.mostRecent().args[0];page.criteria.search='Otro';expect(sent.search).toBe('Ana');
  });
  it('conserva todos los campos de una vista guardada y no autoasigna al abrirla',()=>{
    const fixture=TestBed.createComponent(PortfolioManagementPage);fixture.detectChanges();const page=fixture.componentInstance;
    const criteria={...page.criteria,search:'Guardada',currencies:['DOP'],guaranteeMode:'WITH' as const};
    page.segments=[{id:'segment',name:'Vista guardada',criteria} as never];page.selectedSegmentId='segment';page.applySelectedSegment();
    expect(page.criteria).toEqual(criteria);expect(page.criteria).not.toBe(criteria);expect(page.segmentName).toBe('Vista guardada');expect(page.activeFilterCount).toBe(3);
  });
  it('no asigna resultados desactualizados aunque tenga permiso y confirma responsable y vigencia',async()=>{
    const fixture=TestBed.createComponent(PortfolioManagementPage);fixture.detectChanges();const page=fixture.componentInstance;
    const ask=spyOn(TestBed.inject(ConfirmationService),'ask').and.resolveTo(false);
    page.responsibleUserId='38fe7ce9-c307-4b98-96dd-00d428c1e926';page.assignmentReason='Redistribución de prueba';page.criteria.search='Cambiado';
    await page.assign();expect(ask).not.toHaveBeenCalled();page.search(1);await page.assign();
    expect(ask).toHaveBeenCalledWith(jasmine.objectContaining({summary:jasmine.arrayContaining([jasmine.objectContaining({label:'Responsable',value:'Cobrador Uno'})])}));
    expect(page.confirmingAssignment).toBeFalse();
  });

});
