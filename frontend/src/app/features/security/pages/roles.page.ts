import { PermissionAuditComponent } from '../components/permission-audit.component';
import { RowActionsMenuComponent, type RowAction } from '../../../shared/ui/row-actions-menu.component';
import { RoleMembershipsComponent, type MembershipSnapshot } from '../components/role-memberships.component';
import { CommonModule } from '@angular/common';
import { ChangeDetectorRef, Component, inject, OnInit, ViewChild } from '@angular/core';
import { FormsModule, NgForm } from '@angular/forms';
import { finalize } from 'rxjs';
import {
  LucideLayoutGrid as LayoutGrid,
  LucideTable2 as Table2,
  LucideRows3 as Rows3,
  LucideSearch as Search,
  LucideArrowUpRight as ArrowUpRight,
  LucideCircleAlert as CircleAlert,
  LucideRefreshCw as RefreshCw,
  LucideLockKeyhole as LockKeyhole,
  LucidePencil as Pencil,
  LucidePlus as Plus,
  LucideShieldCheck as ShieldCheck,
  LucideTrash2 as Trash2,
  LucideUsers as Users,
  LucideX as X
} from '@lucide/angular';
import { ConfirmationService } from '../../../core/confirmation.service';
import { IconComponent } from '../../../shared/ui/icon.component';
import { AccessibleDialogDirective } from '../../../shared/ui/accessible-dialog.directive';
import type { PermissionGroup, RoleDefinition } from '../models/security.models';
import { SessionService } from '../../../core/session.service';
import { ToastService } from '../../../core/toast.service';
import { SecurityApiService } from '../data-access/security-api.service';
import { apiErrorMessage } from '../../../shared/utils/ui-error';
import {
  PERMISSION_SCOPES,
  ROLE_FILTERS,
  ROLE_LIST_VIEWS,
  ROLE_LIST_VIEW_STORAGE_KEY,
  filterPermissionCatalog,
  groupSelectionState,
  readRoleListView,
  visiblePermissionCount,
  visibleRoles,
  type PermissionGroupView,
  type PermissionScope,
  type RoleFilter,
  type RoleListView
} from '../domain/roles-page.logic';

import { PageHeaderComponent } from '../../../shared/ui/page-header.component';

@Component({
  standalone: true,
  imports: [PermissionAuditComponent, PageHeaderComponent, CommonModule, FormsModule, IconComponent, AccessibleDialogDirective, RoleMembershipsComponent, RowActionsMenuComponent],
  templateUrl: './roles.page.html',
  styleUrl: './roles.page.scss'
})
export class RolesPage implements OnInit {
  private readonly securityApi = inject(SecurityApiService);
  private readonly confirmation = inject(ConfirmationService);
  private readonly session = inject(SessionService);
  private readonly toast = inject(ToastService);
  private readonly cdr = inject(ChangeDetectorRef);
  readonly icons = {
    LockKeyhole, Pencil, Plus, ShieldCheck, Trash2, Users, X,
    LayoutGrid, Table2, Rows3, Search, ArrowUpRight, CircleAlert, RefreshCw
  };
  readonly listViews = ROLE_LIST_VIEWS;
  readonly viewIcons: Record<
    RoleListView, typeof LayoutGrid | typeof Table2 | typeof Rows3
  > = { CARDS: LayoutGrid, TABLE: Table2, COMPACT: Rows3 };
  readonly filters = ROLE_FILTERS;
  readonly permissionScopes = PERMISSION_SCOPES;

  showPermissionAudit = false;
  get canAuditPermissions(): boolean {
    return this.session.hasPermission('roles.view') && this.session.hasPermission('team.view');
  }
  viewPermissionRole(roleId: string): void {
    const role = this.roles.find(item => item.id === roleId);
    if (role) this.openDetail(role, 'permissions');
  }

  listView: RoleListView = 'CARDS';
  roleFilter: RoleFilter = '';
  roleSearch = '';
  /** Texto con el que se busca dentro del catálogo de permisos. */
  permissionSearch = '';
  permissionScope: PermissionScope = 'ALL';
  /** Grupo abierto en el formulario. Vacío significa todos. */
  activeGroup = '';
  roles: RoleDefinition[] = [];
  permissionCatalog: PermissionGroup[] = [];
  loading = true;
  loadError = '';
  showForm = false;
  saving = false;
  formError = '';
  editingRole: RoleDefinition | null = null;
  detailRole: RoleDefinition | null = null;
  detailSection: 'users' | 'permissions' = 'users';
  membershipPending = false;
  @ViewChild(RoleMembershipsComponent) private detailMembers?: RoleMembershipsComponent;
  private closingDetail = false;
  openDetail(role: RoleDefinition, section: 'users' | 'permissions' = 'users', event?: Event): void {
    if (event?.currentTarget instanceof HTMLElement) event.currentTarget.focus();
    this.detailRole = role; this.detailSection = section;
  }
  async closeDetail(): Promise<void> {
    if (this.membershipPending || this.closingDetail) return;
    this.closingDetail = true;
    try { if (!this.detailMembers || await this.detailMembers.confirmDiscardSelection()) this.detailRole = null; }
    finally { this.closingDetail = false; this.cdr.markForCheck(); }
  }
  async editDetail(role: RoleDefinition): Promise<void> {
    await this.closeDetail(); if (!this.detailRole) this.openEdit(role);
  }
  detailTabKey(event: KeyboardEvent): void {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    this.detailSection = event.key === 'Home' ? 'users' : event.key === 'End' ? 'permissions'
      : this.detailSection === 'users' ? 'permissions' : 'users';
    (event.currentTarget as HTMLElement).querySelector<HTMLButtonElement>(`#role-${this.detailSection}-tab`)?.focus();
  }
  roleActions(role: RoleDefinition): RowAction[] {
    const actions: RowAction[] = [{id: 'members', label: 'Ver usuarios', icon: Users},
      {id: 'permissions', label: 'Ver permisos', icon: ShieldCheck}];
    if (this.canManage && !role.isOwner) {
      actions.push({id: 'duplicate', label: 'Duplicar rol', icon: Plus,
        disabled: !this.canManageRole(role) || !role.permissions.every(permission => this.canGrantPermission(permission)),
        disabledReason: 'Tu acceso no permite conceder todos los permisos de este rol.'});
      actions.push({id: 'edit', label: 'Editar permisos', icon: Pencil, disabled: !this.canManageRole(role),
        disabledReason: 'No puedes administrar permisos superiores a los tuyos.'});
      if (!role.isSystem) actions.push({id: 'delete', label: 'Eliminar rol', icon: Trash2, danger: true,
        disabled: role.userCount > 0 || !this.canManageRole(role),
        disabledReason: role.userCount ? 'Retira o reasigna sus usuarios antes de eliminarlo.' : 'No puedes administrar permisos superiores a los tuyos.'});
    }
    return actions;
  }
  roleAction(action: string, role: RoleDefinition): void {
    if (action === 'members') this.openDetail(role);
    else if (action === 'permissions') this.openDetail(role, 'permissions');
    else if (action === 'duplicate') this.duplicateRole(role);
    else if (action === 'edit') this.openEdit(role);
    else if (action === 'delete') void this.deleteRole(role);
  }
  membershipsChanged(snapshot: MembershipSnapshot): void {
    if (snapshot.roles.length) { this.roles = snapshot.roles; this.detailRole = this.roles.find(r => r.id === this.detailRole?.id) ?? this.detailRole; }
  }
  rolePreset = 'CUSTOM';
  readonly businessOfficerPermissions = ['dashboard.view', 'clients.view', 'loans.view', 'payments.view', 'collections.view', 'agenda.view', 'notifications.view', 'branches.view', 'clients.scope.portfolio', 'portfolio.assigned'];
  readonly complianceConsultationPermissions = ['compliance.view', 'clients.view', 'clients.scope.branches', 'clients.compliance.view', 'branches.view'];
  get canUseBusinessPreset(): boolean { return this.businessOfficerPermissions.every(p => this.canGrantPermission(p)); }
  get canUseCompliancePreset(): boolean {
    return this.complianceConsultationPermissions.every(permission => this.canGrantPermission(permission));
  }
  applyRolePreset(value: string): void {
    if (value === 'BUSINESS_OFFICER' && !this.canUseBusinessPreset) return;
    if (value === 'COMPLIANCE_CONSULTATION' && !this.canUseCompliancePreset) return;
    if (value === 'BUSINESS_OFFICER') {
      this.model = {name: 'Oficial de negocios', description: 'Consulta y seguimiento de la cartera asignada. La función operativa se nombra por separado.', permissions: [...this.businessOfficerPermissions]};
    } else if (value === 'COMPLIANCE_CONSULTATION') {
      this.model = {
        name: 'Cumplimiento · Consulta',
        description: 'Consulta clientes y expedientes de cumplimiento en las sucursales autorizadas.',
        permissions: [...this.complianceConsultationPermissions]
      };
    } else {
      this.model = this.emptyModel();
    }
    this.formError = '';
  }
  model = this.emptyModel();
  private permissionDependencies: Record<string, string[]> = {};
  private ownerOnlyGrantPermissions = new Set<string>();
  confirmingPermissions = false;

  ngOnInit(): void {
    this.listView = readRoleListView(this.readStoredView());
    this.load();
  }

  /** Los roles que se ven: los que pasan el filtro y la búsqueda. */
  get visibleRoles(): RoleDefinition[] {
    return visibleRoles({
      roles: this.roles,
      filter: this.roleFilter,
      search: this.roleSearch,
      permissionLabel: (key) => this.permissionLabel(key)
    });
  }

  setListView(view: RoleListView): void {
    if (view === this.listView) return;
    this.listView = view;
    this.storeView(view);
    if (this.loadError) this.load();
  }

  setFilter(value: RoleFilter): void { this.roleFilter = value; }

  /*
   * El almacenamiento del navegador puede fallar —modo privado, permisos del
   * sitio— y quedarse sin recordar la vista no es motivo para tumbar la
   * pantalla: se sigue con fichas.
   */
  private readStoredView(): string | null {
    try {
      return localStorage.getItem(ROLE_LIST_VIEW_STORAGE_KEY);
    } catch {
      return null;
    }
  }

  private storeView(view: RoleListView): void {
    try {
      localStorage.setItem(ROLE_LIST_VIEW_STORAGE_KEY, view);
    } catch {
      // Preferencia de presentación: perderla no cambia ningún dato.
    }
  }

  // -------------------------------------------------------------------------
  // El buscador de permisos
  // -------------------------------------------------------------------------

  /** El catálogo tal como se enseña: filtrado por texto y por estado. */
  get filteredCatalog(): PermissionGroupView[] {
    const grupos = filterPermissionCatalog({
      catalog: this.permissionCatalog,
      search: this.permissionSearch,
      scope: this.permissionScope,
      isSelected: (key) => this.hasPermission(key)
    });
    return this.activeGroup
      ? grupos.filter((grupo) => grupo.group === this.activeGroup)
      : grupos;
  }

  /** Todos los grupos con sus cuentas, para la navegación lateral. */
  get catalogSummary(): PermissionGroupView[] {
    return filterPermissionCatalog({
      catalog: this.permissionCatalog,
      search: this.permissionSearch,
      scope: this.permissionScope,
      isSelected: (key) => this.hasPermission(key)
    });
  }

  get visiblePermissionCount(): number {
    return visiblePermissionCount(this.filteredCatalog);
  }

  groupState(group: PermissionGroupView): 'NONE' | 'MIXED' | 'ALL' {
    return groupSelectionState(group);
  }

  toggleGroup(group: PermissionGroupView, checked: boolean): Promise<void> {
    const original = this.permissionCatalog.find((item) => item.group === group.group);
    const permissions = original?.permissions.map(({ key }) => key)
      .filter((key) => !checked || this.canGrantPermission(key)) ?? [];
    return this.changePermissions(permissions, checked);
  }

  openGroup(group: string): void {
    this.activeGroup = this.activeGroup === group ? '' : group;
  }

  clearPermissionSearch(): void {
    this.permissionSearch = '';
    this.permissionScope = 'ALL';
    this.activeGroup = '';
  }

  get canManage(): boolean {
    return this.session.hasPermission('roles.manage');
  }

  get canAssignUsers(): boolean {
    return this.session.hasPermission('team.manage');
  }

  get isOwner(): boolean {
    return this.session.session()?.isTenantOwner === true;
  }

  canAssignRole(role: RoleDefinition): boolean {
    return this.canAssignUsers
      && !role.isOwner
      && (this.isOwner || role.permissions.every(
        (permission) => this.session.hasRolePermission(permission)
      ));
  }

  canManageRole(role: RoleDefinition): boolean {
    return this.canManage
      && !role.isOwner
      && (this.isOwner || role.permissions.every(
        (permission) => this.session.hasRolePermission(permission)
      ));
  }

  canGrantPermission(permission: string): boolean {
    return this.isOwner || (!this.ownerOnlyGrantPermissions.has(permission) && this.session.hasRolePermission(permission));
  }

  get detailGroups(): PermissionGroup[] {
    const role = this.detailRole;
    if (!role) return [];
    return this.permissionCatalog.map(group => ({...group,
      permissions: group.permissions.filter(permission => role.permissions.includes(permission.key))
    })).filter(group => group.permissions.length > 0);
  }

  assignUser(role: RoleDefinition): void {
    if (this.canAssignRole(role)) this.openDetail(role);
  }

  get permissionCount(): number {
    return this.permissionCatalog.reduce((total, group) => total + group.permissions.length, 0);
  }

  load(): void {
    this.loading = true;
    this.loadError = '';
    this.securityApi.roles().pipe(
      finalize(() => {
        this.loading = false;
        this.cdr.detectChanges();
      })
    ).subscribe({
      next: (response) => {
        this.roles = response.roles;
        this.permissionCatalog = response.permissionCatalog;
        this.permissionDependencies = response.permissionDependencies ?? {};
        this.ownerOnlyGrantPermissions = new Set(response.ownerOnlyGrantPermissions);
      },
      error: (error) => {
        this.loadError = apiErrorMessage(error, 'No pudimos cargar los roles.');
      }
    });
  }

  openCreate(): void {
    if (!this.canManage) return;
    this.editingRole = null;
    this.rolePreset = 'CUSTOM';
    this.model = this.emptyModel();
    this.formError = '';
    // El buscador no arrastra lo de la vez anterior: abrir en «Seleccionados»
    // con un rol nuevo enseñaría una lista vacía sin decir por qué.
    this.clearPermissionSearch();
    this.showForm = true;
  }

  duplicateRole(role: RoleDefinition): void {
    if (!this.canManageRole(role) || !role.permissions.every(permission => this.canGrantPermission(permission))) return;
    this.openCreate();
    this.model = {
      name: `Copia de ${role.name}`.slice(0, 80),
      description: role.description ?? '',
      permissions: [...role.permissions]
    };
  }

  openEdit(role: RoleDefinition): void {
    if (!this.canManageRole(role)) return;
    this.editingRole = role;
    this.model = {
      name: role.name,
      description: role.description ?? '',
      permissions: [...role.permissions]
    };
    this.formError = '';
    this.clearPermissionSearch();
    this.showForm = true;
  }

  closeForm(): void {
    if (this.saving || this.confirmingPermissions) return;
    this.showForm = false;
    this.editingRole = null;
    this.formError = '';
  }

  hasPermission(permission: string): boolean {
    return this.model.permissions.includes(permission);
  }

  togglePermissionFromInput(event: Event, permission: string): void {
    const input = event.target as HTMLInputElement;
    const checked = input.checked;
    input.checked = this.hasPermission(permission);
    void this.togglePermission(permission, checked);
  }

  toggleGroupFromInput(event: Event, group: PermissionGroupView): void {
    const input = event.target as HTMLInputElement;
    const checked = input.checked;
    const state = this.groupState(group);
    input.checked = state === 'ALL';
    input.indeterminate = state === 'MIXED';
    void this.toggleGroup(group, checked);
  }

  togglePermission(permission: string, checked: boolean): Promise<void> {
    return this.changePermissions([permission], checked);
  }

  selectAll(): Promise<void> {
    const permissions = this.permissionCatalog.flatMap((group) =>
      group.permissions.map(({ key }) => key).filter((key) => this.canGrantPermission(key))
    );
    return this.changePermissions(permissions, true);
  }

  clearAll(): void {
    if (!this.confirmingPermissions) {
      this.model.permissions = [];
      this.formError = '';
    }
  }

  private dependenciesFor(permissions: readonly string[]): Set<string> {
    const required = new Set(permissions);
    for (const permission of required) {
      for (const dependency of this.permissionDependencies[permission] ?? []) required.add(dependency);
    }
    return required;
  }

  private async changePermissions(permissions: string[], checked: boolean): Promise<void> {
    if (this.saving || this.confirmingPermissions) return;
    this.formError = '';
    if (!checked) {
      const removed = new Set(permissions);
      this.model.permissions = this.model.permissions.filter((permission) =>
        ![...this.dependenciesFor([permission])].some((key) => removed.has(key))
      );
      return;
    }
    if (permissions.some((key) => !this.canGrantPermission(key))) return;
    const requested = new Set([...this.model.permissions, ...permissions]);
    const model = this.model;
    if (await this.addRequiredPermissions(requested)) model.permissions = [...requested];
    this.cdr.markForCheck();
  }

  private async addRequiredPermissions(selected: Set<string>): Promise<boolean> {
    const missing = [...this.dependenciesFor([...selected])].filter((key) => !selected.has(key));
    if (!missing.length) return true;
    const blocked = missing.filter((key) => !this.canGrantPermission(key));
    if (blocked.length) {
      this.formError = 'Tu acceso no permite conceder estos permisos requeridos: '
        + blocked.map((key) => this.permissionLabel(key)).join(', ') + '.';
      return false;
    }
    this.confirmingPermissions = true;
    try {
      const confirmed = await this.confirmation.ask({
        title: 'Añadir permisos requeridos',
        message: 'Para usar los permisos seleccionados, este rol también necesita los siguientes. Revisa el alcance antes de añadirlos.',
        summary: missing.map((key) => ({ label: this.permissionLabel(key), value: 'Requerido' })),
        confirmLabel: 'Añadir y continuar'
      });
      if (confirmed) missing.forEach((key) => selected.add(key));
      return confirmed;
    } finally {
      this.confirmingPermissions = false;
      this.cdr.markForCheck();
    }
  }

  async save(form: NgForm): Promise<void> {
    if (form.invalid || this.saving || this.confirmingPermissions) {
      form.control.markAllAsTouched();
      return;
    }
    this.formError = '';
    const selected = new Set(this.model.permissions);
    if (!(await this.addRequiredPermissions(selected))) return;
    this.model.permissions = [...selected];
    const isEditing = Boolean(this.editingRole);
    const previous = new Set(this.editingRole?.permissions ?? []);
    const next = new Set(this.model.permissions);
    const added = [...next].filter(permission => !previous.has(permission));
    const removed = [...previous].filter(permission => !next.has(permission));
    const confirmed = await this.confirmation.ask({
      title: isEditing ? 'Confirmar cambios del rol' : 'Confirmar nuevo rol',
      message: isEditing
        ? `Los permisos de ${this.model.name} cambiarán para todos sus usuarios.`
        : `Se creará el rol ${this.model.name} en esta empresa.`,
      detail: `${this.model.permissions.length} permisos seleccionados`,
      ...(this.editingRole ? { summary: [
        { label: 'Usuarios asignados', value: String(this.editingRole.userCount) },
        { label: 'Permisos agregados', value: added.map(key => this.permissionLabel(key)).join(', ') || 'Ninguno' },
        { label: 'Permisos retirados', value: removed.map(key => this.permissionLabel(key)).join(', ') || 'Ninguno' }
      ] } : {}),
      confirmLabel: isEditing ? 'Guardar cambios' : 'Crear rol'
    });
    if (!confirmed) return;

    this.saving = true;
    this.formError = '';
    const request = this.editingRole
      ? this.securityApi.updateRole(this.editingRole.id, this.model)
      : this.securityApi.createRole(this.model);
    request.pipe(
      finalize(() => {
        this.saving = false;
        this.cdr.detectChanges();
      })
    ).subscribe({
      next: (saved) => {
        this.roles = this.editingRole
          ? this.roles.map((role) => role.id === saved.id ? saved : role)
          : [...this.roles, saved];
        this.showForm = false;
        this.editingRole = null;
        this.toast.success(isEditing ? 'Rol actualizado correctamente.' : 'Rol creado correctamente.');
      },
      error: (error) => {
        this.formError = apiErrorMessage(error, 'No pudimos guardar el rol.');
      }
    });
  }

  async deleteRole(role: RoleDefinition): Promise<void> {
    if (!this.canManage || role.isOwner || role.isSystem || role.userCount > 0) return;
    const confirmed = await this.confirmation.ask({
      title: 'Eliminar rol',
      message: `Se eliminará definitivamente el rol ${role.name}.`,
      detail: 'Esta acción no se puede deshacer.',
      confirmLabel: 'Eliminar rol',
      tone: 'danger'
    });
    if (!confirmed) return;
    this.securityApi.deleteRole(role.id).subscribe({
      next: () => {
        this.roles = this.roles.filter((item) => item.id !== role.id);
        this.toast.success('Rol eliminado correctamente.');
        this.cdr.detectChanges();
      },
      error: (error) => {
        this.toast.error(apiErrorMessage(error, 'No pudimos eliminar el rol.'));
        this.cdr.detectChanges();
      }
    });
  }

  /** Cómo se llama esta familia de rol en pantalla. */
  roleKind(role: RoleDefinition): string {
    if (role.isOwner) return 'PROTEGIDO';
    return role.isSystem ? 'ROL BASE' : 'PERSONALIZADO';
  }

  /** Una línea que resume hasta dónde llega el rol. */
  roleScope(role: RoleDefinition): string {
    if (role.isOwner) return 'Acceso total';
    if (!role.permissions.length) return 'Sin permisos asignados';
    const primero = this.permissionLabel(role.permissions[0]);
    return role.permissions.length === 1
      ? primero
      : `${primero} y ${role.permissions.length - 1} permisos más`;
  }

  resetRoleFilters(): void {
    this.roleSearch = '';
    this.roleFilter = '';
  }

  permissionLabel(key: string): string {
    for (const group of this.permissionCatalog) {
      const permission = group.permissions.find((item) => item.key === key);
      if (permission) return permission.label;
    }
    return key;
  }

  backdrop(event: MouseEvent): void {
    if ((event.target as HTMLElement).classList.contains('modal-backdrop')) this.closeForm();
  }



  private emptyModel() {
    return { name: '', description: '', permissions: [] as string[] };
  }
}
