import { CommonModule } from '@angular/common';
import { ChangeDetectorRef, Component, inject, OnInit } from '@angular/core';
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
import type { PermissionGroup, RoleDefinition, TeamMember } from '../models/security.models';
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
  imports: [PageHeaderComponent, CommonModule, FormsModule, IconComponent, AccessibleDialogDirective],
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
  assigningRole: RoleDefinition | null = null;
  assignableMembers: TeamMember[] = [];
  assignmentSearch = '';
  selectedMembershipId = '';
  assignmentLoading = false;
  assignmentSaving = false;
  assignmentError = '';
  model = this.emptyModel();
  private readonly permissionDependencies: Record<string, string[]> = {
    'clients.create': ['clients.view'],
    'clients.edit': ['clients.view'],
    'clients.approve': ['clients.view'],
    'clients.reopen': ['clients.view', 'clients.edit'],
    'clients.archive': ['clients.view'],
    'clients.anonymize': ['clients.view'],
    'clients.purge': ['clients.view'],
    'clients.assign': ['clients.view', 'team.view'],
    'portfolio.assigned': ['clients.view', 'loans.view', 'payments.view'],
    'loans.create': ['loans.view', 'clients.view'],
    'loans.edit': ['loans.view'],
    'loans.approve': ['loans.view'],
    'loans.contracts.view': ['loans.view'],
    'loans.contracts.manage': ['loans.contracts.view'],
    'loans.contracts.archive': ['loans.contracts.view'],
    'loans.disburse': ['loans.view', 'loans.contracts.view'],
    'loans.audit.view': ['loans.view'],
    'payments.create': ['payments.view', 'loans.view'],
    'payments.void': ['payments.view', 'loans.view'],
    'team.manage': ['team.view'],
    'team.password.reset': ['team.view'],
    'roles.manage': ['roles.view']
  };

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

  /**
   * Marca o desmarca un grupo entero.
   *
   * Con doce permisos de caja, darlos uno a uno son doce clics y una
   * oportunidad de saltarse uno sin notarlo. Al marcar pasa por
   * `togglePermission`, así que las dependencias se arrastran igual.
   */
  toggleGroup(group: PermissionGroupView, checked: boolean): void {
    const original = this.permissionCatalog
      .find((item) => item.group === group.group);
    for (const permission of original?.permissions ?? []) {
      this.togglePermission(permission.key, checked);
    }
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
    return this.session.session()?.roleCode === 'OWNER';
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
    return this.isOwner || this.session.hasRolePermission(permission);
  }

  get filteredAssignableMembers(): TeamMember[] {
    const query = this.assignmentSearch.trim().toLowerCase();
    if (!query) return this.assignableMembers;
    return this.assignableMembers.filter((member) => [
      member.name, member.email, member.username, member.roleName,
      ...(member.roles ?? []).map((role) => role.roleName)
    ].join(' ').toLowerCase().includes(query));
  }

  assignUser(role: RoleDefinition): void {
    if (!this.canAssignRole(role)) return;
    this.assigningRole = role;
    this.assignableMembers = [];
    this.assignmentSearch = '';
    this.selectedMembershipId = '';
    this.assignmentError = '';
    this.assignmentLoading = true;
    this.securityApi.users().pipe(finalize(() => {
      this.assignmentLoading = false;
      this.cdr.detectChanges();
    })).subscribe({
      next: (members) => {
        this.assignableMembers = members.filter((member) =>
          member.isActive
          && member.roleCode !== 'OWNER'
          && member.roleId !== role.id
          && !(member.roles ?? []).some((assigned) => assigned.roleId === role.id)
        );
      },
      error: (error) => {
        this.assignmentError = apiErrorMessage(error, 'No pudimos cargar los usuarios disponibles.');
      }
    });
  }

  closeAssignment(): void {
    if (this.assignmentSaving) return;
    this.assigningRole = null;
    this.assignableMembers = [];
    this.assignmentSearch = '';
    this.selectedMembershipId = '';
    this.assignmentError = '';
  }

  saveAssignment(): void {
    const role = this.assigningRole;
    const member = this.assignableMembers.find((item) => item.id === this.selectedMembershipId);
    if (!role || !member || this.assignmentSaving) return;

    const additionalRoleIds = (member.roles ?? [])
      .filter((assigned) => !assigned.isPrimary)
      .map((assigned) => assigned.roleId);
    if (!additionalRoleIds.includes(role.id)) additionalRoleIds.push(role.id);

    this.assignmentSaving = true;
    this.assignmentError = '';
    this.securityApi.updateMember(member.id, { additionalRoleIds }).pipe(finalize(() => {
      this.assignmentSaving = false;
      this.cdr.detectChanges();
    })).subscribe({
      next: () => {
        this.roles = this.roles.map((item) =>
          item.id === role.id ? { ...item, userCount: item.userCount + 1 } : item
        );
        this.toast.success(`${role.name} fue asignado a ${member.name}.`);
        this.assigningRole = null;
        this.assignableMembers = [];
        this.selectedMembershipId = '';
      },
      error: (error) => {
        this.assignmentError = apiErrorMessage(error, 'No pudimos asignar el rol.');
      }
    });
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
      },
      error: (error) => {
        this.loadError = apiErrorMessage(error, 'No pudimos cargar los roles.');
      }
    });
  }

  openCreate(): void {
    if (!this.canManage) return;
    this.editingRole = null;
    this.model = this.emptyModel();
    this.formError = '';
    // El buscador no arrastra lo de la vez anterior: abrir en «Seleccionados»
    // con un rol nuevo enseñaría una lista vacía sin decir por qué.
    this.clearPermissionSearch();
    this.showForm = true;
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
    if (this.saving) return;
    this.showForm = false;
    this.editingRole = null;
    this.formError = '';
  }

  hasPermission(permission: string): boolean {
    return this.model.permissions.includes(permission);
  }

  togglePermission(permission: string, checked: boolean): void {
    if (checked && !this.canGrantPermission(permission)) return;
    if (checked) {
      this.model.permissions = [
        ...new Set([
          ...this.model.permissions,
          permission,
          ...(this.permissionDependencies[permission] ?? [])
        ])
      ];
      return;
    }
    const dependants = Object.entries(this.permissionDependencies)
      .filter(([, dependencies]) => dependencies.includes(permission))
      .map(([key]) => key);
    this.model.permissions = this.model.permissions.filter(
      (item) => item !== permission && !dependants.includes(item)
    );
  }

  selectAll(): void {
    this.model.permissions = this.permissionCatalog.flatMap((group) =>
      group.permissions
        .map((permission) => permission.key)
        .filter((permission) => this.canGrantPermission(permission))
    );
  }

  clearAll(): void {
    this.model.permissions = [];
  }

  async save(form: NgForm): Promise<void> {
    if (form.invalid || this.saving) {
      form.control.markAllAsTouched();
      return;
    }
    const isEditing = Boolean(this.editingRole);
    const confirmed = await this.confirmation.ask({
      title: isEditing ? 'Confirmar cambios del rol' : 'Confirmar nuevo rol',
      message: isEditing
        ? `Los permisos de ${this.model.name} cambiarán para todos sus usuarios.`
        : `Se creará el rol ${this.model.name} en esta empresa.`,
      detail: `${this.model.permissions.length} permisos seleccionados`,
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

  assignmentBackdrop(event: MouseEvent): void {
    if ((event.target as HTMLElement).classList.contains('modal-backdrop')) this.closeAssignment();
  }

  private emptyModel() {
    return { name: '', description: '', permissions: [] as string[] };
  }
}
