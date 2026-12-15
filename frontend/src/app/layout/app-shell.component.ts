import { AccessibleTablesDirective } from '../shared/ui/accessible-tables.directive';
import { SensitiveBrowserStateService } from '../core/sensitive-browser-state.service';
import { OnboardingBannerComponent } from '../features/onboarding/components/onboarding-banner.component';
import { OperationalContextService } from '../core/operational-context.service';
import { RecentItemsService } from '../shared/services/recent-items.service';
import { WORK_GROUP_LABEL, WORK_NAVIGATION, branchChangeMessage, workItemMatches, type WorkNavItem } from './work-navigation';
import { TasksBadgeService } from '../features/operations/application/tasks-badge.service';
import { ACCOUNTING_GROUPS, accountingGroupForTab } from '../features/accounting/domain/accounting-navigation';
import { CASH_GROUPS, cashGroupForSection } from '../features/cash/domain/cash-navigation';
import { ChangeDetectorRef, Component, inject, OnInit, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import type { LucideIconInput } from '@lucide/angular';
import {
  NavigationEnd, Router, RouterLink, RouterOutlet
} from '@angular/router';
import { filter } from 'rxjs';
import {
  LucideLayoutDashboard as LayoutDashboard, LucideUsers as Users, LucideLandmark as Landmark, LucideWallet as Wallet,
  LucideHandCoins as HandCoins, LucideUserRoundCog as UserRoundCog,
  LucideReceiptText as ReceiptText, LucideUsersRound as UsersRound,
  LucideLayers as Layers, LucideTarget as Target,
  LucideFileBarChart as FileBarChart,
  LucideFolderOpen as FolderOpen, LucideStore as Store,
  LucidePackage as Package, LucideBadgeDollarSign as BadgeDollarSign,
  LucideInfo as Info,
  LucideMenu as Menu, LucideWalletCards as WalletCards,
  LucideX as X, LucideBell as Bell,
  LucideRadar as Radar, LucideFingerprint as Fingerprint, LucideShieldCheck as ShieldCheck, LucideShieldAlert as ShieldAlert, LucideHistory as History,
  LucideBuilding2 as Building2, LucideUserRound as UserRound,
  LucideClock3 as Clock3, LucidePhoneCall as PhoneCall,
  LucideChartNoAxesCombined as ChartNoAxesCombined,
  LucideMapPinned as MapPinned,
  LucideRocket as Rocket,
  LucideListChecks as ListChecks, LucideHash as Hash,
  LucideActivity as Activity, LucideCalendarCheck as CalendarCheck, LucideContactRound as ContactRound,
  LucideBuilding as Building, LucideFileLock as FileLock, LucideSearchCheck as SearchCheck,
  LucideFileCheck2 as FileCheck2,
  LucideLock as Lock,
  LucideBadgePercent as BadgePercent,
  LucideSun as Sun, LucideStar as Star, LucideCalendarDays as CalendarDays,
  LucideMoon as Moon,
  LucideChevronDown as ChevronDown
} from '@lucide/angular';
import { BrandService } from '../core/brand.service';
import { ThemeService } from '../core/theme.service';
import { SessionService } from '../core/session.service';
import { MODULO_POR_RUTA, NOMBRE_MODULO, moduloDeRuta } from '../core/plan-modules';
import { IconComponent } from '../shared/ui/icon.component';
import { ToastOutletComponent } from '../shared/ui/toast-outlet.component';
import { ToastService } from '../core/toast.service';
import { ConfirmationOutletComponent } from '../shared/ui/confirmation-outlet.component';
import { BranchSelectionService } from '../core/branch-selection.service';
import type { BranchContextResponse } from '../features/organization/models/organization.models';
import { OrganizationApiService } from '../features/organization/data-access/organization-api.service';
import { GlobalSearchComponent } from '../features/search/components/global-search.component';
import { NotificationBellComponent } from '../features/notifications/components/notification-bell.component';
import { UndoBarComponent } from '../shared/ui/undo-bar.component';
import { QuickAccessMenuComponent } from '../shared/ui/quick-access-menu.component';
import { AccountMenuComponent } from '../features/auth/components/account-menu.component';
import { initials as personInitials } from '../shared/utils/person';
import { apiErrorMessage } from '../shared/utils/ui-error';

@Component({
  standalone: true,
  imports: [AccessibleTablesDirective, OnboardingBannerComponent, CommonModule, RouterOutlet, RouterLink, IconComponent, ToastOutletComponent, ConfirmationOutletComponent, GlobalSearchComponent, NotificationBellComponent, AccountMenuComponent, QuickAccessMenuComponent, UndoBarComponent],
  templateUrl: './app-shell.component.html',
  styleUrl: './app-shell.component.scss'
})
export class AppShellComponent implements OnInit {
  /** El nombre visible sale del servidor: ver BrandService. */
  readonly appName = inject(BrandService).appName;
  readonly sensitiveState = inject(SensitiveBrowserStateService);
  readonly session = inject(SessionService);
  readonly tasksBadge = inject(TasksBadgeService);
  readonly operational = inject(OperationalContextService);
  private readonly recents = inject(RecentItemsService);
  private readonly organizationApi = inject(OrganizationApiService);
  private readonly toast = inject(ToastService);
  readonly theme = inject(ThemeService);
  private readonly cdr = inject(ChangeDetectorRef);
  readonly icons = {
    Landmark, Menu, X, Bell, ReceiptText, FileBarChart,
    ShieldCheck, Building2, UserRound, Clock3, MapPinned, Lock, Sun, Moon, ChevronDown, Star, CalendarDays, Store
  };
  /*
   * La navegación agrupada por lo que hace la persona, no por dónde vive
   * la pantalla.
   *
   * Antes «Operación» tenía quince entradas y las otras dos secciones
   * cuatro y ocho: era un cajón de sastre donde convivían el cobro del día,
   * la contabilidad, la nómina y los reportes. Con quince opciones seguidas
   * no hay jerarquía que leer, solo una lista que se recorre entera.
   *
   * Los grupos siguen el recorrido de un día de trabajo: primero dónde
   * estoy, luego la cartera, el dinero, el análisis, el personal, y al final
   * lo que se toca de vez en cuando.
   */
  readonly navGroups: ReadonlyArray<{
    label: string;
    items: ReadonlyArray<{
      /*
       * `permission` es opcional: casi todo el menú se filtra por permiso,
       * pero «Acerca de» no enseña ni un dato de la empresa y tiene que estar
       * al alcance de cualquiera que necesite reportar un problema.
       */
      label: string; path: string; query?: Record<string, string>;
      icon: LucideIconInput; permission?: string;
      /**
       * Permisos alternativos. El centro de documentos junta siete orígenes,
       * cada uno con el suyo, y basta con tener alguno: quien solo pueda ver
       * recibos entra y ve recibos. Sin esto el enlace se le ocultaría a
       * gente que sí tiene documentos que consultar.
       */
      anyPermission?: readonly string[];
    }>;
  }> = [
    {
      /*
       * Sin título: son el punto de partida, no una categoría. Ponerles
       * encabezado obligaría a leer una palabra antes de llegar a lo
       * primero que todo el mundo abre.
       */
      label: '',
      items: [
        { label: 'Resumen', path: '/inicio', icon: LayoutDashboard, permission: 'dashboard.view' },
        { label: 'Mis tareas', path: '/mis-tareas', icon: ListChecks, permission: 'dashboard.view' },
        {
          label: 'Documentos', path: '/documentos', icon: FolderOpen,
          permission: 'loans.contracts.view',
          anyPermission: [
            'loans.contracts.view', 'payments.view', 'clients.documents.view',
            'guarantees.view', 'employees.documents.view', 'payroll.view'
          ]
        }
      ]
    },
    {
      label: 'CLIENTES Y CUENTAS',
      items: [
        { label: 'Clientes', path: '/clientes', icon: Users, permission: 'clients.view' },
        { label: 'Cuentas de clientes', path: '/cuentas', icon: Wallet, permission: 'accounts.view' }
      ]
    },
    {
      label: 'CUMPLIMIENTO',
      items: [
        { label: 'Perfil y políticas', path: '/cumplimiento', icon: ShieldAlert, permission: 'compliance.view' },
        { label: 'Programa anual', path: '/cumplimiento/programa-anual', icon: CalendarCheck, permission: 'compliance.view' },
        { label: 'Expedientes KYC', path: '/cumplimiento/expedientes', icon: ContactRound, permission: 'clients.compliance.view' },
        { label: 'KYB de empresas', path: '/cumplimiento/kyb', icon: Building, permission: 'clients.compliance.view' },
        { label: 'Reportes regulatorios', path: '/cumplimiento/reportes-regulatorios', icon: FileLock, permission: 'compliance.reports.view' },
        { label: 'Alertas e investigaciones', path: '/cumplimiento/investigaciones', icon: Fingerprint, permission: 'compliance.investigations.view' },
        { label: 'Screening y PEP', path: '/cumplimiento/screening', icon: SearchCheck, permission: 'compliance.screening.view' },
        { label: 'Monitoreo transaccional', path: '/cumplimiento/monitoreo', icon: Radar, permission: 'compliance.view' }
      ]
    },
    {
      // Créditos y su seguimiento operativo.
      label: 'CRÉDITOS',
      items: [
        { label: 'Préstamos', path: '/prestamos', icon: Landmark, permission: 'loans.view' },
        { label: 'Pagos', path: '/pagos', icon: HandCoins, permission: 'payments.view' },
        { label: 'Mora y cobranza', path: '/cobranza', icon: PhoneCall, permission: 'collections.view' },
        { label: 'Condonación de mora', path: '/condonaciones', icon: BadgePercent, permission: 'collections.view' }
      ]
    },
    {
      label: 'CAJA Y BÓVEDA',
      items: CASH_GROUPS.map((group) => ({
        label: group.label, path: '/caja', query: { grupo: group.id },
        icon: group.icon, permission: 'cash.view'
      }))
    },
    {
      label: 'CONTABILIDAD',
      items: ACCOUNTING_GROUPS.map((group) => ({
        label: group.label, path: '/contabilidad', query: { grupo: group.id },
        icon: group.icon, permission: 'accounting.view'
      }))
    },
    {
      /*
       * Mirar la cartera, no operarla. Los tres primeros estaban dispersos
       * entre el cobro diario aunque ninguno se usa a diario.
       */
      label: 'ANÁLISIS',
      items: [
        { label: 'Análisis de cartera', path: '/analisis-cartera', icon: ChartNoAxesCombined, permission: 'reports.view' },
        { label: 'Gestión de cartera', path: '/gestion-cartera', icon: Layers, permission: 'portfolio.segments.view' },
        { label: 'Metas de cobro', path: '/metas-cobro', icon: Target, permission: 'collection-goals.view' },
        { label: 'Reportes', path: '/reportes', icon: FileBarChart, permission: 'reports.view' }
      ]
    },
    {
      // Quién trabaja aquí y cuánto cobra.
      label: 'PERSONAL',
      items: [
        { label: 'Empleados', path: '/empleados', icon: UserRoundCog, permission: 'employees.view' },
        { label: 'Nómina', path: '/nomina', icon: ReceiptText, permission: 'payroll.view' }
      ]
    },
    {
      /*
       * Quién entra y qué puede hacer. «Centro operativo» se muda aquí desde
       * Operación: vigila trabajos y alertas del sistema, no atiende
       * clientes.
       */
      label: 'ADMINISTRACIÓN',
      items: [
        { label: 'Usuarios', path: '/usuarios', icon: UsersRound, permission: 'team.view' },
        { label: 'Roles y permisos', path: '/roles', icon: ShieldCheck, permission: 'roles.view' },
        { label: 'Numeraciones y secuencias', path: '/administracion/numeraciones', icon: Hash, permission: 'organization.manage' },
        { label: 'Horarios de acceso', path: '/horarios-acceso', icon: Clock3, permission: 'team.view' },
        { label: 'Auditoría', path: '/auditoria', icon: History, permission: 'audit.view' },
        { label: 'Centro operativo', path: '/operaciones', icon: Activity, permission: 'dashboard.view' }
      ]
    },
    {
      // Lo que se ajusta una vez y se vuelve a tocar rara vez.
      label: 'CONFIGURACIÓN',
      items: [
        { label: 'Empresa y políticas', path: '/configuracion/empresa', icon: Building2, permission: 'organization.view' },
        { label: 'Sucursales', path: '/configuracion/sucursales', icon: Store, permission: 'branches.view' },
        { label: 'Configuración de cuentas', path: '/configuracion/cuentas', icon: WalletCards, anyPermission: ['accounts.products.manage', 'organization.manage', 'accounts.autodebit.configure', 'audit.view'] },
        { label: 'Productos de préstamo', path: '/productos-prestamo', icon: Package, permission: 'loan-products.view' },
        { label: 'Plantillas y documentos', path: '/configuracion/plantillas', icon: FileCheck2, permission: 'organization.view' },
        { label: 'Notificaciones y comunicaciones', path: '/configuracion/comunicaciones', icon: Bell, permission: 'notifications.view' },
        { label: 'Geolocalización', path: '/configuracion/geolocalizacion', icon: MapPinned, permission: 'geolocation.view' },
        { label: 'Puesta en marcha', path: '/puesta-en-marcha', icon: Rocket, permission: 'organization.view' },
        { label: 'Suscripción', path: '/suscripcion', icon: BadgeDollarSign, permission: 'subscription.view' },
        /*
         * Acerca de: cierra el menú de configuración. Sin permiso porque no
         * enseña datos de la empresa, y porque la versión es lo primero que
         * hace falta para reportar un problema, se tenga el rol que se tenga.
         */
        { label: 'Acerca de', path: '/configuracion/acerca-de', icon: Info }
      ]
    }
  ];

  mobileOpen = false;

  /**
   * La sección abierta del menú, o ninguna.
   *
   * El menú completo reúne varios grupos y más de treinta enlaces: con todo
   * desplegado hay que recorrer la lista entera para llegar a Configuración,
   * y en una pantalla de portátil ni siquiera cabe. Cerrado de partida se ve
   * el mapa del trabajo —Cartera, Caja y bóveda, Contabilidad, Análisis…— de un vistazo.
   *
   * Solo una abierta a la vez: abrir la siguiente cierra la anterior, así que
   * el menú nunca crece más de lo que mide la pantalla y no hay que ir
   * cerrando a mano lo que ya no se usa.
   *
   * No se recuerda entre recargas: al volver a entrar el menú está entero
   * cerrado, que es su estado natural. Se recordaba y resultaba que refrescar
   * la página dejaba una sección abierta que nadie había pedido esa vez.
   */
  private readonly openGroup = signal<string | null>(null);

  /**
   * El primer grupo no tiene título —Resumen, Mis tareas, Documentos— y
   * siempre se ve: es el punto de partida, no una categoría, y sin encabezado
   * no habría nada que pulsar para recuperarlo.
   */
  isGroupOpen(label: string): boolean {
    if (!label) return true;
    return this.openGroup() === label;
  }

  toggleGroup(label: string): void {
    if (!label) return;
    const opening = this.openGroup() !== label;
    this.openGroup.set(opening ? label : null);
  }

  /** Cuántos enlaces esconde una sección cerrada, para decirlo en el menú. */
  hiddenCount(group: { label: string; items: ReadonlyArray<unknown> }): number {
    return this.isGroupOpen(group.label) ? 0 : group.items.length;
  }

  /**
   * Si la pantalla abierta vive dentro de esta sección.
   *
   * Con el menú cerrado, el enlace activo queda escondido y nada dice dónde
   * estás. El encabezado lo señala con un punto, sin abrir nada: quien
   * quiera ver los enlaces pulsa; quien no, ya sabe en qué parte está.
   */
  hasActiveItem(group: { items: ReadonlyArray<{ path: string; query?: Record<string, string> }> }): boolean {
    return group.items.some((item) => this.isItemActive(item));
  }

  /** Quién puede abrir la pantalla de suscripción. */
  get canSeeSubscription(): boolean {
    return this.session.session()?.deployment?.subscriptionsEnabled === true
      && this.session.hasPermission('subscription.view');
  }

  /**
   * Cuándo vale la pena ocupar el menú con la tarjeta del plan.
   *
   * Solo si hay algo que atender: una prueba corriendo —que se acaba— o la
   * operación en solo consulta —que hay que reactivar—. Con el plan al día la
   * tarjeta no aportaba nada y competía con la navegación.
   */
  get showingAccountExitPolicy(): boolean {
    const path=(this.rutaActual()??'').split('?')[0]??'';
    return ['/cuentas','/configuracion/cuentas'].some(prefix=>path===prefix||path.startsWith(prefix+'/'));
  }

  get showPlanCard(): boolean {
    if (!this.canSeeSubscription) return false;
    return this.session.session()?.subscription?.status === 'TRIALING'
      || !this.session.canWrite();
  }

  readonly branchStore = inject(BranchSelectionService);
  branchContext: BranchContextResponse | null = null;
  /** Se apaga y enciende para recrear la vista al cambiar de sucursal. */
  routedViewVisible = true;
  private readonly router = inject(Router);
  /**
   * Se recalcula al navegar, no en cada ciclo de detección: la ruta solo
   * cambia al navegar, y `moduloDeRuta` haría trabajo por cada latido.
   */
  private rutaActual = signal(this.router.url);

  /**
   * El módulo bloqueado al que pertenece la pantalla abierta, si hay alguno.
   *
   * Devuelve también qué plan lo activa. Ese dato lo manda el backend en
   * `moduleUpgrades` porque el catálogo vive en la base de datos: si mañana
   * Emprendedor incluye cobranza, el aviso deja de nombrar Profesional sin que
   * nadie despliegue el frontend.
   */
  get lockedModule(): {
    key: string;
    label: string;
    requiredPlan: { code: string; name: string } | null;
  } | null {
    const modulo = moduloDeRuta(this.rutaActual());
    if (!modulo || !this.session.moduleExcludedByPlan(modulo)) return null;
    return {
      key: modulo,
      label: NOMBRE_MODULO[modulo] ?? modulo,
      requiredPlan:
        this.session.session()?.subscription?.moduleUpgrades?.[modulo] ?? null
    };
  }

  ngOnInit(): void {
    const tenantId = this.session.session()?.organization?.id;
    if (tenantId) {
      this.branchStore.prepareTenant(tenantId);
      this.loadBranchContext();
      this.operational.load();
    }
    this.router.events
      .pipe(filter((evento) => evento instanceof NavigationEnd))
      .subscribe((evento) => {
        this.rutaActual.set((evento as NavigationEnd).urlAfterRedirects);
        this.recordVisitedScreen();
        this.cdr.detectChanges();
      });
  }

  /**
   * Cambiar de sucursal no recarga la página. La selección vive en el
   * servicio y el interceptor ya envía la sucursal nueva en cada petición;
   * basta con volver a montar la vista de la ruta actual para que sus datos
   * se pidan otra vez con el alcance nuevo.
   *
   * Recargar el navegador reiniciaba la aplicación entera y obligaba a elegir
   * la sucursal por segunda vez.
   */
  changeBranch(event: Event): void {
    const branchId = (event.target as HTMLSelectElement).value;
    if (!branchId || branchId === this.branchStore.selected()) return;
    const previous = this.branchName(this.branchStore.selected());
    this.branchStore.select(branchId);
    /*
     * Se dice en voz alta y se vuelve a pedir todo: la vista de la ruta se
     * monta de nuevo y el contexto de la barra se recarga. Nada de la
     * sucursal anterior sobrevive en pantalla sin volver a consultarse.
     */
    this.toast.info(branchChangeMessage(previous, this.branchName(branchId) ?? 'la sucursal elegida'));
    this.operational.load();
    this.remountRoutedView();
  }

  /** Nombre de una sucursal del contexto, o «Todas las sucursales». */
  branchName(branchId: string | null): string | null {
    if (!branchId) return null;
    if (branchId === 'ALL') return 'Todas las sucursales';
    return this.branchContext?.branches.find((branch) => branch.id === branchId)?.name ?? null;
  }

  private remountRoutedView(): void {
    this.routedViewVisible = false;
    this.cdr.detectChanges();
    this.routedViewVisible = true;
    this.cdr.detectChanges();
  }

  private loadBranchContext(retryWithoutStoredSelection = true): void {
    const tenantId = this.session.session()?.organization?.id;
    if (!tenantId) return;
    this.organizationApi.branchContext().subscribe({
      next: (context) => {
        this.branchContext = context;
        this.branchStore.initialize(context, tenantId);
        this.cdr.detectChanges();
      },
      error: (error) => {
        if (
          retryWithoutStoredSelection
          && error.status === 403
          && this.branchStore.headerValue()
        ) {
          this.branchStore.clearSelection();
          this.loadBranchContext(false);
          return;
        }
        this.toast.error(
          apiErrorMessage(error, 'No pudimos cargar las sucursales autorizadas.')
        );
      }
    });
  }

  get initials(): string {
    return personInitials(this.session.session()?.user?.name ?? 'U');
  }

  get roleLabel(): string {
    return this.session.session()?.roleName ?? '';
  }

  get trialDaysRemaining(): number {
    const trialEndsAt = this.session.session()?.subscription?.trialEndsAt;
    if (!trialEndsAt) return 0;
    return Math.max(0, Math.ceil(
      (new Date(trialEndsAt).getTime() - Date.now()) / 86_400_000
    ));
  }

  /**
   * Los grupos que esta persona puede ver, ya sin los vacíos.
   *
   * Un encabezado sin nada debajo es peor que no estar: hace pensar que
   * falta algo o que la pantalla se cargó a medias. Quien no administra
   * roles no ve «ADMINISTRACIÓN» en absoluto.
   */
  get visibleNavGroups() {
    const work = this.workGroup;
    const workPaths = new Set(work?.items.map((item) => item.path + (item.query ? '?' : '')) ?? []);
    const groups = this.navGroups
      .map((group) => {
        const items = group.items
          .filter((item) => this.canSee(item))
          // Lo que ya está en «Mi trabajo» no se repite en el grupo de partida.
          .filter((item) => group.label !== '' || !workPaths.has(item.path))
          .map((item) => ({ ...item, locked: this.isLocked(item) }));
        return { label: group.label, pinned: false, items };
      })
      .filter((group) => group.items.length > 0);
    return work ? [work, ...groups] : groups;
  }

  /**
   * El menú del día según la función operativa. Fijo y siempre abierto:
   * es lo que se abre a cada rato. Los permisos lo filtran igual que al
   * resto: la función organiza, el permiso decide.
   */
  get workGroup(): {
    label: string; pinned: boolean;
    items: Array<WorkNavItem & { locked: boolean; anyPermission?: readonly string[] }>;
  } | null {
    const items = WORK_NAVIGATION[this.operational.functionCode()]
      .filter((item) => this.canSee(item))
      .map((item) => ({ ...item, locked: this.isLocked(item) }));
    if (!items.length) return null;
    return { label: WORK_GROUP_LABEL, pinned: true, items };
  }

  /** Enlace activo: ruta y, si la lleva, su consulta. */
  isItemActive(item: { path: string; query?: Record<string, string> }): boolean {
    if (item.path === '/contabilidad' && item.query?.['grupo']) {
      return this.accountingGroupFromUrl(this.rutaActual()) === item.query['grupo'];
    }
    if (item.path === '/caja' && item.query?.['grupo']) {
      return this.cashGroupFromUrl(this.rutaActual()) === item.query['grupo'];
    }
    const url = this.rutaActual();
    if (!workItemMatches(item, url)) return false;
    // Gana la ruta más específica: /clientes no se marca en /cumplimiento/expedientes.
    return !this.navGroups.some((group) => group.items.some((other) =>
      other.path.length > item.path.length && other.path.startsWith(item.path + '/') && workItemMatches(other, url)));
  }

  get reportCategoryForCurrentModule(): string | undefined {
    if (!this.session.hasPermission('reports.view')) return undefined;
    const path = this.rutaActual().split(/[?#]/, 1)[0];
    if (path === '/contabilidad' && this.accountingGroupFromUrl(this.rutaActual()) === 'registros'
      && new URL(this.rutaActual(), 'http://localhost').searchParams.get('tab') === 'OPERACIONES') {
      return 'RECONCILIATION';
    }
    const categories: Record<string, string> = {
      '/prestamos': 'LOANS',
      '/cobranza': 'COLLECTIONS',
      '/pagos': 'PAYMENTS',
      '/clientes': 'CLIENTS',
      '/cuentas': 'SAVINGS',
      '/inicio': 'OPERATIONS',
      '/conciliacion': 'RECONCILIATION',
      '/operaciones': 'OPERATIONS',
      '/contabilidad': 'OPERATIONS',
      '/caja': 'CASH',
      '/empleados': 'PAYROLL',
      '/nomina': 'PAYROLL'
    };
    return categories[path ?? ''];
  }

  private accountingGroupFromUrl(url: string): string | null {
    const parsed = new URL(url, 'http://localhost');
    if (parsed.pathname !== '/contabilidad') return null;
    const fromTab = accountingGroupForTab(parsed.searchParams.get('tab'));
    if (fromTab) return fromTab.id;
    const group = parsed.searchParams.get('grupo');
    return ACCOUNTING_GROUPS.find((entry) => entry.id === group)?.id ?? ACCOUNTING_GROUPS[0].id;
  }

  private cashGroupFromUrl(url: string): string | null {
    const parsed = new URL(url, 'http://localhost');
    if (parsed.pathname !== '/caja') return null;
    const fromSection = cashGroupForSection(parsed.searchParams.get('vista'));
    if (fromSection) return fromSection.id;
    const group = parsed.searchParams.get('grupo');
    return CASH_GROUPS.find((entry) => entry.id === group)?.id ?? CASH_GROUPS[0].id;
  }

  /** Clave de favorito de una pantalla: ruta con su consulta. */
  screenKey(item: { path: string; query?: Record<string, string> }): string {
    const query = item.query ? '?' + new URLSearchParams(item.query).toString() : '';
    return item.path + query;
  }

  isFavoriteScreen(item: { path: string; query?: Record<string, string> }): boolean {
    return this.recents.isFavorite('SCREEN', this.screenKey(item));
  }

  /** Fija o suelta una pantalla en los accesos rápidos de la barra superior. */
  toggleFavoriteScreen(event: Event, item: { label: string; path: string; query?: Record<string, string> }): void {
    event.preventDefault();
    event.stopPropagation();
    const key = this.screenKey(item);
    this.recents.toggleFavorite({ kind: 'SCREEN', id: key, label: item.label, route: key });
  }

  /** Las pantallas abiertas quedan en «Recientes» del acceso rápido. */
  private recordVisitedScreen(): void {
    const items = [
      ...(this.workGroup?.items ?? []),
      ...this.navGroups.flatMap((group) => group.items)
    ];
    const match = items.find((item) => this.isItemActive(item));
    if (!match) return;
    const key = this.screenKey(match);
    this.recents.visit({ kind: 'SCREEN', id: key, label: match.label, route: key });
  }

  /** Con varias sucursales, el selector vive dentro del mismo chip que la fecha operativa. */
  get hasBranchPicker(): boolean { return !!this.branchContext && this.branchContext.branches.length > 1; }

  /** Línea compacta de contexto para la barra: sucursal · fecha · caja · cajero. */
  /** Texto completo del contexto: el chip recorta los valores cuando falta ancho (2H-08). */
  get contextTitle(): string {
    return this.contextParts.map(part => `${part.label}: ${part.value}`).join(' · ');
  }

  get contextParts(): { label: string; value: string }[] {
    const context = this.operational.context();
    if (!context) return [];
    const parts: { label: string; value: string }[] = [];
    const branch = context.branch?.name ?? (context.viewingAllBranches ? 'Todas las sucursales' : context.primaryBranch?.name ?? '');
    if (branch) parts.push({ label: 'Sucursal', value: branch });
    parts.push({ label: 'Fecha operativa', value: this.operationalDateLabel(context.operationalDate) });
    if (context.register) parts.push({ label: 'Caja', value: context.register.name });
    if (context.cashierCode) parts.push({ label: 'Cajero', value: context.cashierCode });
    if (context.functionCode !== 'GENERAL') parts.push({ label: 'Función', value: this.operational.functionLabel() });
    return parts;
  }

  private operationalDateLabel(date: string): string {
    return new Date(`${date}T12:00:00`).toLocaleDateString('es-DO', { day: 'numeric', month: 'short', year: 'numeric' });
  }

  /**
   * Un módulo que el plan no incluye se ve, pero no se entra.
   *
   * Esconderlo dejaba a quien contrata sin saber qué se está perdiendo, y a
   * quien ya lo usaba pensando que la aplicación había perdido una pantalla.
   * Visible y con candado dice las dos cosas: existe, y hace falta un plan.
   */
  private isLocked(item: { path: string }): boolean {
    const modulo = MODULO_POR_RUTA[item.path];
    return Boolean(modulo && this.session.moduleExcludedByPlan(modulo));
  }

  private canSee(item: {
    path: string; query?: Record<string, string>; permission?: string; anyPermission?: readonly string[];
  }): boolean {
    const permitido = item.anyPermission
      ? item.anyPermission.some((permiso) => this.session.hasPermission(permiso))
      : !item.permission || this.session.hasPermission(item.permission);
    if (!permitido) return false;
    if (item.path === '/configuracion/cuentas' && !this.session.hasPermission('accounts.view')) return false;
    /*
     * La suscripción solo existe cuando el despliegue la usa. En una
     * instalación propia no hay nada que suscribir y el enlace llevaría a
     * una pantalla sin sentido.
     */
    if (item.path === '/administracion/numeraciones') return this.session.session()?.deployment?.deploymentMode === 'CLOUD';
    if (item.path === '/suscripcion') {
      return this.session.session()?.deployment?.subscriptionsEnabled === true;
    }
    if (item.path === '/caja') {
      if (!this.session.cashModuleEnabled()) return false;
      const group = item.query?.['grupo'];
      if (!group || group === 'caja') return true;
      const owner = this.session.session()?.isTenantOwner === true;
      const canWriteCash = this.session.canWriteModule('cash');
      if (group === 'boveda') {
        return canWriteCash && (owner || [
          'cash.vault.manage', 'cash.custody.open', 'cash.transfers.request', 'cash.transfers.approve'
        ].some((permission) => this.session.hasPermission(permission)));
      }
      if (group === 'administracion') {
        return this.session.hasPermission('cash.registers.manage')
          || (canWriteCash && (owner || [
            'cash.cashiers.manage', 'cash.officers.manage', 'cash.limits.manage', 'cash.limits.approve-exception'
          ].some((permission) => this.session.hasPermission(permission))));
      }
      return false;
    }
    /*
     * El módulo excluido del plan NO se filtra aquí: sale en el menú con
     * candado. Lo decide `isLocked`.
     */
    return true;
  }

}
