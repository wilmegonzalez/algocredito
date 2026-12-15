import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { of, throwError } from 'rxjs';
import { SessionService } from '../../../core/session.service';
import { ToastService } from '../../../core/toast.service';
import { ReadinessApiService } from '../data-access/readiness-api.service';
import type { ProductionReadiness, SetupReadiness } from '../models/readiness.models';
import { ReadinessPage } from './readiness.page';

const simpleSetup = (): SetupReadiness => ({
  stage: 'LISTA_PARA_PRODUCCION',
  total: 5,
  ok: 3,
  pending: 0,
  notApplicable: 2,
  pendingRequired: 0,
  cashModuleEnabled: false,
  emailEnabled: false,
  setupCompletedAt: null,
  items: [
    {
      key: 'company.identity', group: 'Empresa', label: 'Datos de la empresa',
      detail: 'Nombre y dirección.', severity: 'REQUIRED', status: 'OK'
    },
    {
      key: 'branch.main', group: 'Sucursales', label: 'Sucursal principal activa',
      detail: 'Toda operación usa una sucursal.', severity: 'REQUIRED', status: 'OK'
    },
    {
      key: 'loans.products', group: 'Préstamos', label: 'Productos de préstamo',
      detail: 'Al menos un producto.', severity: 'REQUIRED', status: 'OK'
    },
    {
      key: 'email.configured', group: 'Correo', label: 'Correo saliente configurado',
      detail: 'Correo deshabilitado por la empresa.',
      severity: 'REQUIRED', status: 'NOT_APPLICABLE'
    },
    {
      key: 'cash.registers', group: 'Caja', label: 'Cajas registradas',
      detail: 'Módulo de Caja deshabilitado.',
      severity: 'REQUIRED', status: 'NOT_APPLICABLE'
    }
  ]
});

const production = (): ProductionReadiness => ({
  ...simpleSetup(),
  infrastructure: {
    schemaVersion: 64,
    expectedSchemaVersion: 64,
    rlsForcedTables: 9,
    rlsExpectedTables: 9,
    httpsEnforced: true,
    clamavEnabled: true,
    backupConfigured: true,
    lastBackupAt: '2026-08-05T02:15:00.000Z',
    restoreTested: true
  }
});

describe('ReadinessPage', () => {
  let setupStatus: jasmine.Spy;
  let productionStatus: jasmine.Spy;
  let completeSetup: jasmine.Spy;
  let toastError: jasmine.Spy;

  beforeEach(async () => {
    setupStatus = jasmine.createSpy('setupStatus').and.returnValue(of(simpleSetup()));
    productionStatus = jasmine.createSpy('productionStatus')
      .and.returnValue(of(production()));
    completeSetup = jasmine.createSpy('completeSetup').and.returnValue(of(simpleSetup()));
    toastError = jasmine.createSpy('error');

    await TestBed.configureTestingModule({
      imports: [ReadinessPage],
      providers: [
        provideRouter([]),
        {
          provide: ReadinessApiService,
          useValue: { setupStatus, productionStatus, completeSetup }
        },
        {
          provide: SessionService,
          useValue: {
            session: () => ({ role: 'OWNER', isTenantOwner: true }),
            hasPermission: () => true
          }
        },
        {
          provide: ToastService,
          useValue: { error: toastError, success: jasmine.createSpy('success') }
        }
      ]
    }).compileComponents();
  });

  it('muestra la etapa y no cuenta como pendiente lo que la empresa deshabilitó', () => {
    const fixture = TestBed.createComponent(ReadinessPage);
    fixture.detectChanges();
    const text = fixture.nativeElement.textContent as string;

    expect(setupStatus).toHaveBeenCalledTimes(1);
    expect(text).toContain('Lista para producción');
    expect(text).toContain('Módulo de Caja: deshabilitado');
    expect(text).toContain('Correo saliente: deshabilitado');
    // Los dos requisitos no aplicables se muestran como tales, no pendientes.
    expect(text).toContain('No aplica');
    // El progreso ignora los no aplicables: 3 de 3, no 3 de 5.
    expect(text).toContain('3 de 3 requisitos cubiertos');
  });

  it('agrupa los requisitos por sección', () => {
    const fixture = TestBed.createComponent(ReadinessPage);
    fixture.detectChanges();
    const groups = fixture.componentInstance.groupsOf(simpleSetup().items);

    expect(groups.map((group) => group.group))
      .toEqual(['Empresa', 'Sucursales', 'Préstamos', 'Correo', 'Caja']);
  });

  it('muestra el checklist técnico con el estado de los respaldos', () => {
    const fixture = TestBed.createComponent(ReadinessPage);
    fixture.detectChanges();
    const text = fixture.nativeElement.textContent as string;

    expect(productionStatus).toHaveBeenCalledTimes(1);
    // Renombrado y reservado a la cuenta propietaria: esquema, RLS, HTTPS y
    // respaldos son asunto de quien administra el servidor, no de quien
    // presta dinero. Sigue accesible, plegado, con el mismo contenido.
    expect(text).toContain('Estado técnico de la instalación');
    expect(text).toContain('Restauración probada');
    expect(text).toContain('64 / 64');
  });

  it('un error de carga se muestra sin dejar la pantalla en blanco', () => {
    setupStatus.and.returnValue(throwError(() => ({ status: 500 })));
    const fixture = TestBed.createComponent(ReadinessPage);
    fixture.detectChanges();

    expect(fixture.componentInstance.error).toBeTruthy();
    expect(fixture.nativeElement.textContent).toContain('Reintentar');
  });
  it('no dirige a Caja deshabilitada ni a perfiles ajenos para resolver requisitos', () => {
    const f = TestBed.createComponent(ReadinessPage); f.detectChanges();
    expect(f.componentInstance.canConfigure({ key: 'payments.methods', group: 'Pagos', label: 'Métodos', detail: '', severity: 'REQUIRED', status: 'PENDING', action: '/caja' })).toBeFalse();
    expect(f.componentInstance.canConfigure({ key: 'unknown', group: 'Otro', label: 'Otro', detail: '', severity: 'REQUIRED', status: 'PENDING', action: '/no-existe' })).toBeFalse();
  });

});
