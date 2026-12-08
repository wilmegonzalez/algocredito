import { EconomicGroupLinkComponent } from '../../../shared/components/economic-group-link.component';
import { CommonModule } from '@angular/common';
import { Component, EventEmitter, Input, Output, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import {
  LucideArchive as Archive,
  LucideArrowUpRight as ArrowUpRight,
  LucideCheck as Check,
  LucideCircleAlert as CircleAlert,
  LucideLandmark as Landmark,
  LucideLayoutGrid as LayoutGrid,
  LucideMail as Mail,
  LucidePencil as Pencil,
  LucidePhone as Phone,
  LucidePlus as Plus,
  LucideRefreshCw as RefreshCw,
  LucideRotateCcw as RotateCcw,
  LucideRows3 as Rows3,
  LucideSearch as Search,
  LucideTable2 as Table2,
  LucideUndo2 as Undo2,
  LucideUsers as Users,
  LucideX as X
} from '@lucide/angular';
import { IconComponent } from '../../../shared/ui/icon.component';
import { StatusBadgeComponent } from '../../../shared/ui/status-badge.component';
import { PageHeaderComponent } from '../../../shared/ui/page-header.component';
import {
  RowActionsMenuComponent,
  type RowAction
} from '../../../shared/ui/row-actions-menu.component';
import { PaginationBarComponent } from '../../../shared/ui/pagination-bar.component';
import {
  CLIENT_APPROVAL_FILTERS,
  CLIENT_LIST_VIEWS,
  CLIENT_LIST_VIEW_STORAGE_KEY,
  CLIENT_PAGE_SIZES,
  readClientListView,
  type ClientApprovalFilter,
  type ClientListView
} from '../domain/clients-list.logic';
import {
  canAssignLoanToClient,
  canReopenClient,
  canReviewClient,
  clientActiveCreditLabel,
  clientApprovalLabel,
  clientInitials
} from '../domain/clients-page.logic';
import type { ClientLoanPolicies, ClientReviewAction } from '../domain/clients-page.types';
import type { Client, ClientAssignee } from '../models/customers.models';
import { clientDisplayName } from '../../../shared/format/client-name';

export interface ClientAssignmentRequest {
  client: Client;
  assigneeId: string;
  select: HTMLSelectElement;
}

export interface ClientReviewRequest {
  client: Client;
  action: ClientReviewAction;
}

@Component({
  selector: 'app-clients-overview',
  standalone: true,
  imports: [
    EconomicGroupLinkComponent,
    CommonModule,
    FormsModule,
    RouterLink,
    IconComponent,
    PageHeaderComponent,
    PaginationBarComponent,
    RowActionsMenuComponent,
    StatusBadgeComponent
  ],
  templateUrl: './clients-overview.component.html',
  styleUrl: './clients-overview.component.scss'
})
export class ClientsOverviewComponent {
  private readonly router = inject(Router);

  @Input({ required: true }) clients: readonly Client[] = [];
  @Input({ required: true }) assignees: readonly ClientAssignee[] = [];
  @Input({ required: true }) search = '';
  @Input({ required: true }) includeArchived = false;
  @Input({ required: true }) loading = false;
  @Input({ required: true }) loadError = '';
  @Input({ required: true }) canCreate = false;
  @Input({ required: true }) canEdit = false;
  @Input({ required: true }) canApprove = false;
  @Input({ required: true }) canReopenPermission = false;
  @Input({ required: true }) canManageLifecycle = false;
  @Input({ required: true }) canAssign = false;
  @Input({ required: true }) canCreateLoan = false;
  @Input({ required: true }) currentRole: string | undefined;
  @Input() assignedPortfolioOnly = false;
  @Input({ required: true }) currentUserId: string | undefined;
  @Input({ required: true }) loanPolicies: ClientLoanPolicies | undefined;
  @Input({ required: true }) organizationCurrency = 'DOP';
  @Input() page = 1;
  @Input() totalPages = 1;
  /** Clientes que cumplen el filtro, no los de esta página. */
  @Input() total = 0;
  @Input() pageSize = 25;
  @Input() approval: ClientApprovalFilter = '';
  /** K1: '' (todos), 'PERSON' o 'COMPANY'. */
  @Input() partyType: '' | 'PERSON' | 'COMPANY' = '';

  @Output() readonly pageChange = new EventEmitter<number>();
  @Output() readonly searchChange = new EventEmitter<string>();
  @Output() readonly includeArchivedChange = new EventEmitter<boolean>();
  @Output() readonly createRequested = new EventEmitter<void>();
  @Output() readonly retryRequested = new EventEmitter<void>();
  @Output() readonly editRequested = new EventEmitter<Client>();
  @Output() readonly approvalRequested = new EventEmitter<Client>();
  @Output() readonly reviewRequested = new EventEmitter<ClientReviewRequest>();
  @Output() readonly lifecycleRequested = new EventEmitter<Client>();
  @Output() readonly assignmentRequested = new EventEmitter<ClientAssignmentRequest>();
  @Output() readonly approvalFilterChange = new EventEmitter<ClientApprovalFilter>();
  @Output() readonly partyTypeChange = new EventEmitter<'' | 'PERSON' | 'COMPANY'>();
  @Output() readonly pageSizeChange = new EventEmitter<number>();

  readonly icons = {
    Archive, Landmark, Mail, Pencil, Phone, Plus, Search, Users,
    LayoutGrid, Table2, Rows3, ArrowUpRight, CircleAlert, RefreshCw
  };
  readonly approvalLabel = clientApprovalLabel;
  readonly initials = clientInitials;
  readonly listViews = CLIENT_LIST_VIEWS;
  readonly viewIcons: Record<
    ClientListView, typeof LayoutGrid | typeof Table2 | typeof Rows3
  > = { CARDS: LayoutGrid, TABLE: Table2, COMPACT: Rows3 };
  readonly approvalFilters = CLIENT_APPROVAL_FILTERS;
  readonly pageSizes = CLIENT_PAGE_SIZES;

  /** Cómo se enseña el directorio. Es una preferencia de quien mira. */
  listView: ClientListView = readClientListView(this.leerVista());

  setListView(view: ClientListView): void {
    if (view === this.listView) return;
    this.listView = view;
    try {
      localStorage.setItem(CLIENT_LIST_VIEW_STORAGE_KEY, view);
    } catch {
      // Preferencia de presentación: perderla no cambia ningún dato.
    }
  }

  /*
   * El almacenamiento del navegador puede fallar —modo privado, permisos del
   * sitio— y quedarse sin recordar la vista no es motivo para no dibujar la
   * pantalla: se sigue con la tabla.
   */
  private leerVista(): string | null {
    try {
      return localStorage.getItem(CLIENT_LIST_VIEW_STORAGE_KEY);
    } catch {
      return null;
    }
  }

  /** Bajo el nombre: «Empresa» y su nombre comercial, o la ocupación de una persona. */
  subtitle(client: Client): string {
    if (client.partyType === 'COMPANY') return client.tradeName ? `Empresa · ${client.tradeName}` : 'Empresa';
    return client.occupation || 'Sin ocupación registrada';
  }

  documentLabel(client: Client): string {
    if (client.documentType === 'RNC') return 'RNC';
    return client.documentType === 'PASSPORT' ? `Pasaporte · ${client.issuingCountry || 'Sin país'}` : 'Cédula';
  }

  /** El nombre completo, que se repite en las tres vistas. */
  fullName(client: Client): string {
    return clientDisplayName(client);
  }

  /**
   * Lo que se puede hacer con un cliente, en un solo menú.
   *
   * Antes eran hasta siete controles sueltos por fila —dos de ellos con texto
   * largo— que se envolvían a una segunda línea y dejaban el lápiz colgando
   * debajo del archivador. Con los nombres escritos dentro del menú no hay que
   * adivinar qué hace cada icono, y la fila deja de crecer según el estado de
   * aprobación de quien la ocupe.
   */
  actionsFor(client: Client): RowAction[] {
    const actions: RowAction[] = [
      { id: 'open', label: 'Ver ficha', icon: ArrowUpRight }
    ];
    if (this.canAssignLoan(client)) {
      actions.push({ id: 'loan', label: 'Asignar préstamo', icon: Landmark });
    }
    if (this.canReview(client)) {
      actions.push({ id: 'approve', label: 'Aprobar cliente', icon: Check });
      if (client.approvalStatus === 'PENDING_APPROVAL') {
        actions.push({ id: 'return', label: 'Devolver para corrección', icon: Undo2 });
      }
      actions.push({ id: 'reject', label: 'Rechazar cliente', icon: X, danger: true });
    }
    if (this.canReopen(client)) {
      actions.push({ id: 'reopen', label: 'Reabrir solicitud', icon: RotateCcw });
    }
    if (this.canEdit) {
      actions.push({
        id: 'edit',
        label: 'Editar cliente',
        icon: Pencil,
        // Se enseña desactivado con su motivo: que desaparezca sin explicación
        // hace pensar que la aplicación se ha equivocado.
        disabled: client.isArchived || client.isAnonymized,
        disabledReason: client.isAnonymized
          ? 'Un cliente anonimizado ya no se puede editar'
          : 'Restaura el cliente archivado antes de editarlo'
      });
    }
    if (this.canManageLifecycle) {
      actions.push({
        id: 'lifecycle',
        label: client.isArchived ? 'Restaurar o eliminar' : 'Archivar o eliminar',
        icon: Archive,
        danger: true
      });
    }
    return actions;
  }

  runAction(action: string, client: Client): void {
    switch (action) {
      case 'open':
        void this.router.navigate(['/clientes', client.id]);
        return;
      case 'loan':
        void this.router.navigate(['/prestamos'], {
          queryParams: { clientId: client.id, returnTo: '/clientes' }
        });
        return;
      case 'approve': this.approvalRequested.emit(client); return;
      case 'return':
        this.reviewRequested.emit({ client, action: 'RETURN' });
        return;
      case 'reject':
        this.reviewRequested.emit({ client, action: 'REJECT' });
        return;
      case 'reopen':
        this.reviewRequested.emit({ client, action: 'REOPEN' });
        return;
      case 'edit': this.editRequested.emit(client); return;
      case 'lifecycle': this.lifecycleRequested.emit(client); return;
    }
  }

  canAssignLoan(client: Client): boolean {
    return canAssignLoanToClient(client, this.canCreateLoan, this.loanPolicies);
  }

  canReview(client: Client): boolean {
    return canReviewClient(
      client,
      this.canApprove,
      this.currentRole,
      this.currentUserId
    );
  }

  canReopen(client: Client): boolean {
    return canReopenClient(client, this.canReopenPermission);
  }

  activeCredit(client: Client): string {
    return clientActiveCreditLabel(client, this.organizationCurrency);
  }

  changeArchived(): void {
    this.includeArchivedChange.emit(this.includeArchived);
  }

  assign(client: Client, assigneeId: string, select: HTMLSelectElement): void {
    this.assignmentRequested.emit({ client, assigneeId, select });
  }
}
