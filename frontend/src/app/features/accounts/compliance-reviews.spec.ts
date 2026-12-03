import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router, convertToParamMap, provideRouter } from '@angular/router';
import { By } from '@angular/platform-browser';
import { of, Subject, throwError } from 'rxjs';
import { ClientAccountsPanelComponent } from './components/client-accounts-panel.component';
import { SessionService } from '../../core/session.service';
import { AccountsApi } from './accounts-api.service';
import type { ComplianceProfile } from './accounts.models';
import { ComplianceApiService } from '../compliance/data-access/compliance-api.service';
import { ComplianceReviewDetailPage } from './pages/compliance-review-detail.page';
import { ComplianceReviewsPage } from './pages/compliance-reviews.page';

const ID = '8f14e45f-ceea-4f67-a3c9-0f5e0e1a7b11';
type Row = { id: string; clientId: string; clientName: string; version: number; preparedAt: string; preparedById: string; preparedByName: string; riskRating: string; preparedByMe: boolean; branchId: string | null; branchName: string | null };
const row = (n: number, over: Partial<Row> = {}): Row => ({ id: 'p' + n, clientId: ID.slice(0, -2) + String(10 + n), clientName: 'Cliente ' + n, version: 1,
  preparedAt: '2026-11-10T14:00:00Z', preparedById: 'u' + n, preparedByName: 'Preparador ' + n, riskRating: 'MEDIUM', preparedByMe: false, branchId: 'b1', branchName: 'Principal', ...over });
const facets = { preparers: [{ id: 'u1', name: 'Preparador 1' }, { id: 'u2', name: 'Preparador 2' }], branches: [{ id: 'b1', name: 'Principal' }, { id: 'b2', name: 'Norte' }] };
const queue = (items: Row[], total = items.length, filters = facets) => ({ items, total, page: 1, pageSize: 20, sort: 'preparedAt' as const, order: 'asc' as const, filters });

describe('Revisión de cumplimiento: bandeja y expediente', () => {
  let api: jasmine.SpyObj<AccountsApi>;
  let permissions: string[];
  let query: Record<string, string>;

  beforeEach(() => {
    permissions = ['clients.compliance.view', 'clients.compliance.review', 'clients.view'];
    query = {};
    api = jasmine.createSpyObj<AccountsApi>('AccountsApi', ['complianceQueue', 'compliance', 'affiliations', 'prepareCompliance', 'reviewCompliance']);
    api.complianceQueue.and.returnValue(of(queue([row(1), row(2, { preparedByMe: true, riskRating: 'HIGH' })], 45)));
    api.affiliations.and.returnValue(of({ items: [] }));
    TestBed.configureTestingModule({
      imports: [ComplianceReviewsPage, ComplianceReviewDetailPage],
      providers: [provideRouter([]),
        { provide: AccountsApi, useValue: api },
        { provide: ComplianceApiService, useValue: { riskDossier: () => of({matrix:null,profile:null,history:[],documents:[]}) } },
        { provide: SessionService, useValue: {
          hasPermission: (p: string) => permissions.includes(p),
          hasRolePermission: (p: string) => permissions.includes(p)
        } },
        { provide: ActivatedRoute, useValue: { snapshot: { queryParamMap: { get: (k: string) => query[k] ?? null }, paramMap: convertToParamMap({ clienteId: ID }) } } }]
    });
  });
  afterEach(() => TestBed.resetTestingModule());

  function list() { const f = TestBed.createComponent(ComplianceReviewsPage); f.detectChanges(); return f; }

  it('explica el bloqueo administrativo sin convertir en revisable el expediente propio', () => {
    api.complianceQueue.and.returnValue(of({
      ...queue([row(1, { preparedByMe: true }), row(2)]),
      selfReviewPolicy: {
        policyVersion: 1, status: 'NO_APPROVED_PROCEDURE', available: false,
        administration: { status: 'BLOCKED', blockers: ['NO_FORMAL_PROCEDURE', 'NO_DESIGNATED_AUTHORITY'] }
      }
    }));
    const f = list();
    const notice = f.nativeElement.querySelector('[data-testid="kyc-self-review-policy"]');
    expect(notice.textContent).toContain('Sin excepciones de autorrevisión autorizadas');
    expect(notice.textContent).toContain('autoridad independiente designada');
    expect(notice.querySelector('button, a')).toBeNull();
    expect(f.nativeElement.querySelector('[aria-label="Consultar expediente de Cliente 1"]')).not.toBeNull();
    expect(f.nativeElement.querySelector('[aria-label="Revisar expediente de Cliente 2"]')).not.toBeNull();
  });

  it('consulta la bandeja en el servidor con búsqueda, página y tamaño; no filtra en el navegador', () => {
    const f = list(); const page = f.componentInstance;
    expect(api.complianceQueue).toHaveBeenCalledWith(jasmine.objectContaining({ search: '', page: 1, pageSize: 20, sort: 'preparedAt', order: 'asc' }));
    page.search = '  ana '; page.applySearch(); expect(api.complianceQueue).toHaveBeenCalledWith(jasmine.objectContaining({ search: 'ana', page: 1 }));
    page.goToPage(3); expect(api.complianceQueue).toHaveBeenCalledWith(jasmine.objectContaining({ search: 'ana', page: 3 }));
    page.pageSize = 50; page.changePageSize(); expect(api.complianceQueue).toHaveBeenCalledWith(jasmine.objectContaining({ search: 'ana', page: 1, pageSize: 50 }));
    expect(page.totalPages).toBe(1);
    page.resetSearch(); expect(api.complianceQueue).toHaveBeenCalledWith(jasmine.objectContaining({ search: '', pageSize: 50 }));
  });

  it('los filtros de riesgo, sucursal y preparador se envían al servidor y vuelven a la primera página', () => {
    const f = list(); const page = f.componentInstance;
    page.goToPage(4);
    page.risk = 'HIGH'; page.changeFilter();
    expect(api.complianceQueue).toHaveBeenCalledWith(jasmine.objectContaining({ risk: 'HIGH', page: 1 }));
    page.branchId = 'b2'; page.preparedBy = 'u2'; page.changeFilter();
    expect(api.complianceQueue).toHaveBeenCalledWith(jasmine.objectContaining({ risk: 'HIGH', branchId: 'b2', preparedBy: 'u2', page: 1 }));
    expect(page.hasFilters).toBeTrue();
    page.resetSearch();
    expect(api.complianceQueue).toHaveBeenCalledWith(jasmine.objectContaining({ risk: '', branchId: '', preparedBy: '', sort: 'preparedAt', order: 'asc' }));
    expect(page.hasFilters).toBeFalse();
  });

  it('presenta los filtros con las opciones del alcance; sin varias sucursales no muestra ese filtro ni su columna', () => {
    let f = list(); f.detectChanges();
    const labels = [...f.nativeElement.querySelectorAll('.review-refine label')].map((l: HTMLElement) => l.textContent!.trim());
    const tabs = [...f.nativeElement.querySelectorAll('.filter-tabs button')].map((b: HTMLElement) => b.textContent!.trim());
    expect(tabs).toEqual(['Todos', 'Bajo', 'Medio', 'Alto']);
    for (const name of ['Sucursal', 'Preparado por', 'Ordenar por', 'Por página']) expect(labels.some(text => text.startsWith(name))).toBeTrue();
    expect([...f.nativeElement.querySelectorAll('thead th')].map((th: HTMLElement) => th.textContent!.trim())).toContain('SUCURSAL');
    api.complianceQueue.and.returnValue(of(queue([row(1)], 1, { preparers: [facets.preparers[0]!], branches: [facets.branches[0]!] })));
    f = list(); f.detectChanges();
    expect(f.nativeElement.textContent).not.toContain('Sucursal'); expect([...f.nativeElement.querySelectorAll('thead th')].map((th: HTMLElement) => th.textContent!.trim())).not.toContain('SUCURSAL');
    expect(f.nativeElement.querySelector('select[name="preparedBy"]')).toBeNull();
  });

  it('el orden por columna alterna ascendente/descendente, vuelve a la primera página y se anuncia con aria-sort', () => {
    const f = list(); const page = f.componentInstance; f.detectChanges();
    page.goToPage(3);
    page.sortBy('risk'); expect(api.complianceQueue).toHaveBeenCalledWith(jasmine.objectContaining({ sort: 'risk', order: 'asc', page: 1 }));
    page.sortBy('risk'); expect(api.complianceQueue).toHaveBeenCalledWith(jasmine.objectContaining({ sort: 'risk', order: 'desc' }));
    page.sortBy('client'); expect(api.complianceQueue).toHaveBeenCalledWith(jasmine.objectContaining({ sort: 'client', order: 'asc' }));
    f.detectChanges();
    const sorted = [...f.nativeElement.querySelectorAll('thead th[aria-sort]')].filter((th: HTMLElement) => th.getAttribute('aria-sort') !== 'none');
    expect(sorted.length).toBe(1); expect(sorted[0]!.textContent).toContain('CLIENTE'); expect(sorted[0]!.getAttribute('aria-sort')).toBe('ascending');
    expect(f.nativeElement.querySelectorAll('thead th button.sort').length).toBeGreaterThanOrEqual(4);
  });

  it('presenta una tabla con cliente, riesgo, estado, fecha, responsable y acción, con paginación', () => {
    const f = list(); f.detectChanges();
    const headers = [...f.nativeElement.querySelectorAll('thead th')].map((th: HTMLElement) => th.textContent!.replace(/[▲▼]/g, '').trim());
    expect(headers).toEqual(['CLIENTE', 'RIESGO', 'ESTADO', 'PREPARADA', 'PREPARADO POR', 'SUCURSAL', 'Acciones']);
    expect(f.nativeElement.querySelectorAll('tbody tr').length).toBe(2);
    expect(f.nativeElement.textContent).toContain('45 expedientes por revisar');
    expect(f.nativeElement.querySelector('app-pagination-bar')).not.toBeNull();
    expect(f.nativeElement.querySelector('.review-table').closest('.table-wrap')).not.toBeNull();
  });

  it('solo ofrece «Revisar» cuando esta persona puede decidir; lo propio y sin permiso se consulta', () => {
    let f = list();
    const actions = [...f.nativeElement.querySelectorAll('td.actions a')] as HTMLAnchorElement[];
    expect(actions.map(a => a.textContent!.trim())).toEqual(['Revisar', 'Consultar']);
    expect(actions[0]!.classList).toContain('primary'); expect(actions[1]!.classList).not.toContain('primary');
    expect(actions[0]!.getAttribute('href')).toContain('/cumplimiento/expedientes/');
    TestBed.resetTestingModule();
    permissions = ['clients.compliance.view'];
    TestBed.configureTestingModule({ imports: [ComplianceReviewsPage], providers: [provideRouter([]), { provide: AccountsApi, useValue: api },
      { provide: SessionService, useValue: { hasPermission: (p: string) => permissions.includes(p) } },
      { provide: ActivatedRoute, useValue: { snapshot: { queryParamMap: { get: () => null } } } }] });
    f = list();
    expect([...f.nativeElement.querySelectorAll('td.actions a')].map((a: HTMLElement) => a.textContent!.trim())).toEqual(['Consultar', 'Consultar']);
  });

  it('presenta carga, vacío, sin resultados y error sin falsos ceros', () => {
    const pending = new Subject<ReturnType<typeof queue>>(); api.complianceQueue.and.returnValue(pending);
    let f = list(); expect(f.nativeElement.querySelector('[role="status"] .skeleton')).not.toBeNull();
    pending.next(queue([])); pending.complete(); f.detectChanges();
    expect(f.nativeElement.textContent).toContain('No hay evaluaciones pendientes');
    f.componentInstance.search = 'zzz'; api.complianceQueue.and.returnValue(of(queue([]))); f.componentInstance.applySearch(); f.detectChanges();
    expect(f.nativeElement.textContent).toContain('Sin resultados para estos filtros');
    api.complianceQueue.and.returnValue(throwError(() => ({ status: 500 }))); f.componentInstance.load(); f.detectChanges();
    expect(f.nativeElement.querySelector('.load-error').textContent).toContain('No pudimos consultar');
    expect(f.nativeElement.querySelector('tbody')).toBeNull(); expect(f.nativeElement.textContent).not.toContain('0 expedientes');
  });

  it('una respuesta tardía de una búsqueda anterior no pisa la actual', () => {
    const first = new Subject<ReturnType<typeof queue>>();
    api.complianceQueue.and.returnValues(first, of(queue([row(7)])));
    const f = list(); f.componentInstance.search = 'b'; f.componentInstance.applySearch();
    first.next(queue([row(1), row(2)])); first.complete();
    expect(f.componentInstance.data?.items.map(i => i.clientName)).toEqual(['Cliente 7']);
  });

  it('?cliente= válido abre el expediente; uno inválido lo explica y mantiene la bandeja', () => {
    const navigate = spyOn(TestBed.inject(Router), 'navigate').and.resolveTo(true);
    query = { cliente: ID }; let f = list();
    expect(navigate).toHaveBeenCalledWith(['/cumplimiento/expedientes', ID], jasmine.objectContaining({ replaceUrl: true }));
    expect(api.complianceQueue).not.toHaveBeenCalled();
    query = { cliente: 'a' }; f = list();
    expect(f.nativeElement.querySelector('[role="alert"]').textContent).toContain('La referencia del cliente no es válida');
    expect(api.complianceQueue).toHaveBeenCalled();
  });

  it('el expediente usa el nombre del cliente como título, vuelve a la bandeja y no ofrece administrar usuarios', async () => {
    permissions = [...permissions, 'team.manage'];
    api.compliance.and.returnValue(of({ clientId: ID, clientName: "Ana Díaz", state: "PENDING_REVIEW", current: null, history: [], canReviewLatest: false, reviewers: [] } as unknown as ComplianceProfile));
    const f = TestBed.createComponent(ComplianceReviewDetailPage); f.detectChanges();
    // La respuesta real llega fuera del ciclo de renderizado: se repite la carga ya montado el panel.
    f.debugElement.query(By.directive(ClientAccountsPanelComponent)).componentInstance.load(); f.detectChanges();
    expect(f.nativeElement.querySelector('h1').textContent).toContain('Ana Díaz');
    expect(f.nativeElement.querySelector('a.back-link').getAttribute('href')).toBe('/cumplimiento/expedientes');
    expect(f.nativeElement.querySelector('a[href="/usuarios"]')).toBeNull();
    expect(api.compliance).toHaveBeenCalledWith(ID);
  });

  it('ofrece las tres vistas de Usuarios, recuerda la elegida y mantiene las acciones en cada una', () => {
    localStorage.removeItem('algocredito.compliance-reviews.view');
    const f = list(); const page = f.componentInstance; f.detectChanges();
    expect(page.listView).toBe('TABLE');
    expect(f.nativeElement.querySelector('table.review-table')).not.toBeNull();
    page.setListView('CARDS'); f.detectChanges();
    expect(f.nativeElement.querySelectorAll('.review-card').length).toBeGreaterThan(0);
    expect(f.nativeElement.querySelector('.review-card a.button')).not.toBeNull();
    page.setListView('COMPACT'); f.detectChanges();
    expect(f.nativeElement.querySelectorAll('.review-row').length).toBeGreaterThan(0);
    expect(localStorage.getItem('algocredito.compliance-reviews.view')).toBe('COMPACT');
    expect(f.nativeElement.querySelector('.view-switch button[aria-pressed="true"]')!.textContent).toContain('Lista');
    localStorage.removeItem('algocredito.compliance-reviews.view');
  });
});
