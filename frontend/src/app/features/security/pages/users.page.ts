import type { MembershipSnapshot } from '../components/role-memberships.component';
import { ListStateService, pickListState } from '../../../shared/services/list-state.service';
import { DraftStorageService } from '../../../shared/services/draft-storage.service';
import { FormDraftSession } from '../../../shared/services/form-draft';
import { UnsavedChangesService } from '../../../shared/services/unsaved-changes.service';
import { UnsavedChangesDirective } from '../../../shared/ui/unsaved-changes.directive';
import { DraftBannerComponent } from '../../../shared/ui/draft-banner.component';
import { ApiErrorComponent } from '../../../shared/ui/api-error.component';
import { AppDatePipe } from '../../../shared/format/format.pipes';
import { CommonModule } from '@angular/common';
import { REASON_MIN_LENGTH } from '../../../shared/utils/reason';
import { ChangeDetectorRef, Component, inject, OnDestroy, OnInit } from '@angular/core';
import { FormsModule, NgForm } from '@angular/forms';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { finalize, forkJoin, map, of, switchMap, tap, type Observable, type Subscription } from 'rxjs';
import type { TeamRosterPage } from '../data-access/security-api.service';
import { PaginationBarComponent } from '../../../shared/ui/pagination-bar.component';
import {
  LucideArrowRightLeft as ArrowRightLeft,
  LucideCircleAlert as CircleAlert,
  LucideCrown as Crown,
  LucideLayoutGrid as LayoutGrid,
  LucideRefreshCw as RefreshCw,
  LucideRows3 as Rows3,
  LucideSearch as Search,
  LucideSettings2 as Settings2,
  LucideTable2 as Table2,
  LucideKeyRound as KeyRound,
  LucideMonitorSmartphone as MonitorSmartphone,
  LucidePencil as Pencil,
  LucidePlus as Plus,
  LucideShieldCheck as ShieldCheck,
  LucideUserRound as UserRound,
  LucideX as X
} from '@lucide/angular';
import { ConfirmationService } from '../../../core/confirmation.service';
import { IconComponent } from '../../../shared/ui/icon.component';
import type { TeamColumns } from '../domain/users-page.columns';
import {
  TEAM_FILTERS,
  TEAM_LIST_VIEWS,
  TEAM_LIST_VIEW_STORAGE_KEY,
  readTeamListView,
  teamCountLabel,
  type TeamFilter,
  type TeamListView
} from '../domain/users-page.list';
import {
  RowActionsMenuComponent,
  type RowAction
} from '../../../shared/ui/row-actions-menu.component';
import { StatusBadgeComponent } from '../../../shared/ui/status-badge.component';
import { AccessibleDialogDirective } from '../../../shared/ui/accessible-dialog.directive';
import type {
  AccessSchedule,
  RoleDefinition,
  RolesResponse,
  TeamMember,
  TeamMemberCashierProfile,
  TeamMemberOfficerProfile,
  TeamMemberOperationalProfile,
  TeamMemberCashierAssignment,
  TeamMemberOfficerAssignment,
  BusinessOfficerCandidate,
  BusinessOfficerProfile,
  PortfolioTransferResult
} from '../models/security.models';
import type { Branch } from '../../organization/models/organization.models';
import { SessionService } from '../../../core/session.service';
import { OperationalContextService } from '../../../core/operational-context.service';
import { ToastService } from '../../../core/toast.service';
import { OrganizationApiService } from '../../organization/data-access/organization-api.service';
import { SecurityApiService } from '../data-access/security-api.service';
import { apiErrorMessage } from '../../../shared/utils/ui-error';
import type {
  TeamOperationalType,
  TeamCashierAssignmentForm,
  TeamOfficerAssignmentForm,
  TeamOperationalWithdrawalForm
} from '../domain/users-page.types';
import {
  createEmptyTeamMemberEditForm,
  createTeamMemberEditForm,
  createTeamMemberForm,
  createTeamCashierAssignmentForm,
  createTeamOfficerAssignmentForm,
  createTeamOperationalWithdrawalForm,
  createTemporaryPassword,
  DEFAULT_TEAM_PASSWORD_POLICY,
  passwordPolicyLabel,
  passwordPolicyPattern,
  type TeamPasswordPolicy
} from '../domain/users-page.factories';
import {
  newTeamMemberAccessDetail,
  teamMemberAccessDetail,
  teamMemberInitials
} from '../domain/users-page.labels';
import {
  activeTeamBranches,
  changeTeamPrimaryBranch,
  disableTeamMemberMfa,
  teamBranchSelection,
  teamBranchUpdatePayload,
  toggleTeamBranchSelection,
  updateTeamMemberPasswordRequirement
} from '../domain/users-page.mappers';
import {
  activeTeamSchedules,
  assignableTeamRoles,
  canEditTeamMember,
  canResetTeamMemberMfa,
  canResetTeamMemberPassword,
  isTeamOwner,
  teamTransferCandidates,
  cashierCodeError,
  normalizeCashierCode
} from '../domain/users-page.validators';
import {
  businessOfficerWithdrawalBlockers,
  memberCashPresentation,
  memberOperationalFunctions,
  memberPortfolioPresentation,
  memberPortfolioStatus,
  operationalFunctionLabel,
  OPERATIONAL_FUNCTION_LABELS,
  secondaryBranches,
  type TeamOperationalFunction
} from '../domain/users-page.operational';
import { PortfolioTransferDialogComponent } from '../components/portfolio-transfer-dialog.component';
import { TeamMemberProfileDialogComponent } from '../components/users-member-profile-dialog.component';
import { TeamMemberSessionsDialogComponent } from '../components/users-member-sessions-dialog.component';
import {
  TeamPasswordResetDialogComponent,
  type TeamPasswordResetResult
} from '../components/users-password-reset-dialog.component';
import { TeamMfaResetDialogComponent } from '../components/users-mfa-reset-dialog.component';

import { PageHeaderComponent } from '../../../shared/ui/page-header.component';

@Component({
  standalone: true,
  imports: [PaginationBarComponent, UnsavedChangesDirective, DraftBannerComponent, ApiErrorComponent, AppDatePipe, PageHeaderComponent,
    CommonModule,
    FormsModule,
    RouterLink,
    IconComponent,
    AccessibleDialogDirective,
    PortfolioTransferDialogComponent,
    TeamMemberProfileDialogComponent,
    StatusBadgeComponent,
    TeamMemberSessionsDialogComponent,
    TeamPasswordResetDialogComponent,
    TeamMfaResetDialogComponent,
    RowActionsMenuComponent
  ],
  templateUrl: './users.page.html',
  styleUrls: ['./users.page.scss', './users.page.modals.scss']
})
export class UsersPage implements OnInit, OnDestroy {
  private readonly organizationApi = inject(OrganizationApiService);
  private readonly securityApi = inject(SecurityApiService);
  private readonly route = inject(ActivatedRoute);
  private readonly confirmation = inject(ConfirmationService);
  readonly session = inject(SessionService);
  private readonly operationalContext = inject(OperationalContextService);
  private readonly toast = inject(ToastService);
  private readonly cdr = inject(ChangeDetectorRef);
  private roleAssignmentHandled = false;
  readonly icons = {
    ArrowRightLeft, Crown, KeyRound,
    MonitorSmartphone, Pencil, Plus, ShieldCheck, Settings2, UserRound, X,
    LayoutGrid, Table2, Rows3, Search, CircleAlert, RefreshCw
  };
  readonly listViews = TEAM_LIST_VIEWS;
  readonly viewIcons: Record<
    TeamListView, typeof LayoutGrid | typeof Table2 | typeof Rows3
  > = { CARDS: LayoutGrid, TABLE: Table2, COMPACT: Rows3 };
  readonly filters = TEAM_FILTERS;
  readonly operationalFunctions = (Object.keys(OPERATIONAL_FUNCTION_LABELS) as TeamOperationalFunction[]).map(value => ({value, label: OPERATIONAL_FUNCTION_LABELS[value]}));

  listView: TeamListView = 'TABLE';
  private readonly listState = inject(ListStateService);
  teamFilter: TeamFilter = '';
  teamSearch = '';
  /** Personas de la página vigente; búsqueda, filtro y orden los decide el servidor. */
  members: TeamMember[] = [];
  readonly pageSizes = [10, 25, 50, 100] as const;
  teamPage = 1;
  teamPageSize = 25;
  teamTotal = 0;
  teamCounts: TeamRosterPage['counts'] = { ALL: 0, ACTIVE: 0, INACTIVE: 0, PENDING_PASSWORD: 0 };
  /** Consulta de página en curso: la lista anterior se ve atenuada, no desaparece. */
  paging = false;
  private pageRequest?: Subscription;
  private pageVersion = 0;
  private searchTimer?: ReturnType<typeof setTimeout>;
  /** Candidatos a recibir la propiedad: se piden solo al abrir esa acción. */
  private transferPool: TeamMember[] = [];
  roles: RoleDefinition[] = [];
  schedules: AccessSchedule[] = [];
  loading = true;
  showForm = false;
  saving = false;
  editingMember: TeamMember | null = null;
  editingOperationalOnly = false;
  profileMember: TeamMember | null = null;
  profileOperationalLoading = false;
  profileOperationalError = '';
  profileCashierProfile: TeamMemberCashierProfile | null = null;
  profileOfficerProfile: TeamMemberOfficerProfile | null = null;
  updating = false;
  resettingMember: TeamMember | null = null;
  mfaResetMember: TeamMember | null = null;
  sessionMember: TeamMember | null = null;
  showTransfer = false;
  transferring = false;
  targetMembershipId = '';
  error = '';
  editError = '';
  transferError = '';
  loadError = '';
  model = createTeamMemberForm(this.assignableRoles);
  editModel = createEmptyTeamMemberEditForm();
  availableBranches: Branch[] = [];
  createBranchesLoading = false;
  createBranchesError = '';
  memberBranchIds: string[] = [];
  primaryMemberBranchId = '';
  private savedMemberBranchIds: string[] = [];
  private savedPrimaryMemberBranchId = '';
  branchAssignmentReason = '';
  memberBranchesLoading = false;
  memberBranchesError = '';

  // --- Perfil operativo (sección independiente de roles y permisos) ------
  operationalProfile: TeamMemberOperationalProfile | null = null;
  operationalTypeDraft: TeamOperationalType = 'GENERAL';
  cashierAssignmentDraft: TeamCashierAssignmentForm = createTeamCashierAssignmentForm();
  /** Asignaciones de sucursal ya retiradas, en orden de retiro. */
  memberBranchHistory: Array<{
    branchName: string;
    branchCode: string;
    isPrimary: boolean;
    revokedAt?: string;
  }> = [];
  /**
   * Código administrativo del cajero. Identifica a la persona; los números
   * de ingreso (CJ) y egreso (EG) son series de la empresa y se configuran
   * en Numeraciones y secuencias.
   */
  cashierCodeDraft = '';
  cashierCodeReason = '';
  cashierCodeError = '';
  savingCashierCode = false;
  officerAssignmentDraft: TeamOfficerAssignmentForm = createTeamOfficerAssignmentForm();
  operationalWithdrawalDraft: TeamOperationalWithdrawalForm =
    createTeamOperationalWithdrawalForm();
  loadingOperationalProfile = false;
  savingOperationalProfile = false;
  operationalProfileError = '';
  /**
   * Formulario de nombramiento visible.
   *
   * Empieza cerrado: nombrar Oficial de negocios es una decisión deliberada.
   * Mostrarlo siempre abierto hacía que un cajero pareciera tener un
   * nombramiento a medio rellenar.
   */
  showBusinessOfficerForm = false;

  /**
   * Si la persona recibe efectivo.
   *
   * Sumarle la cartera concentra cobro y responsabilidad del cliente en una
   * sola persona. No se prohíbe —una empresa de dos lo necesita— pero se
   * advierte antes de hacerlo.
   */
  get isCashierMember(): boolean {
    const type = this.operationalProfile?.operationalType
      ?? this.editingMember?.operationalType;
    return type === 'CASHIER';
  }

  // --- Oficial de negocios (eje independiente del de Caja) ----------------
  // Determina si el usuario puede recibir clientes y préstamos. Es
  // compatible con Cajero: una empresa pequeña necesita esa combinación.
  businessOfficerProfile: BusinessOfficerProfile | null = null;
  businessOfficerDraft = { reason: '', effectiveFrom: '', effectiveUntil: '' };
  businessOfficerWithdrawalReason = '';
  businessOfficerCandidates: BusinessOfficerCandidate[] = [];
  loadingBusinessOfficer = false;
  savingBusinessOfficer = false;
  businessOfficerError = '';
  showPortfolioTransfer = false;

  ngOnInit(): void {
    this.listView = readTeamListView(this.readStoredView());
    // Lo recordado solo vale si sigue siendo una opción de esta pantalla: un
    // filtro o tamaño desconocido vuelve al valor de partida.
    const saved = pickListState({ search: '', filter: '', page: 1, pageSize: 25 }, this.listState.restore('users'));
    this.teamSearch = saved.search.slice(0, 120);
    this.teamFilter = TEAM_FILTERS.find(item => item.value === saved.filter)?.value ?? '';
    this.teamPageSize = this.pageSizes.find(size => size === saved.pageSize) ?? 25;
    this.teamPage = Number.isInteger(saved.page) && saved.page >= 1 ? saved.page : 1;
    this.load();
  }

  ngOnDestroy(): void {
    clearTimeout(this.searchTimer);
    this.pageRequest?.unsubscribe();
  }

  /** Las personas que se ven: la página que devolvió el servidor. */
  get visibleMembers(): TeamMember[] {
    return this.members;
  }

  /** «1 persona de 4 en esta empresa» cuando hay un filtro puesto. */
  get countLabel(): string {
    return teamCountLabel(this.teamTotal, this.teamCounts.ALL);
  }

  get totalPages(): number {
    return Math.max(1, Math.ceil(this.teamTotal / this.teamPageSize));
  }

  get hasFilters(): boolean {
    return Boolean(this.teamSearch.trim()) || Boolean(this.teamFilter);
  }

  setListView(view: TeamListView): void {
    if (view === this.listView) return;
    this.listView = view;
    this.storeView(view);
    // Cambiar de vista con la carga fallida es un intento de ver los datos:
    // se aprovecha para reintentar en vez de repintar el mismo error.
    if (this.loadError) this.load();
  }

  setFilter(value: TeamFilter): void {
    if (value === this.teamFilter) return;
    this.teamFilter = value;
    this.teamPage = 1;
    this.loadPage();
  }

  /** Escribir no consulta en cada tecla: se espera a que la persona haga una pausa. */
  setSearch(value: string): void {
    this.teamSearch = value.slice(0, 120);
    clearTimeout(this.searchTimer);
    this.searchTimer = setTimeout(() => {
      this.teamPage = 1;
      this.loadPage();
    }, 300);
  }

  setPage(page: number): void {
    if (page === this.teamPage || page < 1 || page > this.totalPages) return;
    this.teamPage = page;
    this.loadPage();
  }

  setPageSize(size: number): void {
    const allowed = this.pageSizes.find(item => item === Number(size));
    if (!allowed || allowed === this.teamPageSize) return;
    this.teamPageSize = allowed;
    this.teamPage = 1;
    this.loadPage();
  }

  resetFilters(): void {
    clearTimeout(this.searchTimer);
    this.teamSearch = '';
    this.teamFilter = '';
    this.teamPage = 1;
    this.loadPage();
  }

  /** Volver de la ficha de una persona conserva búsqueda, filtro y página, solo en memoria de la sesión. */
  private rememberTeamView(): void {
    this.listState.remember('users', {
      search: this.teamSearch, filter: this.teamFilter, page: this.teamPage, pageSize: this.teamPageSize
    });
  }

  /**
   * Pide la página vigente. Cada consulta lleva su número: una respuesta que
   * llega después de otra más nueva no se pinta (filtro o página distintos).
   */
  private fetchPage(): Observable<{ version: number; page: TeamRosterPage }> {
    clearTimeout(this.searchTimer);
    const version = ++this.pageVersion;
    return this.securityApi.teamPage({
      page: this.teamPage, pageSize: this.teamPageSize, search: this.teamSearch, filter: this.teamFilter
    }).pipe(map(page => ({ version, page })));
  }

  /** Devuelve false cuando la página pedida quedó fuera de rango y hay que releer. */
  private applyPage({ version, page }: { version: number; page: TeamRosterPage }): boolean {
    if (version !== this.pageVersion) return true;
    this.members = page.items;
    this.teamTotal = page.total;
    this.teamCounts = page.counts;
    // Una baja o un filtro más estricto pueden dejar vacía la página recordada:
    // se va a la última que sí existe en vez de mostrar «no hay personas».
    if (!page.items.length && page.total > 0 && this.teamPage > 1) {
      this.teamPage = Math.max(1, Math.ceil(page.total / this.teamPageSize));
      return false;
    }
    this.rememberTeamView();
    return true;
  }

  /** Relee la página con los filtros vigentes, cancelando la consulta anterior. */
  loadPage(): void {
    this.pageRequest?.unsubscribe();
    this.paging = true;
    this.loadError = '';
    this.cdr.markForCheck();
    this.pageRequest = this.fetchPage().pipe(
      finalize(() => { this.paging = false; this.cdr.markForCheck(); })
    ).subscribe({
      next: result => { if (!this.applyPage(result)) this.loadPage(); },
      error: error => { this.loadError = apiErrorMessage(error, 'No pudimos cargar los usuarios.'); }
    });
  }

  /*
   * El almacenamiento del navegador puede fallar —modo privado, permisos del
   * sitio— y quedarse sin recordar la vista no es motivo para tumbar la
   * pantalla: se sigue con la tabla.
   */
  private readStoredView(): string | null {
    try {
      return localStorage.getItem(TEAM_LIST_VIEW_STORAGE_KEY);
    } catch {
      return null;
    }
  }

  private storeView(view: TeamListView): void {
    try {
      localStorage.setItem(TEAM_LIST_VIEW_STORAGE_KEY, view);
    } catch {
      // Preferencia de presentación: perderla no cambia ningún dato.
    }
  }

  get canManage(): boolean {
    return this.session.hasPermission('team.manage');
  }

  get canAssignBranches(): boolean {
    return this.session.hasPermission('branches.users.assign');
  }

  get isOwner(): boolean {
    return isTeamOwner(this.session.session()?.isTenantOwner);
  }

  get assignableRoles(): RoleDefinition[] {
    return assignableTeamRoles(
      this.roles,
      // Asignar un rol compara jerarquía RBAC, no acceso comercial del plan.
      // `hasPermission` incorpora entitlements y ocultaba Administrador y
      // roles personalizados con permisos de módulos premium incluso al
      // Propietario. El backend también compara aquí RBAC puro.
      (permission) => this.session.hasRolePermission(permission),
      this.isOwner
    );
  }

  /** Todos se muestran; backend y `canGrantRole` conservan anti-escalación. */
  get roleOptions(): RoleDefinition[] {
    return this.roles.filter((role) => !role.isOwner);
  }

  canGrantRole(role: RoleDefinition): boolean {
    return this.isOwner || role.permissions.every(
      (permission) => this.session.hasRolePermission(permission)
    );
  }

  get passwordPolicy(): TeamPasswordPolicy {
    const policy = this.session.session()?.organization?.policies;
    if (!policy) return DEFAULT_TEAM_PASSWORD_POLICY;
    return {
      minimumLength: policy.passwordMinimumLength ?? 12,
      requireLowercase: policy.passwordRequireLowercase ?? true,
      requireUppercase: policy.passwordRequireUppercase ?? true,
      requireNumber: policy.passwordRequireNumber ?? true,
      requireSpecial: policy.passwordRequireSpecial ?? true
    };
  }

  get passwordPattern(): string { return passwordPolicyPattern(this.passwordPolicy); }
  get passwordHelp(): string { return passwordPolicyLabel(this.passwordPolicy); }

  get transferCandidates(): TeamMember[] {
    return teamTransferCandidates(this.transferPool);
  }

  get activeSchedules(): AccessSchedule[] {
    return activeTeamSchedules(this.schedules);
  }

  load(): void {
    this.loading = true;
    this.loadError = '';
    this.pageRequest?.unsubscribe();
    const request = this.canManage
      ? forkJoin({
        members: this.fetchPage(),
        roles: this.securityApi.roles(),
        schedules: this.securityApi.accessSchedules()
      })
      : forkJoin({ members: this.fetchPage() });
    this.pageRequest = request.pipe(
      finalize(() => {
        this.loading = false;
        this.cdr.detectChanges();
      })
    ).subscribe({
      next: (result) => {
        if (!this.applyPage(result.members)) this.loadPage();
        if ('roles' in result) this.roles = (result.roles as RolesResponse).roles;
        if ('schedules' in result) this.schedules = result.schedules as AccessSchedule[];
        const requestedRoleId = this.route.snapshot.queryParamMap.get('roleId');
        if (
          !this.roleAssignmentHandled
          && this.route.snapshot.queryParamMap.get('create') === '1'
          && requestedRoleId
          && this.assignableRoles.some((role) => role.id === requestedRoleId)
        ) {
          this.roleAssignmentHandled = true;
          this.openForm();
          this.model.roleId = requestedRoleId;
        }
        this.openLinkedMember();
      },
      error: (error) => {
        this.loadError = apiErrorMessage(error, 'No pudimos cargar los usuarios.');
      }
    });
  }

  /**
   * `?member=<usuario>` abre su ficha aunque no esté en la página visible: se
   * consulta a esa persona en el servidor, dentro de esta empresa.
   */
  private linkedMemberHandled = false;
  private openLinkedMember(): void {
    const userId = this.route.snapshot.queryParamMap.get('member');
    if (!userId || this.linkedMemberHandled) return;
    this.linkedMemberHandled = true;
    const listed = this.members.find(member => member.userId === userId);
    if (listed) { this.openMemberProfile(listed); return; }
    this.securityApi.memberByUserId(userId).subscribe({
      next: ([member]) => { if (member) { this.openMemberProfile(member); this.cdr.detectChanges(); } },
      error: () => {}
    });
  }

  private readonly unsaved = inject(UnsavedChangesService);
  /**
   * El alta de usuario se guarda como borrador local sin la contraseña
   * temporal: un secreto no se deja en el navegador.
   */
  private readonly draft = new FormDraftSession<Record<string, unknown>>(inject(DraftStorageService), 'team-member', {
    ignoreFields: ['password', 'roleId', 'roleIds']
  });
  get recoveredDraftAge(): string { return this.draft.recoveredAge; }

  openForm(): void {
    if (!this.canManage) return;
    const restored = this.draft.open(createTeamMemberForm(this.assignableRoles) as unknown as Record<string, unknown>);
    this.model = { ...restored, password: '' } as unknown as typeof this.model;
    this.error = '';
    this.showForm = true;
    this.loadCreateBranches();
  }

  saveDraft(): void {
    if (!this.showForm) return;
    const { password: _password, ...rest } = this.model as unknown as Record<string, unknown>;
    this.draft.save(rest);
  }

  discardDraft(): void {
    this.draft.discard();
    this.model = createTeamMemberForm(this.assignableRoles);
  }

  async closeForm(): Promise<void> {
    if (!(await this.unsaved.confirmDiscard('lo que no esté en el borrador'))) return;
    this.showForm = false;
  }

  generateTemporaryPassword(): void {
    const random = new Uint32Array(Math.max(32, this.passwordPolicy.minimumLength * 2));
    crypto.getRandomValues(random);
    this.model.password = createTemporaryPassword(random, this.passwordPolicy);
  }

  loadCreateBranches(): void {
    this.createBranchesLoading = true;
    this.createBranchesError = '';
    this.organizationApi.branches(false, 1, 100).pipe(
      finalize(() => {
        this.createBranchesLoading = false;
        this.cdr.detectChanges();
      })
    ).subscribe({
      next: (response) => {
        this.availableBranches = activeTeamBranches(response.items);
        if (!this.availableBranches.some((item) => item.id === this.model.primaryBranchId)) {
          this.model.primaryBranchId = this.availableBranches[0]?.id ?? '';
        }
      },
      error: (error) => {
        this.createBranchesError = apiErrorMessage(
          error, 'No pudimos cargar las sucursales disponibles.'
        );
      }
    });
  }

  openMemberProfile(member: TeamMember): void {
    this.profileMember = member;
    this.profileOperationalLoading = false;
    this.profileOperationalError = '';
    this.profileCashierProfile = null;
    this.profileOfficerProfile = null;
    if (!this.cashModuleEnabled) return;
    if (member.operationalType === 'CASHIER') {
      this.profileOperationalLoading = true;
      this.securityApi.cashierOperationalProfile(member.userId).pipe(
        finalize(() => {
          this.profileOperationalLoading = false;
          this.cdr.detectChanges();
        })
      ).subscribe({
        next: (profile) => { this.profileCashierProfile = profile; },
        error: (error) => {
          this.profileOperationalError = apiErrorMessage(
            error,
            'No pudimos cargar la asignación operativa de este usuario en Caja.'
          );
        }
      });
    } else if (member.operationalType === 'CASH_OFFICER') {
      this.profileOperationalLoading = true;
      this.securityApi.officerOperationalProfile(member.userId).pipe(
        finalize(() => {
          this.profileOperationalLoading = false;
          this.cdr.detectChanges();
        })
      ).subscribe({
        next: (profile) => { this.profileOfficerProfile = profile; },
        error: (error) => {
          this.profileOperationalError = apiErrorMessage(
            error,
            'No pudimos cargar la asignación operativa de este usuario en Caja.'
          );
        }
      });
    }
  }

  onMembershipsChanged(snapshot: MembershipSnapshot): void {
    const updated = new Map(snapshot.members.map(member => [member.id, member]));
    this.members = this.members.map(member => updated.get(member.id) ?? member);
    if (snapshot.roles.length) this.roles = snapshot.roles;
    if (this.profileMember) this.profileMember = this.members.find(m => m.id === this.profileMember?.id) ?? null;
  }

  closeMemberProfile(): void {
    this.profileMember = null;
    this.profileOperationalLoading = false;
    this.profileOperationalError = '';
    this.profileCashierProfile = null;
    this.profileOfficerProfile = null;
  }

  async save(form: NgForm): Promise<void> {
    if (form.invalid || this.saving) { form.control.markAllAsTouched(); return; }
    const unavailable = this.operationalFunctionUnavailable(this.model.operationalType);
    if (unavailable) { this.error = unavailable; return; }
    if (!this.model.roleId) {
      this.error = 'Selecciona al menos un rol para crear el acceso.';
      return;
    }
    const selectedRoles = new Set([this.model.roleId, ...this.model.additionalRoleIds]);
    const roleNames = this.roles.filter(role => selectedRoles.has(role.id)).map(role => role.name).join(', ');
    const confirmed = await this.confirmation.ask({
      title: 'Confirmar nuevo acceso',
      message: `Se agregará a ${this.model.firstName} ${this.model.lastName} a los usuarios de esta empresa.`,
      detail: newTeamMemberAccessDetail(this.model, roleNames),
      confirmLabel: 'Crear acceso'
    });
    if (!confirmed) return;

    this.saving = true;
    let accessCreated = false;
    const payload = {
      firstName: this.model.firstName,
      lastName: this.model.lastName,
      username: this.model.username,
      email: this.model.email,
      password: this.model.password,
      roleId: this.model.roleId,
      additionalRoleIds: this.model.additionalRoleIds,
      accessScheduleId: this.model.accessScheduleId,
      requirePasswordChange: this.model.requirePasswordChange
    };
    this.securityApi.createMember(payload).pipe(
      tap(() => { accessCreated = true; }),
      switchMap((created) => this.configureCreatedMember(created)),
      finalize(() => {
        this.saving = false;
        this.cdr.detectChanges();
      })
    ).subscribe({
      next: (page) => {
        this.draft.completed();
        this.applyPage(page);
        this.showForm = false;
        this.toast.success('Acceso, sucursal, funciones y roles creados correctamente.');
      },
      error: (error) => {
        if (accessCreated) {
          // El acceso ya existe: un borrador recuperado lo duplicaría.
          this.draft.completed();
          this.showForm = false;
          this.load();
          this.toast.error('El acceso se creó, pero una asignación quedó pendiente. Edítalo para completarla.');
          return;
        }
        this.error = apiErrorMessage(error, 'No pudimos crear el acceso.');
      }
    });
  }

  /**
   * Completa las asignaciones después del alta de identidad. Cada API conserva
   * su propia autoridad y validación; si una falla nunca se vuelve a crear la
   * cuenta ni se oculta el estado parcial.
   */
  private configureCreatedMember(created: TeamMember): Observable<{ version: number; page: TeamRosterPage }> {
    const branch = this.availableBranches.find(
      (item) => item.id === this.model.primaryBranchId
    );
    const reason = 'Asignación inicial del usuario.';
    const branchUpdate$: Observable<unknown> = branch
      ? this.organizationApi.updateMemberBranches(created.id, {
        branchIds: [branch.id], primaryBranchId: branch.id, reason
      })
      : of(null);
    return branchUpdate$.pipe(
      switchMap(() => this.model.operationalType === 'GENERAL' ? of(null)
        : this.securityApi.changeOperationalFunction(created.id, {
          functionCode: this.model.operationalType,
          branchId: ['CASHIER', 'CASH_OFFICER'].includes(this.model.operationalType)
            ? branch?.id ?? null : null,
          effectiveFrom: this.operationalContext.operationalDate(),
          effectiveUntil: null,
          reason
        })),
      switchMap(() => this.fetchPage())
    );
  }

  /**
   * Acciones disponibles sobre un usuario.
   *
   * Se listan todas y se desactiva lo que esta persona no puede hacer, con
   * el motivo: esconder una opción por permisos deja a quien administra sin
   * saber que existe. Los permisos los sigue comprobando el backend en cada
   * llamada; esto solo decide qué se ofrece.
   */
  /**
   * Columnas que el listado de hoy justifica.
   *
   * Se recalcula con cada render sobre el mismo array que ya está en
   * pantalla: es un recorrido corto y evita mantener un estado paralelo que
   * podría quedar desfasado tras editar a alguien.
   */
  get columns(): TeamColumns {
    return {
      primaryBranch: true,
      otherBranches: false,
      operationalFunctions: true,
      cashStatus: this.cashModuleEnabled,
      portfolioStatus: true
    };
  }

  get cashModuleEnabled(): boolean {
    return this.session.cashModuleEnabled();
  }

  get canViewCash(): boolean {
    return this.cashModuleEnabled && this.session.hasPermission('cash.view');
  }

  get canCreateCashier(): boolean {
    return this.cashModuleEnabled && (
      this.session.hasPermission('cash.cashiers.manage') || this.isOwner
    );
  }

  /** Describe disponibilidad sin ocultar funciones ni conceder autoridad. */
  operationalFunctionUnavailable(type: TeamOperationalFunction): string {
    if (type === 'GENERAL') return '';
    if (type === 'BUSINESS_OFFICER') return this.canManageBusinessOfficers ? '' : 'Necesitas autorización para administrar oficiales de negocios.';
    if (!this.cashModuleEnabled) return 'Primero habilita el módulo de Caja en Empresa y políticas.';
    return (type === 'CASHIER' ? this.canCreateCashier : this.canCreateCashOfficer)
      ? '' : `Necesitas autorización para administrar ${type === 'CASHIER' ? 'cajeros' : 'oficiales de caja'}.`;
  }

  get canCreateCashOfficer(): boolean {
    return this.cashModuleEnabled && (
      this.session.hasPermission('cash.officers.manage') || this.isOwner
    );
  }

  actionsFor(member: TeamMember): RowAction[] {
    const actions: RowAction[] = [
      { id: 'profile', label: 'Ver detalles', icon: UserRound }
    ];
    if (this.canManage && this.canManageOperationalProfile) {
      actions.push({id: 'operational', label: 'Cambiar función operativa', icon: UserRound, disabled: !member.isActive, disabledReason: 'Primero reactiva el acceso de este usuario.'});
    }
    if (this.canManage) {
      actions.push({
        id: 'edit',
        label: 'Editar usuario',
        icon: Pencil,
        disabled: !this.canEdit(member),
        disabledReason: member.isTenantOwner
          ? 'El propietario se administra mediante transferencia.'
          : member.id === this.session.session()?.membershipId
            ? 'No puedes cambiar tu propio acceso desde esta pantalla.'
            : 'No puedes administrar una cuenta con permisos superiores a los tuyos.'
      });
    }
    if (this.session.hasPermission('team.password.reset')) {
      actions.push({
        id: 'password',
        label: 'Restablecer contraseña',
        icon: KeyRound,
        disabled: !this.canResetPassword(member),
        disabledReason: member.id === this.session.session()?.membershipId
          ? 'Para cambiar tu propia contraseña, abre Perfil → Cambiar contraseña.'
          : member.isTenantOwner || !member.isActive
            ? 'El restablecimiento administrativo exige una cuenta activa distinta del propietario.'
            : 'El restablecimiento requiere autoridad sobre todos los permisos efectivos del usuario. Puede recuperar su acceso desde Iniciar sesión.'
      });
    }
    if (this.session.hasPermission('users.mfa.reset')) {
      actions.push({
        id: 'mfa',
        label: 'Restablecer segundo factor',
        icon: ShieldCheck,
        disabled: !this.canResetMfa(member),
        disabledReason: 'No puedes restablecer el segundo factor de este usuario.'
      });
    }
    if (this.isOwner) {
      actions.push({
        id: 'sessions',
        label: 'Sesiones activas',
        icon: MonitorSmartphone
      });
    }
    return actions;
  }

  runAction(action: string, member: TeamMember): void {
    switch (action) {
      case 'profile': this.openMemberProfile(member); return;
      case 'operational': this.openOperational(member); return;
      case 'edit': this.openEdit(member); return;
      case 'password': this.openReset(member); return;
      case 'mfa': this.openMfaReset(member); return;
      case 'sessions': this.openSessions(member); return;
    }
  }

  canEdit(member: TeamMember): boolean {
    const structurallyEditable = canEditTeamMember(
      member,
      this.canManage,
      this.session.session()?.membershipId
    );
    if (!structurallyEditable) return false;
    const effective = member.effectivePermissions ?? member.permissions;
    return this.isOwner || effective.every(
      (permission) => this.session.hasRolePermission(permission)
    );
  }

  canResetPassword(member: TeamMember): boolean {
    return canResetTeamMemberPassword(
      member,
      this.session.session()?.membershipId,
      (permission) => this.session.hasPermission(permission),
      (permission) => this.session.hasRolePermission(permission)
    );
  }

  canResetMfa(member: TeamMember): boolean {
    return canResetTeamMemberMfa(
      member,
      this.session.session()?.membershipId,
      this.isOwner,
      (permission) => this.session.hasPermission(permission)
    );
  }

  openMfaReset(member: TeamMember): void {
    if (!this.canResetMfa(member)) return;
    this.profileMember = null;
    this.editingMember = null;
    this.mfaResetMember = member;
  }

  onMfaReset(memberId: string): void {
    this.members = disableTeamMemberMfa(this.members, memberId);
    this.mfaResetMember = null;
  }

  openOperational(member: TeamMember): void {
    if (!this.canManage || !this.canManageOperationalProfile || !member.isActive) return;
    this.editingOperationalOnly = true;
    this.editingMember = member;
    this.profileMember = null;
    this.editModel = createTeamMemberEditForm(member);
    this.editError = ''; this.memberBranchesError = ''; this.branchAssignmentReason = '';
    this.primaryMemberBranchId = member.primaryBranchId ?? '';
    this.memberBranchIds = (member.branches ?? []).map(b => b.branchId);
    if (this.primaryMemberBranchId && !this.memberBranchIds.includes(this.primaryMemberBranchId)) this.memberBranchIds.push(this.primaryMemberBranchId);
    this.savedMemberBranchIds = [...this.memberBranchIds];
    this.savedPrimaryMemberBranchId = this.primaryMemberBranchId;
    this.memberBranchHistory = [];
    this.loadOperationalProfile(member);
  }

  openEdit(member: TeamMember): void {
    if (!this.canEdit(member)) return;
    this.editingOperationalOnly = false;
    this.editingMember = member;
    this.editModel = createTeamMemberEditForm(member);
    this.editError = '';
    this.memberBranchIds = [];
    this.primaryMemberBranchId = '';
    this.savedMemberBranchIds = [];
    this.savedPrimaryMemberBranchId = '';
    this.branchAssignmentReason = '';
    this.memberBranchesError = '';
    if (this.canAssignBranches) this.loadMemberBranches(member);
    this.loadOperationalProfile(member);
  }

  /**
   * Carga el perfil operativo completo (tipo, asignaciones con historial y
   * secuencias). El backend es la autoridad: aquí solo se muestra.
   */
  private loadOperationalProfile(member: TeamMember): void {
    this.operationalProfile = null;
    this.showBusinessOfficerForm = false;
    this.operationalTypeDraft = member.operationalType;
    this.cashierAssignmentDraft = createTeamCashierAssignmentForm();
    this.officerAssignmentDraft = createTeamOfficerAssignmentForm();
    this.operationalWithdrawalDraft = createTeamOperationalWithdrawalForm();
    this.operationalProfileError = '';
    this.loadingOperationalProfile = true;
    this.securityApi.memberOperationalProfile(member.id).pipe(
      finalize(() => {
        this.loadingOperationalProfile = false;
        this.cdr.detectChanges();
      })
    ).subscribe({
      next: (profile) => {
        this.operationalProfile = profile;
        this.operationalTypeDraft = profile.operationalType;
        // Prefija la asignación vigente para que el traslado se vea como un
        // cambio sobre lo actual y no como un alta desde cero.
        const cashier = this.activeCashierAssignment;
        if (cashier) {
          this.cashierAssignmentDraft.branchId = cashier.branchId;
        }
        this.resetCashierCodeDraft();
        const officer = this.activeOfficerAssignment;
        if (officer) {
          this.officerAssignmentDraft.branchId = officer.branchId;
          this.officerAssignmentDraft.currency = officer.currency;
        }
        // La sucursal principal es el único lugar de trabajo editable. Las
        // asignaciones actuales solo sirven como historial/estado de origen.
        this.syncOperationalBranchWithPrimary();
      },
      error: (error) => {
        this.operationalProfileError = apiErrorMessage(
          error, 'No fue posible cargar el perfil operativo.'
        );
      }
    });
  }


  get canManageOperationalProfile(): boolean {
    return (this.cashModuleEnabled && (this.session.hasPermission('cash.cashiers.manage')
      || this.session.hasPermission('cash.officers.manage')
      || this.session.session()?.isTenantOwner === true)) || this.canManageBusinessOfficers;
  }

  get activeCashierAssignment(): TeamMemberCashierAssignment | null {
    return this.operationalProfile?.cashierAssignments.find(
      (assignment) => assignment.status === 'ACTIVE'
    ) ?? null;
  }

  get activeOfficerAssignment(): TeamMemberOfficerAssignment | null {
    return this.operationalProfile?.officerAssignments.find(
      (assignment) => assignment.status === 'ACTIVE'
    ) ?? null;
  }

  get canEditCashierCode(): boolean {
    return this.cashModuleEnabled && !!this.operationalProfile?.cashierCode
      && (this.session.hasPermission('cash.cashiers.manage')
        || this.session.session()?.isTenantOwner === true);
  }

  get cashierCodeChanged(): boolean {
    const current = this.operationalProfile?.cashierCode ?? '';
    return normalizeCashierCode(this.cashierCodeDraft) !== current;
  }

  private resetCashierCodeDraft(): void {
    this.cashierCodeDraft = this.operationalProfile?.cashierCode ?? '';
    this.cashierCodeReason = '';
    this.cashierCodeError = '';
  }

  /**
   * Cambia el código del cajero. El backend valida formato, unicidad en la
   * empresa y permiso; los recibos ya emitidos conservan el código anterior.
   */
  saveCashierCode(): void {
    const member = this.editingMember;
    if (!member || !this.cashierCodeChanged) return;
    this.cashierCodeError = cashierCodeError(this.cashierCodeDraft, this.cashierCodeReason);
    if (this.cashierCodeError) return;
    this.savingCashierCode = true;
    this.securityApi.updateCashierCode(member.userId, {
      code: normalizeCashierCode(this.cashierCodeDraft),
      reason: this.cashierCodeReason.trim()
    }).pipe(
      finalize(() => {
        this.savingCashierCode = false;
        this.cdr.detectChanges();
      })
    ).subscribe({
      next: (result) => {
        this.toast.success(`Código de cajero actualizado a ${result.cashierCode}.`);
        this.loadOperationalProfile(member);
      },
      error: (error) => {
        this.cashierCodeError = apiErrorMessage(
          error, 'No fue posible actualizar el código de cajero.'
        );
      }
    });
  }

  assignmentValidityLabel(assignment: {
    effectiveFrom: string;
    effectiveUntil: string | null;
  }): string {
    return assignment.effectiveUntil
      ? `${assignment.effectiveFrom} a ${assignment.effectiveUntil}`
      : `Desde ${assignment.effectiveFrom}`;
  }

  /**
   * Aplica un único cambio atómico. No encadena el endpoint de Caja con el de
   * cartera: el contrato de funciones conserva historial y CJ en servidor.
   */
  private applyOperationalTypeChange(): Observable<unknown> {
    const member = this.editingMember;
    if (!member || !this.operationalChangePending) return of(null);
    const needsBranch = this.operationalTypeDraft === 'CASHIER'
      || this.operationalTypeDraft === 'CASH_OFFICER';
    const dates = this.operationalTypeDraft === 'CASH_OFFICER'
      ? this.officerAssignmentDraft : this.cashierAssignmentDraft;
    return this.securityApi.changeOperationalFunction(member.id, {
      functionCode: this.operationalTypeDraft,
      branchId: needsBranch ? this.primaryMemberBranchId : null,
      effectiveFrom: dates.effectiveFrom || this.operationalContext.operationalDate(),
      effectiveUntil: dates.effectiveUntil || null,
      reason: this.branchAssignmentReason.trim()
    });
  }

  /**
   * Cambio de tipo operativo pendiente de aplicar. Se resuelve junto con el
   * resto de la edición, para que exista un solo botón de guardado.
   */
  get operationalTypeChanged(): boolean {
    return this.operationalTypeDraft
      !== (this.operationalProfile?.operationalType ?? 'GENERAL');
  }

  /** Traslado: mismo tipo, pero a otra caja o a otra bóveda. */
  get operationalTransferRequested(): boolean {
    if (this.operationalTypeChanged) return false;
    return false;
  }

  get operationalChangePending(): boolean {
    // Un traslado de sucursal con el mismo tipo lo resuelve atómicamente el
    // endpoint de sucursales. Solo Caja procesa aquí un cambio de tipo o un
    // traslado técnico dentro de la misma sucursal.
    return this.operationalTypeChanged
      || (!this.branchAssignmentChanged && this.operationalTransferRequested);
  }

  /**
   * Todo retiro exige motivo. Si quien administra no escribió uno aparte, se
   * reutiliza el motivo de la nueva asignación, que ya es obligatorio: así
   * nunca se envía un retiro sin explicación.
   */
  get effectiveWithdrawalReason(): string {
    const explicit = this.operationalWithdrawalDraft.reason.trim();
    if (explicit.length >= REASON_MIN_LENGTH) return explicit;
    if (this.operationalTypeDraft === 'CASHIER') {
      return this.cashierAssignmentDraft.reason.trim();
    }
    if (this.operationalTypeDraft === 'CASH_OFFICER') {
      return this.officerAssignmentDraft.reason.trim();
    }
    return explicit;
  }

  /** Se retirará una asignación vigente al guardar. */
  get operationalWithdrawalPending(): boolean {
    if (!this.operationalChangePending) return false;
    return !!this.activeCashierAssignment || !!this.activeOfficerAssignment;
  }

  /**
   * Motivo por el que todavía no puede aplicarse el cambio de tipo. Se
   * muestra en la pantalla; el backend vuelve a validarlo de todos modos.
   */
  get operationalTypeBlocker(): string {
    if (!this.operationalChangePending) return '';
    if (this.operationalProfileError || !this.operationalProfile) return 'No pudimos verificar la función actual. Cierra y vuelve a abrir el formulario antes de guardar.';
    if (!this.canManageOperationalProfile) {
      return 'No tienes permiso para cambiar esta función operativa.';
    }
    const unavailable = this.operationalFunctionUnavailable(this.operationalTypeDraft);
    if (unavailable) return unavailable;
    if (this.operationalTypeDraft !== 'GENERAL' && !this.primaryMemberBranchId
      && this.operationalTypeDraft !== 'BUSINESS_OFFICER') {
      return 'Selecciona la sucursal de trabajo.';
    }
    const dates = this.operationalTypeDraft === 'CASH_OFFICER'
      ? this.officerAssignmentDraft : this.cashierAssignmentDraft;
    if (this.operationalTypeDraft !== 'GENERAL' && !dates.effectiveFrom) {
      return 'Indica desde cuándo estará activa esta función.';
    }
    if (this.branchAssignmentReason.trim().length < REASON_MIN_LENGTH) {
      return `Explica el motivo del cambio con al menos ${REASON_MIN_LENGTH} caracteres.`;
    }
    // El retiro que precede a un traslado o a un cambio de tipo también
    // necesita motivo; se acepta el de la nueva asignación.
    if (this.operationalWithdrawalPending
      && this.effectiveWithdrawalReason.length < REASON_MIN_LENGTH) {
      return `Explica el motivo del retiro con al menos ${REASON_MIN_LENGTH} caracteres.`;
    }
    return '';
  }

  

  /**
   * Columnas del censo: perfil operativo, roles, sucursal y estado en Caja se
   * muestran por separado. Ninguno se infiere del otro.
   */
  operationalTypeLabel(type: TeamOperationalType): string {
    if (type === 'CASHIER') return 'Cajero';
    if (type === 'CASH_OFFICER') return 'Oficial de caja';
    if (type === 'BUSINESS_OFFICER') return 'Oficial de negocios';
    return 'General';
  }

  memberRoles(member: TeamMember): { roleId: string; roleCode: string; roleName: string; isPrimary: boolean }[] {
    return member.roles?.length
      ? member.roles
      : [{
        roleId: member.roleId,
        roleCode: member.roleCode,
        roleName: member.roleName,
        isPrimary: true
      }];
  }

  visibleMemberRoles(member: TeamMember) {
    return this.memberRoles(member).slice(0, 1);
  }

  remainingRoleCount(member: TeamMember): number {
    return Math.max(0, this.memberRoles(member).length - 1);
  }

  memberRoleTitle(member: TeamMember): string {
    return this.memberRoles(member).map((role) => role.roleName).join(', ');
  }

  memberOperationalBranch(member: TeamMember): string {
    if (member.operationalType === 'CASHIER') return member.cashBranchName ?? '';
    if (member.operationalType === 'CASH_OFFICER') return member.officerBranchName ?? '';
    return '';
  }

  memberCashStatus(member: TeamMember): { active: boolean; label: string } | null {
    if (member.operationalType === 'CASHIER' && member.cashierStatus) {
      return {
        active: member.cashierStatus === 'ACTIVE',
        label: member.cashierStatus === 'ACTIVE' ? 'CAJERO ACTIVO' : 'CAJERO INACTIVO'
      };
    }
    if (member.operationalType === 'CASH_OFFICER' && member.officerStatus) {
      return {
        active: member.officerStatus === 'ACTIVE',
        label: member.officerStatus === 'ACTIVE' ? 'OFICIAL ACTIVO' : 'OFICIAL INACTIVO'
      };
    }
    return null;
  }

  memberCashPresentation(member: TeamMember) {
    return memberCashPresentation(member);
  }

  memberPortfolioPresentation(member: TeamMember) {
    return memberPortfolioPresentation(member);
  }

  /**
   * Enlace directo al módulo de Caja filtrado por la sucursal operativa del
   * usuario. Sirve para no obligar a buscar la jornada o el cuadre a mano
   * cuando un cambio queda bloqueado por un pendiente.
   */
  memberCashLink(member: TeamMember): string | null {
    if (!this.canViewCash) return null;
    const branchId = member.operationalType === 'CASH_OFFICER'
      ? member.officerBranchId
      : member.cashBranchId;
    return branchId ? `/caja?sucursal=${branchId}` : null;
  }

  /**
   * Moneda de la sucursal seleccionada. La sucursal define con qué moneda
   * opera; el formulario solo la muestra.
   */
  get selectedOfficerBranchCurrency(): string {
    const branchId = this.officerAssignmentDraft.branchId;
    if (!branchId) return '';
    const branch = this.availableBranches.find((item) => item.id === branchId);
    return branch?.currency ?? '';
  }

  toggleAdditionalRole(roleId: string, event: Event): void {
    const checked = (event.target as HTMLInputElement).checked;
    const current = new Set(this.editModel.additionalRoleIds);
    if (checked) current.add(roleId); else current.delete(roleId);
    this.editModel.additionalRoleIds = [...current];
  }

  toggleCreateRole(roleId: string, event: Event): void {
    const selected = new Set([this.model.roleId, ...this.model.additionalRoleIds].filter(Boolean));
    if ((event.target as HTMLInputElement).checked) selected.add(roleId);
    else selected.delete(roleId);
    const [displayRole = '', ...roleIds] = selected;
    this.model.roleId = displayRole;
    this.model.additionalRoleIds = roleIds;
  }

  // --- Oficial de negocios -----------------------------------------------

  get canManageBusinessOfficers(): boolean {
    return this.session.hasPermission('portfolio.officers.manage')
      || this.session.session()?.isTenantOwner === true;
  }

  get canTransferPortfolio(): boolean {
    return this.session.hasPermission('portfolio.officers.transfer')
      || this.session.session()?.isTenantOwner === true;
  }

  get isBusinessOfficer(): boolean {
    return this.businessOfficerProfile?.isBusinessOfficer === true;
  }

  /**
   * Motivos concretos que impiden retirarlo. La autoridad es el backend,
   * que devuelve las cifras; esto solo las anticipa para no obligar a
   * intentar y fallar.
   */
  get businessOfficerBlockers(): string[] {
    const workload = this.businessOfficerProfile?.workload;
    return workload ? businessOfficerWithdrawalBlockers(workload) : [];
  }

  loadBusinessOfficerProfile(member: TeamMember): void {
    this.businessOfficerProfile = null;
    this.businessOfficerDraft = { reason: '', effectiveFrom: '', effectiveUntil: '' };
    this.businessOfficerWithdrawalReason = '';
    this.businessOfficerError = '';
    this.loadingBusinessOfficer = true;
    this.securityApi.businessOfficerProfile(member.userId).pipe(
      switchMap((profile) => this.canTransferPortfolio
        ? this.securityApi.eligibleBusinessOfficers().pipe(
          map((candidates) => ({ profile, candidates }))
        )
        : of({ profile, candidates: [] as BusinessOfficerCandidate[] })),
      finalize(() => {
        this.loadingBusinessOfficer = false;
        this.cdr.detectChanges();
      })
    ).subscribe({
      next: ({ profile, candidates }) => {
        this.businessOfficerProfile = profile;
        this.businessOfficerCandidates = candidates;
      },
      error: (error) => {
        this.businessOfficerError = apiErrorMessage(
          error, 'No fue posible cargar la función de Oficial de negocios.'
        );
      }
    });
  }

  async assignBusinessOfficer(): Promise<void> {
    const member = this.editingMember;
    if (!member || !this.canManageBusinessOfficers || this.savingBusinessOfficer) return;
    if (this.businessOfficerDraft.reason.trim().length < REASON_MIN_LENGTH) {
      this.businessOfficerError = `Explica el motivo con al menos ${REASON_MIN_LENGTH} caracteres.`;
      return;
    }
    const confirmed = await this.confirmation.ask({
      title: 'Nombrar Oficial de negocios',
      message: `${member.name} podrá recibir clientes y préstamos.`,
      detail: 'Nombrarlo no le concede ningún permiso: los roles siguen '
        + 'decidiendo qué puede hacer.',
      confirmLabel: 'Nombrar Oficial de negocios',
      tone: 'primary'
    });
    if (!confirmed) return;

    this.savingBusinessOfficer = true;
    this.businessOfficerError = '';
    this.securityApi.assignBusinessOfficer({
      userId: member.userId,
      reason: this.businessOfficerDraft.reason,
      effectiveFrom: this.businessOfficerDraft.effectiveFrom || undefined,
      effectiveUntil: this.businessOfficerDraft.effectiveUntil || undefined
    }).pipe(
      finalize(() => {
        this.savingBusinessOfficer = false;
        this.cdr.detectChanges();
      })
    ).subscribe({
      next: () => {
        this.toast.success(`${member.name} ya es Oficial de negocios.`);
        this.refreshMemberState(member);
      },
      error: (error) => {
        this.businessOfficerError = apiErrorMessage(
          error, 'No pudimos nombrar al Oficial de negocios.'
        );
      }
    });
  }

  async withdrawBusinessOfficer(): Promise<void> {
    const member = this.editingMember;
    if (!member || !this.canManageBusinessOfficers || this.savingBusinessOfficer) return;
    if (this.businessOfficerWithdrawalReason.trim().length < REASON_MIN_LENGTH) {
      this.businessOfficerError = `Explica el motivo del retiro con al menos ${REASON_MIN_LENGTH} caracteres.`;
      return;
    }
    const confirmed = await this.confirmation.ask({
      title: 'Retirar como Oficial de negocios',
      message: `${member.name} dejará de aparecer para recibir cartera.`,
      detail: 'El historial de responsables y su cartera pasada se conservan '
        + 'completos.',
      confirmLabel: 'Retirar función',
      tone: 'danger'
    });
    if (!confirmed) return;

    this.savingBusinessOfficer = true;
    this.businessOfficerError = '';
    this.securityApi.withdrawBusinessOfficer(
      member.userId, this.businessOfficerWithdrawalReason
    ).pipe(
      finalize(() => {
        this.savingBusinessOfficer = false;
        this.cdr.detectChanges();
      })
    ).subscribe({
      next: () => {
        this.toast.success(`${member.name} ya no es Oficial de negocios.`);
        this.refreshMemberState(member);
      },
      error: (error) => {
        this.businessOfficerError = apiErrorMessage(
          error, 'No pudimos retirar la función de Oficial de negocios.'
        );
      }
    });
  }

  openPortfolioTransfer(): void {
    if (!this.canTransferPortfolio || !this.editingMember) return;
    this.showPortfolioTransfer = true;
  }

  closePortfolioTransfer(): void {
    this.showPortfolioTransfer = false;
  }

  onPortfolioTransferred(result: PortfolioTransferResult): void {
    this.showPortfolioTransfer = false;
    if (this.editingMember) this.refreshMemberState(this.editingMember);
    void result;
  }

  /**
   * Vuelve a leer la fila canónica y el perfil tras un cambio operativo.
   *
   * La fila del listado se sustituye con lo que devuelve el backend, así que
   * sucursales, funciones operativas, estado de Caja y estado de cartera
   * quedan al día sin recargar el navegador.
   */
  private refreshMemberState(member: TeamMember): void {
    forkJoin({
      page: this.fetchPage(),
      canonical: this.securityApi.memberById(member.id),
      profile: this.securityApi.businessOfficerProfile(member.userId)
    }).pipe(
      finalize(() => this.cdr.detectChanges())
    ).subscribe({
      next: ({ page, canonical, profile }) => {
        this.applyPage(page);
        const members = canonical;
        this.businessOfficerProfile = profile;
        this.businessOfficerDraft = { reason: '', effectiveFrom: '', effectiveUntil: '' };
        this.businessOfficerWithdrawalReason = '';
        const refreshed = members.find((item) => item.id === member.id);
        if (refreshed && this.editingMember?.id === member.id) {
          this.editingMember = refreshed;
        }
      },
      error: (error) => {
        this.businessOfficerError = apiErrorMessage(
          error, 'El cambio se guardó, pero no pudimos refrescar la pantalla.'
        );
      }
    });
  }

  /**
   * Funciones operativas del usuario para el listado. `General` significa
   * ausencia de función especializada, por eso nunca convive con otra.
   */
  memberOperationalFunctions(member: TeamMember): TeamOperationalFunction[] {
    return memberOperationalFunctions(member);
  }

  operationalFunctionLabel(value: TeamOperationalFunction): string {
    return operationalFunctionLabel(value);
  }

  memberSecondaryBranches(member: TeamMember) {
    return secondaryBranches(member);
  }

  memberPortfolioStatus(member: TeamMember) {
    return memberPortfolioStatus(member);
  }

  async closeEdit(): Promise<void> {
    if (this.updating) return;
    if (this.editingOperationalOnly && this.operationalChangePending && !await this.confirmation.ask({
      title: 'Descartar cambio de función', message: 'La función operativa todavía no se ha guardado.',
      confirmLabel: 'Descartar cambio', tone: 'danger'
    })) return;
    this.editingMember = null;
    this.editError = '';
    this.memberBranchesError = '';
    this.businessOfficerProfile = null;
    this.businessOfficerError = '';
    this.showPortfolioTransfer = false;
  }

  toggleMemberBranch(branchId: string, event: Event): void {
    const checked = (event.target as HTMLInputElement).checked;
    const selection = toggleTeamBranchSelection(
      this.memberBranchIds,
      this.primaryMemberBranchId,
      branchId,
      checked
    );
    this.memberBranchIds = selection.branchIds;
    this.primaryMemberBranchId = selection.primaryBranchId;
    this.syncOperationalBranchWithPrimary();
  }

  /**
   * Un solo cambio de sucursal principal: mueve al usuario, sin tocar el
   * acceso adicional que ya tuviera a otras sucursales.
   */
  changePrimaryMemberBranch(event: Event): void {
    const branchId = (event.target as HTMLSelectElement).value;
    if (!branchId) return;
    const selection = changeTeamPrimaryBranch(
      this.memberBranchIds,
      this.primaryMemberBranchId,
      branchId
    );
    this.memberBranchIds = selection.branchIds;
    this.primaryMemberBranchId = selection.primaryBranchId;
    this.syncOperationalBranchWithPrimary();
  }

  get selectedPrimaryBranch(): Branch | null {
    return this.availableBranches.find((branch) => branch.id === this.primaryMemberBranchId) ?? null;
  }

  get branchAssignmentChanged(): boolean {
    const current = [...this.memberBranchIds].sort().join(',');
    const saved = [...this.savedMemberBranchIds].sort().join(',');
    return current !== saved || this.primaryMemberBranchId !== this.savedPrimaryMemberBranchId;
  }

  get workplaceBlocker(): string {
    if (!this.branchAssignmentChanged) return this.operationalTypeBlocker;
    if (!this.canAssignBranches) return 'No tienes permiso para cambiar la sucursal del usuario.';
    if (!this.primaryMemberBranchId || !this.memberBranchIds.includes(this.primaryMemberBranchId)) {
      return 'Selecciona una sucursal principal válida.';
    }
    if (this.branchAssignmentReason.trim().length < REASON_MIN_LENGTH) {
      return `Explica el cambio de sucursal con al menos ${REASON_MIN_LENGTH} caracteres.`;
    }
    return this.operationalTypeBlocker;
  }

  private syncOperationalBranchWithPrimary(): void {
    if (!this.primaryMemberBranchId) return;
    this.cashierAssignmentDraft.branchId = this.primaryMemberBranchId;
    this.officerAssignmentDraft.branchId = this.primaryMemberBranchId;
  }

  /** Sucursales que puede ver además de la principal: lista aparte y opcional. */
  get additionalMemberBranches(): Branch[] {
    return this.availableBranches.filter(
      (branch) => branch.id !== this.primaryMemberBranchId
    );
  }

  private loadMemberBranches(member: TeamMember): void {
    this.memberBranchesLoading = true;
    forkJoin({
      branches: this.organizationApi.branches(false, 1, 100),
      member: this.organizationApi.memberBranches(member.id)
    }).pipe(finalize(() => {
      this.memberBranchesLoading = false;
      this.cdr.detectChanges();
    })).subscribe({
      next: ({ branches, member: assignment }) => {
        this.availableBranches = activeTeamBranches(branches.items);
        const selection = teamBranchSelection(assignment.assignments);
        this.memberBranchIds = selection.branchIds;
        this.primaryMemberBranchId = selection.primaryBranchId;
        this.savedMemberBranchIds = [...selection.branchIds];
        this.savedPrimaryMemberBranchId = selection.primaryBranchId;
        this.syncOperationalBranchWithPrimary();
        // El backend devuelve también las asignaciones retiradas: son el
        // historial, y nunca se borran al mover a alguien de sucursal.
        this.memberBranchHistory = assignment.assignments
          .filter((item) => !!item.revokedAt);
      },
      error: (error) => {
        this.memberBranchesError = apiErrorMessage(
          error,
          'No pudimos cargar las sucursales del usuario.'
        );
      }
    });
  }

  openReset(member: TeamMember): void {
    if (!this.canResetPassword(member)) return;
    this.editingMember = null;
    this.resettingMember = member;
  }

  onPasswordReset(result: TeamPasswordResetResult): void {
    this.members = updateTeamMemberPasswordRequirement(
      this.members,
      result.membershipId,
      result.mustChangePassword
    );
    this.resettingMember = null;
  }

  openSessions(member: TeamMember): void {
    if (!this.isOwner) return;
    this.sessionMember = member;
  }

  private async saveOperationalFunction(form: NgForm): Promise<void> {
    if (!this.editingMember || this.updating || !this.canManage || !this.canManageOperationalProfile) return;
    if (form.invalid || this.loadingOperationalProfile || !this.operationalChangePending) { form.control.markAllAsTouched(); return; }
    if (this.workplaceBlocker) { this.editError = this.workplaceBlocker; return; }
    this.updating = true;
    try {
      const confirmed = await this.confirmation.ask({title: 'Cambiar función operativa',
        message: `${this.editingMember.name}: ${this.operationalTypeLabel(this.operationalTypeDraft)}.`,
        detail: 'Solo cambia su función operativa. Sus roles, permisos, identidad y horario de acceso se conservan.',
        confirmLabel: 'Guardar función'});
      if (!confirmed) return;
      this.editError = '';
      await new Promise<void>(resolve => this.applyOperationalTypeChange().pipe(switchMap(() => this.fetchPage()), finalize(resolve)).subscribe({
        next: page => { this.applyPage(page); this.editingMember = null; this.toast.success('Función operativa actualizada. Sus roles no cambiaron.'); },
        error: error => { this.editError = apiErrorMessage(error, 'No pudimos cambiar la función operativa.'); }
      }));
    } finally { this.updating = false; this.cdr.markForCheck(); }
  }

  async updateMember(form: NgForm): Promise<void> {
    if (this.editingOperationalOnly) { await this.saveOperationalFunction(form); return; }
    if (!this.editingMember || form.invalid || this.updating) {
      form.control.markAllAsTouched();
      return;
    }
    // El cambio de tipo operativo viaja en el mismo guardado: si le falta un
    // dato, se explica aquí antes de tocar nada.
    if (this.workplaceBlocker) {
      this.editError = this.workplaceBlocker;
      return;
    }
    const membershipId = this.editingMember.id;
    const memberName = this.editingMember.name;
    const roleNames = this.memberRoles(this.editingMember).map(role => role.roleName).join(`, `);
    const confirmed = await this.confirmation.ask({
      title: this.editModel.isActive ? 'Confirmar cambios de acceso' : 'Confirmar desactivación',
      message: this.editModel.isActive
        ? `Se actualizará el perfil de ${memberName}.`
        : `${memberName} dejará de poder entrar a esta empresa.`,
      detail: teamMemberAccessDetail(this.editModel, roleNames),
      confirmLabel: this.editModel.isActive ? 'Guardar cambios' : 'Desactivar acceso',
      tone: this.editModel.isActive ? 'primary' : 'danger'
    });
    if (!confirmed) return;

    this.updating = true;
    this.editError = '';
    const branchChanged = this.branchAssignmentChanged;
    const reason = this.branchAssignmentReason.trim();
    this.cashierAssignmentDraft.reason = reason;
    this.officerAssignmentDraft.reason = reason;
    this.operationalWithdrawalDraft.reason = reason;

    const branchUpdate$: Observable<unknown> = branchChanged
      ? this.organizationApi.updateMemberBranches(
        membershipId,
        teamBranchUpdatePayload(this.memberBranchIds, this.primaryMemberBranchId, reason)
      )
      : of(null);

    branchUpdate$.pipe(
      // La sucursal se guarda primero. Después se relee el perfil porque el
      // backend puede haber cerrado una asignación incompatible; así el
      // cambio de Cajero/Oficial trabaja siempre con el estado canónico.
      switchMap((): Observable<TeamMemberOperationalProfile | null> => branchChanged
        ? this.securityApi.memberOperationalProfile(membershipId)
        : of(this.operationalProfile)),
      tap((profile) => {
        if (!profile) return;
        this.operationalProfile = profile;
        this.resetCashierCodeDraft();
        this.syncOperationalBranchWithPrimary();
      }),
      switchMap(() => {
        // No reenviar un conjunto leído al abrir el diálogo: podría borrar altas
        // concurrentes efectuadas desde Roles. Las adicionales usan el delta común.
        const {roleId: _roleId, additionalRoleIds: _additionalRoles, ...profile} = this.editModel;
        return this.securityApi.updateMember(membershipId, profile);
      }),
      switchMap(() => this.applyOperationalTypeChange()),
      // No se pinta una respuesta intermedia: la tabla vuelve a leer la vista
      // completa ya consolidada de sucursal, roles y funciones operativas.
      switchMap(() => this.fetchPage()),
      finalize(() => {
        this.updating = false;
        this.cdr.detectChanges();
      })
    ).subscribe({
      next: (page) => {
        this.applyPage(page);
        this.editingMember = null;
        this.toast.success('Usuario, sucursal y funciones actualizados correctamente.');
      },
      error: (error) => {
        this.editError = apiErrorMessage(error, 'No pudimos actualizar el acceso.');
      }
    });
  }

  openTransfer(): void {
    if (!this.isOwner) return;
    this.targetMembershipId = '';
    this.transferError = '';
    this.showTransfer = true;
    // Acción excepcional del propietario: solo aquí se necesitan todas las
    // personas activas, y solo mientras el diálogo está abierto.
    this.transferPool = [];
    this.securityApi.users().subscribe({
      next: members => { this.transferPool = members; this.cdr.detectChanges(); },
      error: error => { this.transferError = apiErrorMessage(error, 'No pudimos cargar los candidatos.'); this.cdr.detectChanges(); }
    });
  }

  async transferOwnership(form: NgForm): Promise<void> {
    if (form.invalid || this.transferring) {
      form.control.markAllAsTouched();
      return;
    }
    const target = this.transferPool.find((member) => member.id === this.targetMembershipId);
    if (!target) return;
    const confirmed = await this.confirmation.ask({
      title: 'Transferencia definitiva de propiedad',
      message: `${target.name} pasará a ser el propietario de esta empresa.`,
      detail: 'Tu cuenta cambiará al rol Administrador. El nuevo propietario será quien pueda volver a transferir este control.',
      confirmLabel: 'Transferir propiedad',
      cancelLabel: 'Cancelar',
      tone: 'danger'
    });
    if (!confirmed) return;

    this.transferring = true;
    this.securityApi.transferOwnership(target.id).pipe(
      finalize(() => {
        this.transferring = false;
        this.cdr.detectChanges();
      })
    ).subscribe({
      next: () => {
        this.toast.success(`La propiedad fue transferida a ${target.name}.`);
        window.location.assign('/usuarios');
      },
      error: (error) => {
        this.transferError = apiErrorMessage(error, 'No pudimos transferir la propiedad.');
      }
    });
  }

  initials(name: string): string {
    return teamMemberInitials(name);
  }

  async backdrop(event: MouseEvent): Promise<void> {
    if (!(event.target as HTMLElement).classList.contains('modal-backdrop')) return;
    if (!(await this.unsaved.confirmDiscard())) return;
    this.showForm = false;
    this.showTransfer = false;
    this.closeMemberProfile();
    this.closeEdit();
  }

}
