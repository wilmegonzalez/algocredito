import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';
import { BehaviorSubject, Subject, of } from 'rxjs';
import { ReportDetailPage } from './report-detail.page';
import { ReportsApiService } from '../data-access/reports-api.service';
import { SessionService } from '../../../core/session.service';
import { SensitiveBrowserStateService } from '../../../core/sensitive-browser-state.service';
import { BrowserFileService } from '../../../shared/services/browser-file.service';
import type {
  DetailedReport,
  DetailedReportFilters,
  ReportDefinition
} from '../models/reports.models';

const LOAN_ID = '11111111-1111-4111-8111-111111111111';
const CLIENT_ID = '22222222-2222-4222-8222-222222222222';
const BRANCH_ID = '33333333-3333-4333-8333-333333333333';

const definition: ReportDefinition = {
  code: 'LOANS', category: 'LOANS', title: 'Reporte de préstamos', description: 'Préstamos',
  icon: 'landmark',
  columns: [
    { key: 'loanNumber', label: 'Préstamo', type: 'text' },
    { key: 'clientName', label: 'Cliente', type: 'text' },
    { key: 'installments', label: 'Cuotas', type: 'integer' },
    { key: 'dueDate', label: 'Vence', type: 'date' },
    { key: 'balance', label: 'Saldo', type: 'money' }
  ],
  supportsDateRange: true, supportsBranch: true, supportsProduct: true, supportsStatus: true,
  supportsUser: true, exportFormats: ['pdf', 'xlsx'], canExport: true
};

function report(rows: Record<string, unknown>[], total = rows.length): DetailedReport {
  return {
    report: definition,
    organization: { name: 'Empresa', currency: 'DOP', timezone: 'America/Santo_Domingo' },
    period: { from: '2026-01-01', to: '2026-01-31', operationalDate: '2026-01-31' },
    summary: [{ label: 'Registros', value: total, type: 'integer' as never }],
    rows,
    pagination: { page: 1, pageSize: 25, total, totalPages: Math.max(1, Math.ceil(total / 25)) },
    options: { branches: [{ id: BRANCH_ID, name: 'Centro' }], products: [], users: [], clients: [] }
  };
}

const ROW = {
  loanId: LOAN_ID, clientId: CLIENT_ID, loanNumber: 'PRE-2026-000001', clientName: 'Ana Pérez',
  installments: 1234, dueDate: '2026-01-15', balance: '1500.00', currency: 'DOP'
};

/** Abre el panel con un clic, como una persona (marca la vista para refrescarla). */
function openFilters(fixture: { nativeElement: HTMLElement; detectChanges: () => void }): void {
  (fixture.nativeElement.querySelector('.filters-toggle') as HTMLButtonElement).click();
  fixture.detectChanges();
}

describe('Visor de reportes', () => {
  let responses: Subject<DetailedReport>[];
  let requested: Partial<DetailedReportFilters>[];
  let exported: Partial<DetailedReportFilters>[];
  let permissions: string[];
  let params: BehaviorSubject<ReturnType<typeof convertToParamMap>>;
  const installments: ReportDefinition = { ...definition, code: 'INSTALLMENTS', title: 'Cuotas' };

  async function render(before: () => void = () => undefined) {
    await TestBed.configureTestingModule({
      imports: [ReportDetailPage],
      providers: [
        provideRouter([]),
        { provide: ActivatedRoute, useValue: { paramMap: params } },
        {
          provide: ReportsApiService,
          useValue: {
            catalog: () => of({ categories: [{ code: 'LOANS', name: 'Préstamos' }], reports: [definition, installments] }),
            detailedReport: (_code: string, filters: Partial<DetailedReportFilters>) => {
              requested.push({ ...filters });
              const response = new Subject<DetailedReport>();
              responses.push(response);
              return response;
            },
            exportDetailedReport: (_code: string, _format: string, filters: Partial<DetailedReportFilters>) => {
              exported.push({ ...filters });
              return of(new Blob(['x']));
            }
          }
        },
        { provide: BrowserFileService, useValue: { download: () => undefined } },
        {
          provide: SessionService,
          useValue: {
            session: () => ({ role: 'CUSTOM', tenantId: 't1', user: { id: 'u1' } }),
            hasPermission: (key: string) => permissions.includes(key)
          }
        }
      ]
    }).compileComponents();
    before();
    const fixture = TestBed.createComponent(ReportDetailPage);
    fixture.detectChanges();
    return fixture;
  }

  beforeEach(() => {
    responses = [];
    requested = [];
    exported = [];
    permissions = ['reports.view', 'loans.view'];
    params = new BehaviorSubject(convertToParamMap({ code: 'loans' }));
  });

  afterEach(() => TestBed.inject(SensitiveBrowserStateService).end(false));

  it('alinea cantidades, escribe fechas y enlaza solo lo que se puede abrir', async () => {
    const fixture = await render();
    responses[0].next(report([ROW]));
    fixture.detectChanges();
    const element = fixture.nativeElement as HTMLElement;
    const cells = Array.from(element.querySelectorAll('tbody td'));
    expect(cells[2].classList).toContain('numeric');
    expect(cells[2].textContent?.trim()).toBe('1,234');
    expect(cells[3].textContent?.trim()).toBe('15/01/2026');
    expect(element.querySelector(`a[href="/prestamos/${LOAN_ID}"]`)).not.toBeNull();
    expect(element.querySelector(`a[href="/clientes/${CLIENT_ID}"]`)).toBeNull();
    expect(element.querySelector('caption')?.textContent).toContain('Reporte de préstamos');
    expect(element.querySelectorAll('th[scope="col"]').length).toBe(5);
    expect(element.querySelector('.kpi-card strong')?.textContent?.trim()).toBe('1');
  });

  it('una respuesta tardía no pisa la consulta más reciente', async () => {
    const fixture = await render();
    const page = fixture.componentInstance;
    page.changePageSize(50);
    expect(responses[0].observed).toBeFalse();
    responses[1].next(report([{ ...ROW, loanNumber: 'NUEVO' }]));
    responses[0].next(report([{ ...ROW, loanNumber: 'VIEJO' }]));
    fixture.detectChanges();
    expect((fixture.nativeElement as HTMLElement).textContent).toContain('NUEVO');
    expect((fixture.nativeElement as HTMLElement).textContent).not.toContain('VIEJO');
  });

  it('exporta con los filtros aplicados, no con los del panel sin aplicar', async () => {
    const fixture = await render();
    const page = fixture.componentInstance;
    responses[0].next(report([ROW]));
    page.draft = { ...page.draft, branchId: BRANCH_ID };
    page.export('xlsx');
    expect(exported[0].branchId).toBe('');
    page.applyFilters();
    responses[1].next(report([ROW]));
    page.export('xlsx');
    expect(exported[1].branchId).toBe(BRANCH_ID);
    expect(requested[1].branchId).toBe(BRANCH_ID);
  });

  it('no aplica un rango de fechas invertido', async () => {
    const fixture = await render();
    const page = fixture.componentInstance;
    responses[0].next(report([ROW]));
    page.draft = { ...page.draft, from: '2026-02-01', to: '2026-01-01' };
    openFilters(fixture);
    page.applyFilters();
    expect(requested.length).toBe(1);
    const element = fixture.nativeElement as HTMLElement;
    expect(element.querySelector('[role="alert"]')?.textContent).toContain('fecha final');
    expect(element.querySelector('input[name="to"]')?.getAttribute('aria-invalid')).toBe('true');
  });

  it('bloquea exportaciones de una consulta fallida hasta obtener su resultado', async () => {
    const fixture = await render();
    const page = fixture.componentInstance;
    const element = fixture.nativeElement as HTMLElement;
    const exportButton = () => element.querySelector<HTMLButtonElement>('button[aria-label^="Exportar XLSX"]')!;
    responses[0].next(report([ROW]));

    page.draft = { ...page.draft, branchId: BRANCH_ID };
    page.applyFilters();
    responses[1].error({ status: 503 });

    expect(element.querySelector('tbody')?.textContent).toContain(ROW.loanNumber);
    expect(exportButton().disabled).toBeTrue();
    page.export('xlsx');
    expect(exported).toHaveSize(0);

    page.load();
    responses[2].next(report([{ ...ROW, loanNumber: 'PRE-NUEVO' }]));
    expect(element.querySelector('tbody')?.textContent).toContain('PRE-NUEVO');
    expect(exportButton().disabled).toBeFalse();
    exportButton().click();
    expect(exported.map((filters) => filters.branchId)).toEqual([BRANCH_ID]);
  });

  it('muestra los filtros aplicados y los quita uno a uno', async () => {
    const fixture = await render();
    const page = fixture.componentInstance;
    responses[0].next(report([ROW]));
    page.draft = { ...page.draft, branchId: BRANCH_ID, from: '2026-01-01', to: '2026-01-31' };
    page.applyFilters();
    responses[1].next(report([ROW]));
    fixture.detectChanges();
    const element = fixture.nativeElement as HTMLElement;
    expect(element.querySelector('.filter-chips')?.textContent).toContain('Sucursal: Centro');
    (element.querySelector('button[aria-label="Quitar filtro Sucursal: Centro"]') as HTMLButtonElement).click();
    expect(requested[2].branchId).toBe('');
    expect(requested[2].from).toBe('2026-01-01');
  });

  it('no ofrece un selector de estado vacío', async () => {
    const fixture = await render();
    responses[0].next(report([ROW]));
    openFilters(fixture);
    expect((fixture.nativeElement as HTMLElement).querySelector('select[name="status"]')).toBeNull();
  });

  it('recuerda los filtros en la sesión y descarta una sucursal fuera de alcance', async () => {
    let fixture = await render(() => TestBed.inject(SensitiveBrowserStateService).activate({
      tenantId: 't1', userId: 'u1', sessionId: 's1', expiresAt: '2099-01-01T00:00:00Z'
    }));
    let page = fixture.componentInstance;
    responses[0].next(report([ROW]));
    page.draft = { ...page.draft, branchId: BRANCH_ID, from: '2026-01-05', to: '2026-01-20' };
    page.applyFilters();
    responses[1].next(report([ROW]));
    fixture.destroy();

    fixture = TestBed.createComponent(ReportDetailPage);
    fixture.detectChanges();
    page = fixture.componentInstance;
    expect(requested[2].branchId).toBe(BRANCH_ID);
    expect(requested[2].from).toBe('2026-01-05');
    // La sucursal ya no está autorizada: se quita y se vuelve a consultar.
    responses[2].next({ ...report([ROW]), options: { branches: [], products: [], users: [], clients: [] } });
    expect(requested[3].branchId).toBe('');
    expect(requested[3].from).toBe('2026-01-05');
  });

  it('al pasar a otro reporte en la misma pantalla consulta el nuevo', async () => {
    const fixture = await render();
    responses[0].next(report([ROW]));
    params.next(convertToParamMap({ code: 'installments' }));
    expect(fixture.componentInstance.code).toBe('INSTALLMENTS');
    expect(requested.length).toBe(2);
    params.next(convertToParamMap({ code: 'inventado' }));
    expect(fixture.componentInstance.notFound).toBeTrue();
  });

  it('ofrece el estado con el rótulo y los valores que envía el servidor', async () => {
    const fixture = await render();
    const page = fixture.componentInstance;
    const withStatus = { ...definition, supportsStatus: true,
      statusFilter: { label: 'Estado de la cuota', values: ['PENDING', 'PARTIAL', 'PAID'] } };
    responses[0].next({ ...report([ROW]), report: withStatus,
      options: { ...report([ROW]).options, statuses: ['PENDING', 'PARTIAL', 'PAID'] } });
    page.draft = { ...page.draft, status: 'PARTIAL' };
    openFilters(fixture);
    const element = fixture.nativeElement as HTMLElement;
    const select = element.querySelector('select[name="status"]') as HTMLSelectElement;
    expect(select.closest('label')?.textContent).toContain('Estado de la cuota');
    expect(Array.from(select.options).map((option) => option.value)).toEqual(['', 'PENDING', 'PARTIAL', 'PAID']);
    page.applyFilters();
    expect(requested[1].status).toBe('PARTIAL');
    responses[1].next({ ...report([ROW]), report: withStatus });
    fixture.detectChanges();
    expect(element.querySelector('.filter-chips')?.textContent).toContain('Estado de la cuota: Pago parcial');
  });
});
