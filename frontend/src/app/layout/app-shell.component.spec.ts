import { OperationalContextService } from '../core/operational-context.service';
import { RecentItemsService } from '../shared/services/recent-items.service';
import { signal } from '@angular/core';
import { TasksBadgeService } from '../features/operations/application/tasks-badge.service';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { of, throwError } from 'rxjs';
import { BranchSelectionService } from '../core/branch-selection.service';
import { SessionService } from '../core/session.service';
import { ToastService } from '../core/toast.service';
import { OrganizationApiService } from '../features/organization/data-access/organization-api.service';
import type { BranchContextResponse } from '../shared/models/branch-context.models';
import type { Session } from '../shared/models/auth-session.models';
import { AppShellComponent } from './app-shell.component';

const branchContext: BranchContextResponse = {
  mode: 'ALL',
  branchId: null,
  canViewAll: true,
  allowedBranchIds: ['branch-main'],
  branches: [{
    id: 'branch-main',
    code: 'PRINCIPAL',
    name: 'Sucursal principal',
    isMain: true, currency: 'DOP',
    isPrimary: true
  }]
};

const shellSession = {
  user: { id: 'user-1', name: 'Usuario Demo' },
  organization: { id: 'tenant-1', name: 'Finanzas Demo' },
  roleName: 'Propietario',
  permissions: ['dashboard.view', 'clients.view', 'subscription.view'],
  deployment: { subscriptionsEnabled: false }
} as Session;

describe('AppShellComponent', () => {
  let sessionValue: Session;
  let hasPermission: jasmine.Spy;
  let branchContextRequest: jasmine.Spy;
  let prepareTenant: jasmine.Spy;
  let initializeBranch: jasmine.Spy;
  let clearSelection: jasmine.Spy;
  let headerValue: jasmine.Spy;
  let toastError: jasmine.Spy;
  let badgeActionable = 0;
  let functionCode: 'GENERAL' | 'CASHIER' | 'CASH_OFFICER' | 'BUSINESS_OFFICER' = 'GENERAL';
  let contextLoad: jasmine.Spy;
  let toastInfo: jasmine.Spy;
  let visit: jasmine.Spy;
  let toggleFavorite: jasmine.Spy;
  /** La empresa puede escribir salvo que la prueba diga lo contrario. */
  let canWriteValue = true;

  beforeEach(async () => {
    sessionValue = shellSession;
    canWriteValue = true;
    hasPermission = jasmine.createSpy('hasPermission').and.callFake(
      (permission: string) => sessionValue.permissions.includes(permission)
    );
    branchContextRequest = jasmine.createSpy('branchContext').and.returnValue(of(branchContext));
    prepareTenant = jasmine.createSpy('prepareTenant');
    initializeBranch = jasmine.createSpy('initialize');
    clearSelection = jasmine.createSpy('clearSelection');
    headerValue = jasmine.createSpy('headerValue').and.returnValue(null);
    toastError = jasmine.createSpy('error');
    badgeActionable = 0;
    functionCode = 'GENERAL';
    contextLoad = jasmine.createSpy('load');
    toastInfo = jasmine.createSpy('info');
    visit = jasmine.createSpy('visit');
    toggleFavorite = jasmine.createSpy('toggleFavorite');

    await TestBed.configureTestingModule({
      imports: [AppShellComponent],
      providers: [
        {
          provide: SessionService,
          useValue: {
            session: () => sessionValue,
            hasPermission,
            canWrite: () => canWriteValue,
            canWriteModule: (module: string) => canWriteValue
              && !sessionValue.subscription?.planRestrictions?.blockedModules?.includes(module),
            cashModuleEnabled: () => sessionValue.organization.cashModuleEnabled === true,
            moduleExcludedByPlan: (modulo: string) =>
              sessionValue.subscription?.planRestrictions
                ?.blockedModules?.includes(modulo) === true
          }
        },
        { provide: OrganizationApiService, useValue: { branchContext: branchContextRequest } },
        { provide: TasksBadgeService, useValue: { actionable: () => badgeActionable, urgent: () => 0 } },
        {
          provide: BranchSelectionService,
          useValue: {
            prepareTenant,
            initialize: initializeBranch,
            clearSelection,
            headerValue,
            selected: () => 'ALL',
            select: jasmine.createSpy('select')
          }
        },
        { provide: ToastService, useValue: { error: toastError, info: toastInfo } },
        {
          provide: OperationalContextService,
          useValue: {
            load: contextLoad,
            context: () => (functionCode === 'GENERAL' ? null : {
              operationalDate: '2026-09-17', functionCode, cashierCode: functionCode === 'CASHIER' ? 'CJ-000027' : null,
              branch: { id: 'branch-1', name: 'Sucursal Principal' }, primaryBranch: { id: 'branch-1', name: 'Sucursal Principal' },
              viewingAllBranches: false, register: functionCode === 'CASHIER' ? { name: 'Caja 03', code: 'C03', branchName: 'Sucursal Principal' } : null, session: null
            }),
            functionCode: () => functionCode,
            functionLabel: () => ({ GENERAL: 'General', CASHIER: 'Cajero', CASH_OFFICER: 'Oficial de caja', BUSINESS_OFFICER: 'Oficial de negocios' })[functionCode]
          }
        },
        { provide: RecentItemsService, useValue: { visit, toggleFavorite, isFavorite: () => false, favorites: signal([]), recent: signal([]) } },
        /*
         * Rutas mínimas para poder navegar de verdad en las pruebas del menú:
         * la sección que se abre sale de la URL, no de un espía.
         */
        provideRouter([
          { path: 'inicio', children: [] },
          { path: 'clientes', children: [] },
          { path: 'cumplimiento/expedientes', children: [] },
          { path: 'clientes/:id', children: [] },
          { path: 'prestamos', children: [] },
          { path: 'caja', children: [] },
          { path: 'contabilidad', children: [] }
        ])
      ]
    })
      .overrideComponent(AppShellComponent, { set: { template: '' } })
      .compileComponents();
  });

  it('inicializa contexto de sucursal desde tenant autenticado', () => {
    const fixture = TestBed.createComponent(AppShellComponent);
    fixture.detectChanges();

    expect(prepareTenant).toHaveBeenCalledOnceWith('tenant-1');
    expect(branchContextRequest).toHaveBeenCalledTimes(1);
    expect(initializeBranch).toHaveBeenCalledOnceWith(branchContext, 'tenant-1');
    expect(fixture.componentInstance.branchContext).toEqual(branchContext);
  });

  it('filtra navegación por permisos y oculta suscripción fuera de SaaS', () => {
    const fixture = TestBed.createComponent(AppShellComponent);
    fixture.detectChanges();

    const groups = fixture.componentInstance.visibleNavGroups;
    const labels = groups.flatMap((group) => group.items.map((item) => item.label));

    // «Mis tareas» y el centro operativo comparten el permiso del panel:
    // quien ve el resumen ve también sus pendientes. «Acerca de» no pide
    // permiso: no enseña datos de la empresa y es donde está la versión que
    // hace falta para reportar un problema.
    expect(labels).toEqual([
      'Resumen', 'Mis tareas', 'Clientes', 'Centro operativo', 'Acerca de'
    ]);
    // Fuera de SaaS no hay nada que suscribir: el enlace llevaría a una
    // pantalla sin sentido.
    expect(labels).not.toContain('Suscripción');
  });

  /*
   * La suscripción enseña el plan, la tarjeta guardada y las facturas: es
   * dinero de la empresa. Que el enlace no salga en el menú no basta —la
   * dirección se puede escribir— pero el menú tampoco puede ofrecerlo.
   */
  it('sin permiso, la suscripción no se ofrece por ninguna vía', () => {
    sessionValue = {
      ...shellSession,
      permissions: ['dashboard.view', 'clients.view'],
      deployment: { subscriptionsEnabled: true }
    } as Session;
    const fixture = TestBed.createComponent(AppShellComponent);
    fixture.detectChanges();

    const labels = fixture.componentInstance.visibleNavGroups
      .flatMap((group) => group.items.map((item) => item.label));
    expect(labels).not.toContain('Suscripción');
    expect(fixture.componentInstance.canSeeSubscription).toBeFalse();
    // Y tampoco se le ofrece el enlace desde los avisos de solo consulta.
    expect(fixture.componentInstance.showPlanCard).toBeFalse();
  });

  /*
   * La tarjeta del plan ocupa sitio permanente en el menú. Solo se gana ese
   * sitio cuando hay algo que atender: una prueba que se acaba o una operación
   * detenida. «Tu plan está activo» no es una cosa que atender.
   */
  it('la tarjeta del plan solo aparece cuando hay algo que hacer', () => {
    sessionValue = {
      ...shellSession,
      deployment: { subscriptionsEnabled: true },
      subscription: { status: 'ACTIVE' }
    } as Session;
    let fixture = TestBed.createComponent(AppShellComponent);
    fixture.detectChanges();
    expect(fixture.componentInstance.showPlanCard).toBeFalse();

    // Prueba corriendo: cuenta los días, así que se enseña.
    sessionValue = {
      ...shellSession,
      deployment: { subscriptionsEnabled: true },
      subscription: { status: 'TRIALING' }
    } as Session;
    fixture = TestBed.createComponent(AppShellComponent);
    fixture.detectChanges();
    expect(fixture.componentInstance.showPlanCard).toBeTrue();

    // Operación detenida: hay que reactivarla.
    canWriteValue = false;
    sessionValue = {
      ...shellSession,
      deployment: { subscriptionsEnabled: true },
      subscription: { status: 'ACTIVE' }
    } as Session;
    fixture = TestBed.createComponent(AppShellComponent);
    fixture.detectChanges();
    expect(fixture.componentInstance.showPlanCard).toBeTrue();
  });

  it('fuera del modo SaaS no hay plan que enseñar', () => {
    sessionValue = {
      ...shellSession,
      deployment: { subscriptionsEnabled: false },
      subscription: { status: 'TRIALING' }
    } as Session;
    const fixture = TestBed.createComponent(AppShellComponent);
    fixture.detectChanges();
    expect(fixture.componentInstance.showPlanCard).toBeFalse();
    expect(fixture.componentInstance.canSeeSubscription).toBeFalse();
  });

  it('oculta Caja cuando la empresa opera sin módulo de caja', () => {
    sessionValue = {
      ...shellSession,
      permissions: [...shellSession.permissions, 'cash.view'],
      organization: { ...shellSession.organization, cashModuleEnabled: false }
    };
    const fixture = TestBed.createComponent(AppShellComponent);
    fixture.detectChanges();

    const labels = fixture.componentInstance.visibleNavGroups
      .flatMap((group) => group.items.map((item) => item.label));
    expect(labels).not.toContain('Caja');

    sessionValue = {
      ...sessionValue,
      organization: { ...sessionValue.organization, cashModuleEnabled: true }
    };
    expect(fixture.componentInstance.visibleNavGroups
      .flatMap((group) => group.items.map((item) => item.label)))
      .toContain('Caja');
    expect(fixture.componentInstance.visibleNavGroups
      .find((group) => group.label === 'CAJA Y BÓVEDA')?.items.map((item) => item.label))
      .toEqual(['Caja']);

    sessionValue = {
      ...sessionValue,
      permissions: [...sessionValue.permissions, 'cash.vault.manage', 'cash.registers.manage']
    };
    expect(fixture.componentInstance.visibleNavGroups
      .find((group) => group.label === 'CAJA Y BÓVEDA')?.items.map((item) => item.label))
      .toEqual(['Caja', 'Bóveda y efectivo', 'Administración']);
  });

  it('marca con candado los módulos que el período de prueba no incluye', () => {
    /*
     * El menú se recorta con lo que dice el backend, no con una lista
     * repetida en el frontend: si mañana un plan pago excluye un módulo,
     * llega por el mismo campo y esta pantalla ya lo respeta.
     */
    sessionValue = {
      ...shellSession,
      organization: { ...shellSession.organization, cashModuleEnabled: true },
      permissions: [
        ...shellSession.permissions,
        'accounting.view', 'payroll.view', 'employees.view',
        'collections.view', 'collection-goals.view', 'reports.view',
        'portfolio.segments.view', 'cash.view', 'loan-products.view'
      ],
      subscription: {
        planRestrictions: {
          active: true,
          blockedModules: [
            'accounting', 'payroll', 'employees',
            'collections', 'portfolio', 'cash'
          ],
          scope: 'PLAN',
          limits: {
            loans: 100, clients: 100, branches: null, users: 2, loanProducts: 3
          }
        }
      }
    } as unknown as Session;
    const fixture = TestBed.createComponent(AppShellComponent);
    fixture.detectChanges();

    const items = fixture.componentInstance.visibleNavGroups
      .flatMap((group) => group.items);
    for (const bloqueado of [
      'Configuración', 'Nómina', 'Empleados', 'Mora y cobranza', 'Metas de cobro',
      'Condonación de mora', 'Gestión de cartera', 'Caja'
    ]) {
      const entrada = items.find((item) => item.label === bloqueado);
      // Sigue en el menú: esconderlo dejaba sin saber qué falta por contratar.
      expect(entrada).withContext(bloqueado).toBeDefined();
      expect(entrada!.locked).withContext(bloqueado).toBeTrue();
    }
    expect(fixture.componentInstance.visibleNavGroups
      .find((group) => group.label === 'CONTABILIDAD')?.items.every((item) => item.locked)).toBeTrue();
    /*
     * El análisis de cartera NO se bloquea aunque la gestión sí: es un reporte,
     * y los reportes están en el núcleo desde el plan más barato.
     */
    for (const libre of [
      'Reportes', 'Clientes', 'Análisis de cartera', 'Productos de préstamo'
    ]) {
      const entrada = items.find((item) => item.label === libre);
      expect(entrada).withContext(libre).toBeDefined();
      expect(entrada!.locked).withContext(libre).toBeFalse();
    }
  });

  it('esos módulos quedan sin candado cuando la suscripción los incluye', () => {
    sessionValue = {
      ...shellSession,
      organization: { ...shellSession.organization, cashModuleEnabled: true },
      permissions: [
        ...shellSession.permissions,
        'accounting.view', 'payroll.view', 'employees.view', 'collections.view',
        'portfolio.segments.view', 'cash.view'
      ]
    } as unknown as Session;
    const fixture = TestBed.createComponent(AppShellComponent);
    fixture.detectChanges();

    const items = fixture.componentInstance.visibleNavGroups
      .flatMap((group) => group.items);
    for (const visible of [
      'Configuración', 'Nómina', 'Empleados', 'Mora y cobranza',
      'Gestión de cartera', 'Caja'
    ]) {
      const entrada = items.find((item) => item.label === visible);
      expect(entrada).withContext(visible).toBeDefined();
      expect(entrada!.locked).withContext(visible).toBeFalse();
    }
  });

  it('no deja encabezados de grupo sin nada debajo', () => {
    /*
     * Un título con la lista vacía hace pensar que falta algo o que la
     * pantalla se cargó a medias. Con estos permisos, «CAJA Y BÓVEDA»,
     * «CONTABILIDAD» y «PERSONAL» no deben aparecer siquiera.
     */
    const fixture = TestBed.createComponent(AppShellComponent);
    fixture.detectChanges();

    const groups = fixture.componentInstance.visibleNavGroups;
    for (const group of groups) {
      expect(group.items.length).toBeGreaterThan(0);
    }
    const titles = groups.map((group) => group.label);
    expect(titles).not.toContain('CAJA Y BÓVEDA');
    expect(titles).not.toContain('CONTABILIDAD');
    expect(titles).not.toContain('PERSONAL');
    /*
     * «CONFIGURACIÓN» sí queda, con «Acerca de» dentro. Es deliberado: esa
     * pantalla no enseña ningún dato de la empresa y es donde está la versión,
     * que es lo primero que se pide al reportar un problema. Un grupo con un
     * elemento no es un grupo vacío.
     */
    const configuracion = groups.find((group) => group.label === 'CONFIGURACIÓN');
    expect(configuracion?.items.map((item) => item.label)).toEqual(['Acerca de']);
  });

  it('agrupa la cartera separada de la administración', () => {
    /*
     * Antes «Operación» reunía quince entradas: el cobro del día, la
     * contabilidad, la nómina y los reportes en la misma lista. Con quince
     * opciones seguidas no hay jerarquía que leer.
     */
    const fixture = TestBed.createComponent(AppShellComponent);
    fixture.detectChanges();

    const definitions = fixture.componentInstance.navGroups;
    const groupOf = (label: string) => definitions
      .find((group) => group.items.some((item) => item.label === label))?.label;

    expect(groupOf('Clientes')).toBe('CLIENTES Y CUENTAS');
    expect(groupOf('Cuentas de clientes')).toBe('CLIENTES Y CUENTAS');
    expect(groupOf('Préstamos')).toBe('CRÉDITOS');
    expect(groupOf('Pagos')).toBe('CRÉDITOS');
    expect(groupOf('Configuración')).toBe('CONTABILIDAD');
    const accounting = definitions.find((group) => group.label === 'CONTABILIDAD')!;
    expect(accounting.items.map((item) => item.label))
      .toEqual(['Configuración', 'Registros', 'Consultas', 'Control y cierre']);
    expect(accounting.items.map((item) => item.query?.['grupo']))
      .toEqual(['configuracion', 'registros', 'consultas', 'control']);
    expect(definitions.find((group) => group.label === 'CAJA Y BÓVEDA')?.items
      .map((item) => item.label)).toEqual(['Caja', 'Bóveda y efectivo', 'Administración']);
    expect(definitions.some((group) => group.label === 'FINANZAS')).toBeFalse();
    expect(groupOf('Reportes')).toBe('ANÁLISIS');
    expect(groupOf('Nómina')).toBe('PERSONAL');
    // El centro operativo vigila trabajos y alertas: no atiende clientes.
    expect(groupOf('Centro operativo')).toBe('ADMINISTRACIÓN');
    expect(groupOf('Sucursales')).toBe('CONFIGURACIÓN');
    expect(groupOf('Configuración de cuentas')).toBe('CONFIGURACIÓN');
    expect(groupOf('Productos de préstamo')).toBe('CONFIGURACIÓN');
    // Ningún grupo repite icono: en una lista larga, dos entradas con el
    // mismo símbolo se confunden a simple vista.
    const icons = definitions.flatMap((group) => group.items.map((item) => item.icon));
    expect(new Set(icons).size).toBe(icons.length);
  });

  it('cambia de sucursal sin recargar la página y remonta la vista', () => {
    const select = jasmine.createSpy('select');
    let selected = 'ALL';
    TestBed.overrideProvider(BranchSelectionService, {
      useValue: {
        prepareTenant,
        initialize: initializeBranch,
        clearSelection,
        headerValue,
        selected: () => selected,
        select
      }
    });
    const fixture = TestBed.createComponent(AppShellComponent);
    fixture.detectChanges();
    const remount = spyOn(
      fixture.componentInstance as unknown as { remountRoutedView: () => void },
      'remountRoutedView'
    );

    const event = {
      target: { value: 'branch-main' }
    } as unknown as Event;
    fixture.componentInstance.changeBranch(event);

    expect(select).toHaveBeenCalledOnceWith('branch-main');
    expect(remount).toHaveBeenCalledTimes(1);
    // Si alguien vuelve a recargar el navegador, esta prueba lo detecta.
    expect(AppShellComponent.prototype.changeBranch.toString())
      .not.toContain('reload');
    expect(fixture.componentInstance.routedViewVisible).toBeTrue();

    // Elegir la misma sucursal no vuelve a pedir nada.
    selected = 'branch-main';
    fixture.componentInstance.changeBranch(event);
    expect(select).toHaveBeenCalledTimes(1);
  });

  it('limpia selección obsoleta y reintenta una vez ante 403', () => {
    headerValue.and.returnValue('branch-old');
    branchContextRequest.and.returnValues(
      throwError(() => ({ status: 403 })),
      of(branchContext)
    );
    const fixture = TestBed.createComponent(AppShellComponent);
    fixture.detectChanges();

    expect(clearSelection).toHaveBeenCalledTimes(1);
    expect(branchContextRequest).toHaveBeenCalledTimes(2);
    expect(initializeBranch).toHaveBeenCalledOnceWith(branchContext, 'tenant-1');
    expect(toastError).not.toHaveBeenCalled();
  });
  /*
   * Secciones plegables del menú. Con siete grupos y más de treinta enlaces,
   * el menú solo es legible si arranca cerrado y mantiene una sola sección
   * abierta a la vez.
   */
  describe('secciones plegables', () => {
    beforeEach(() => {
      /*
       * Con el módulo de Caja encendido, para que «CAJA Y BÓVEDA» tenga enlaces
       * visibles: un grupo sin nada debajo no aparece en el menú y no serviría
       * para comprobar que solo hay una sección abierta.
       */
      sessionValue = {
        ...shellSession,
        organization: { ...shellSession.organization, cashModuleEnabled: true },
        permissions: ['dashboard.view', 'clients.view', 'loans.view', 'cash.view']
      } as Session;
    });

    it('arranca con todas las secciones cerradas', () => {
      const fixture = TestBed.createComponent(AppShellComponent);
      fixture.detectChanges();
      const shell = fixture.componentInstance;

      for (const group of shell.visibleNavGroups) {
        // El grupo de arranque no lleva título y siempre se ve.
        expect(shell.isGroupOpen(group.label)).toBe(group.label === '');
      }
    });

    it('abrir una sección cierra la que estaba abierta', () => {
      const fixture = TestBed.createComponent(AppShellComponent);
      fixture.detectChanges();
      const shell = fixture.componentInstance;

      shell.toggleGroup('CRÉDITOS');
      expect(shell.isGroupOpen('CRÉDITOS')).toBe(true);

      shell.toggleGroup('CAJA Y BÓVEDA');
      expect(shell.isGroupOpen('CAJA Y BÓVEDA')).toBe(true);
      expect(shell.isGroupOpen('CRÉDITOS')).toBe(false);

      // Y nunca hay dos abiertas, sea cual sea el recorrido.
      const abiertas = shell.visibleNavGroups
        .filter((grupo) => grupo.label && shell.isGroupOpen(grupo.label));
      expect(abiertas.length).toBe(1);
    });

    it('pulsar la sección abierta la cierra y deja el menú sin ninguna', () => {
      const fixture = TestBed.createComponent(AppShellComponent);
      fixture.detectChanges();
      const shell = fixture.componentInstance;

      shell.toggleGroup('CRÉDITOS');
      shell.toggleGroup('CRÉDITOS');

      expect(shell.isGroupOpen('CRÉDITOS')).toBe(false);
    });

    it('no recuerda la sección abierta entre recargas', () => {
      /*
       * Refrescar la página tiene que devolver el menú a su estado natural,
       * todo cerrado. Se recordaba, y una sección abierta reaparecía sin que
       * nadie la hubiera pedido esa vez.
       */
      const primera = TestBed.createComponent(AppShellComponent);
      primera.detectChanges();
      primera.componentInstance.toggleGroup('CRÉDITOS');
      expect(primera.componentInstance.isGroupOpen('CRÉDITOS')).toBe(true);
      primera.destroy();

      const segunda = TestBed.createComponent(AppShellComponent);
      segunda.detectChanges();
      expect(segunda.componentInstance.isGroupOpen('CRÉDITOS')).toBe(false);
      expect(localStorage.getItem('algocredito.nav.open')).toBeNull();
    });

    it('el grupo de arranque no se pliega', () => {
      /*
       * Resumen, Mis tareas y Documentos no tienen encabezado: son el punto
       * de partida, no una categoría. Sin título no hay nada que pulsar y
       * quedarían inalcanzables si se pudieran cerrar.
       */
      const fixture = TestBed.createComponent(AppShellComponent);
      fixture.detectChanges();
      const shell = fixture.componentInstance;

      shell.toggleGroup('');
      expect(shell.isGroupOpen('')).toBe(true);
    });

    it('dice cuántos enlaces esconde una sección cerrada', () => {
      const fixture = TestBed.createComponent(AppShellComponent);
      fixture.detectChanges();
      const shell = fixture.componentInstance;
      const cartera = shell.visibleNavGroups.find((grupo) => grupo.label === 'CRÉDITOS')!;

      expect(shell.hiddenCount(cartera)).toBe(cartera.items.length);
      shell.toggleGroup('CRÉDITOS');
      expect(shell.hiddenCount(cartera)).toBe(0);
    });

    it('señala la sección de la pantalla abierta sin desplegarla', async () => {
      const fixture = TestBed.createComponent(AppShellComponent);
      fixture.detectChanges();
      const shell = fixture.componentInstance;
      const cartera = shell.visibleNavGroups.find((grupo) => grupo.label === 'CRÉDITOS')!;
      const caja = shell.visibleNavGroups.find((grupo) => grupo.label === 'CAJA Y BÓVEDA')!;

      const router = TestBed.inject(Router);
      await router.navigateByUrl('/prestamos');
      fixture.detectChanges();

      // Se marca dónde estás, pero el menú sigue cerrado: abrir es decisión
      // de quien lo usa.
      expect(shell.hasActiveItem(cartera)).toBe(true);
      expect(shell.hasActiveItem(caja)).toBe(false);
      expect(shell.isGroupOpen('CRÉDITOS')).toBe(false);
    });

    it('marca un único grupo contable y conserva enlaces directos anteriores', async () => {
      sessionValue = { ...shellSession,
        permissions: [...shellSession.permissions, 'accounting.view'] } as Session;
      const fixture = TestBed.createComponent(AppShellComponent);
      fixture.detectChanges();
      const shell = fixture.componentInstance;
      const router = TestBed.inject(Router);
      await router.navigateByUrl('/contabilidad?tab=ESTADOS');
      fixture.detectChanges();

      const accounting = shell.visibleNavGroups.find((group) => group.label === 'CONTABILIDAD')!;
      expect(accounting.items.length).toBe(4);
      expect(accounting.items.filter((item) => shell.isItemActive(item)).map((item) => item.label))
        .toEqual(['Consultas']);
      expect(visit).toHaveBeenCalledWith(jasmine.objectContaining({
        id: '/contabilidad?grupo=consultas', label: 'Consultas'
      }));
      shell.toggleGroup('CONTABILIDAD');
      expect(shell.isGroupOpen('CONTABILIDAD')).toBeTrue();
      await router.navigateByUrl('/contabilidad?tab=FISCAL');
      expect(accounting.items.filter((item) => shell.isItemActive(item)).map((item) => item.label))
        .toEqual(['Control y cierre']);
    });

    it('en Revisión de cumplimiento no marca también Clientes; la ficha sí marca Clientes', async () => {
      sessionValue = { ...shellSession,
        permissions: [...shellSession.permissions, 'clients.view', 'clients.compliance.view'] } as Session;
      const fixture = TestBed.createComponent(AppShellComponent);
      fixture.detectChanges();
      const shell = fixture.componentInstance;
      const router = TestBed.inject(Router);
      const items = shell.visibleNavGroups.flatMap((group) => group.items);
      const active = () => items.filter((item) => shell.isItemActive(item)).map((item) => item.label);

      await router.navigateByUrl('/cumplimiento/expedientes');
      expect(active()).toEqual(['Expedientes KYC']);
      await router.navigateByUrl('/clientes/3f2504e0-4f89-41d3-9a0c-0305e82c3301');
      expect(active()).toEqual(['Clientes']);
      await router.navigateByUrl('/clientes');
      expect(active()).toEqual(['Clientes']);
    });
  });

  it('el contador de Mis tareas viene del servicio de tareas, no de las notificaciones', () => {
    // La plantilla se vacía en estas pruebas; se comprueba la fuente del
    // dato: el contador que pinta el menú es el de tareas que piden acción.
    badgeActionable = 4;
    const fixture = TestBed.createComponent(AppShellComponent);
    fixture.detectChanges();
    expect(fixture.componentInstance.tasksBadge.actionable()).toBe(4);
    const item = fixture.componentInstance.visibleNavGroups
      .flatMap((group) => group.items)
      .find((entry) => entry.path === '/mis-tareas');
    expect(item?.label).toBe('Mis tareas');
  });

  it('un cajero ve primero su menú del día, filtrado por permisos, y el contexto compacto', () => {
    functionCode = 'CASHIER';
    sessionValue = { ...shellSession, organization: { ...shellSession.organization, cashModuleEnabled: true }, permissions: ['dashboard.view', 'cash.view', 'clients.view', 'payments.view'] } as Session;
    const fixture = TestBed.createComponent(AppShellComponent);
    fixture.detectChanges();
    const groups = fixture.componentInstance.visibleNavGroups;
    expect(groups[0].label).toBe('MI TRABAJO');
    expect(groups[0].pinned).toBeTrue();
    // Sin payments.create no hay «Cobros»; el resto del menú del cajero sí.
    expect(groups[0].items.map((item) => item.label)).toEqual(['Inicio', 'Caja', 'Clientes', 'Recibos', 'Mis tareas']);
    // Lo que ya está en «Mi trabajo» no se repite en el grupo de partida.
    const rest = groups.slice(1).flatMap((group) => group.items.map((item) => item.label));
    expect(rest).not.toContain('Resumen');
    expect(rest).not.toContain('Mis tareas');
    expect(rest).toContain('Caja');
    expect(fixture.componentInstance.contextParts).toEqual([
      { label: 'Sucursal', value: 'Sucursal Principal' },
      { label: 'Fecha operativa', value: jasmine.stringMatching(/17/) },
      { label: 'Caja', value: 'Caja 03' },
      { label: 'Cajero', value: 'CJ-000027' },
      { label: 'Función', value: 'Cajero' }
    ]);
  });

  it('un oficial de caja y un oficial de negocios ven cada uno su menú; General ve el completo', () => {
    functionCode = 'CASH_OFFICER';
    sessionValue = { ...shellSession, organization: { ...shellSession.organization, cashModuleEnabled: true }, permissions: ['dashboard.view', 'cash.view', 'cash.sessions.review'] } as Session;
    let fixture = TestBed.createComponent(AppShellComponent);
    fixture.detectChanges();
    expect(fixture.componentInstance.visibleNavGroups[0].items.map((item) => item.label))
      .toEqual(['Inicio', 'Cajas', 'Bóveda', 'Traspasos', 'Aprobaciones', 'Cierres', 'Mis tareas']);

    functionCode = 'BUSINESS_OFFICER';
    sessionValue = { ...shellSession, permissions: ['dashboard.view', 'clients.view', 'loans.view'] } as Session;
    fixture = TestBed.createComponent(AppShellComponent);
    fixture.detectChanges();
    // Sin collections.view no hay Cartera ni Promesas.
    expect(fixture.componentInstance.visibleNavGroups[0].items.map((item) => item.label))
      .toEqual(['Inicio', 'Mis clientes', 'Préstamos', 'Mis tareas']);

    functionCode = 'GENERAL';
    sessionValue = shellSession;
    fixture = TestBed.createComponent(AppShellComponent);
    fixture.detectChanges();
    expect(fixture.componentInstance.visibleNavGroups[0].label).toBe('');
    expect(fixture.componentInstance.workGroup).toBeNull();
  });

  it('cambiar de sucursal lo dice con nombres y vuelve a pedir el contexto', () => {
    const fixture = TestBed.createComponent(AppShellComponent);
    fixture.detectChanges();
    fixture.componentInstance.branchContext = {
      ...branchContext,
      branches: [...branchContext.branches, { id: 'branch-2', code: 'NORTE', name: 'Sucursal Norte', isMain: false, currency: 'DOP', isPrimary: false }]
    } as never;
    contextLoad.calls.reset();
    fixture.componentInstance.changeBranch({ target: { value: 'branch-2' } } as unknown as Event);
    expect(toastInfo).toHaveBeenCalledOnceWith('Cambiaste de Todas las sucursales a Sucursal Norte.');
    expect(contextLoad).toHaveBeenCalledTimes(1);
    // La vista de la ruta se vuelve a montar: nada de la sucursal anterior queda sin consultar.
    expect(fixture.componentInstance.routedViewVisible).toBeTrue();
  });

  it('los enlaces con consulta se activan solo en su sección y las pantallas quedan en recientes', async () => {
    functionCode = 'CASH_OFFICER';
    sessionValue = { ...shellSession, organization: { ...shellSession.organization, cashModuleEnabled: true }, permissions: ['dashboard.view', 'cash.view', 'cash.vault.manage'] } as Session;
    const fixture = TestBed.createComponent(AppShellComponent);
    fixture.detectChanges();
    const router = TestBed.inject(Router);
    await router.navigateByUrl('/caja?vista=cash');
    fixture.detectChanges();
    const items = fixture.componentInstance.visibleNavGroups[0].items;
    const active = items.filter((item) => fixture.componentInstance.isItemActive(item)).map((item) => item.label);
    expect(active).toEqual(['Bóveda']);
    const cashGroup = fixture.componentInstance.visibleNavGroups
      .find((group) => group.label === 'CAJA Y BÓVEDA')!;
    expect(cashGroup.items.filter((item) => fixture.componentInstance.isItemActive(item)).map((item) => item.label))
      .toEqual(['Bóveda y efectivo']);
    expect(visit).toHaveBeenCalledWith(jasmine.objectContaining({ kind: 'SCREEN', id: '/caja?vista=cash', label: 'Bóveda' }));
    fixture.componentInstance.toggleFavoriteScreen(new Event('click'), items[1]);
    expect(toggleFavorite).toHaveBeenCalledWith(jasmine.objectContaining({ kind: 'SCREEN', route: '/caja', label: 'Cajas' }));
  });
  it('configuración de cuentas requiere consulta y algún permiso administrativo',()=>{
    sessionValue={...shellSession,permissions:['accounts.view']};
    const f=TestBed.createComponent(AppShellComponent);f.detectChanges();
    const visible=()=>f.componentInstance.visibleNavGroups.flatMap(g=>g.items).some(i=>i.path==='/configuracion/cuentas');
    expect(visible()).toBeFalse();
    sessionValue={...shellSession,permissions:['accounts.view','accounts.autodebit.configure']};expect(visible()).toBeTrue();
    sessionValue={...shellSession,permissions:['organization.manage']};expect(visible()).toBeFalse();
  });

  it('explica la excepción de salida en Cuentas sin prometer cambios en otros módulos',async()=>{
    canWriteValue=false;sessionValue={...shellSession,deployment:{subscriptionsEnabled:true}} as Session;
    const fixture=TestBed.createComponent(AppShellComponent);fixture.detectChanges();
    const router=TestBed.inject(Router);router.resetConfig([...router.config,{path:'cuentas/:id',children:[]}]);
    await router.navigateByUrl('/cuentas/cuenta-sintetica');fixture.detectChanges();
    expect(fixture.componentInstance.showingAccountExitPolicy).toBeTrue();
    await router.navigateByUrl('/prestamos');fixture.detectChanges();
    expect(fixture.componentInstance.showingAccountExitPolicy).toBeFalse();
  });

});
