import { clientScopeIsAssigned } from '../../../shared/utils/client-access';
import { money } from '../../../shared/format/number-format';
import { CommonModule } from '@angular/common';
import { REASON_MIN_LENGTH } from '../../../shared/utils/reason';
import { ChangeDetectorRef, Component, inject, OnInit } from '@angular/core';
import { FormsModule, NgForm } from '@angular/forms';
import { RouterLink } from '@angular/router';
import {
  LucideArchive as Archive,
  LucideBuilding2 as Building2,
  LucideCrown as Crown,
  LucidePencil as Pencil,
  LucidePlus as Plus,
  LucidePower as Power,
  LucideRotateCcw as RotateCcw,
  LucideUsers as Users,
  LucideX as X
} from '@lucide/angular';
import { catchError, finalize, forkJoin, of } from 'rxjs';
import { AccessibleDialogDirective } from '../../../shared/ui/accessible-dialog.directive';
import { IconComponent } from '../../../shared/ui/icon.component';
import type { Branch, BranchMetric } from '../models/organization.models';
import { SessionService } from '../../../core/session.service';
import { ToastService } from '../../../core/toast.service';
import { OrganizationApiService } from '../data-access/organization-api.service';
import { apiErrorMessage } from '../../../shared/utils/ui-error';

type BranchAction = 'ACTIVATE' | 'DEACTIVATE' | 'ARCHIVE' | 'MAIN';

import { PageHeaderComponent } from '../../../shared/ui/page-header.component';
import { ConfirmationService } from '../../../core/confirmation.service';
import { StatusBadgeComponent } from '../../../shared/ui/status-badge.component';
import { EmptyStateComponent } from '../../../shared/ui/empty-state.component';

@Component({
  standalone: true,
  imports: [StatusBadgeComponent, EmptyStateComponent, PageHeaderComponent, CommonModule, FormsModule, RouterLink, IconComponent, AccessibleDialogDirective],
  templateUrl: './branches.page.html',
  styleUrl: './branches.page.scss'
})
export class BranchesPage implements OnInit {
  readonly reasonMin = REASON_MIN_LENGTH;
  private readonly organizationApi = inject(OrganizationApiService);
  private readonly confirmation = inject(ConfirmationService);
  readonly session = inject(SessionService);
  private readonly toast = inject(ToastService);
  private readonly cdr = inject(ChangeDetectorRef);
  readonly icons = { Archive, Building2, Crown, Pencil, Plus, Power, RotateCcw, Users, X };
  branches: Branch[] = [];
  branchMetrics: BranchMetric[] = [];
  loading = true;
  saving = false;
  error = '';
  formError = '';
  showForm = false;
  editing: Branch | null = null;
  pendingAction: BranchAction | null = null;
  actionBranch: Branch | null = null;
  actionReason = '';
  model = this.emptyModel();

  get canManage(): boolean {
    return this.session.hasPermission('branches.manage');
  }

  get canViewMetrics(): boolean {
    return this.session.hasPermission('branches.reports.view');
  }

  get canOpenMetricsReport(): boolean {
    return this.canViewMetrics && this.session.hasPermission('reports.view') && !clientScopeIsAssigned(this.session.session()?.permissions);
  }

  get canOpenSavingsReport(): boolean {
    return this.canOpenMetricsReport && this.session.hasPermission('accounts.view');
  }

  get canOpenClientHistory(): boolean {
    return this.canViewMetrics && this.session.hasPermission('reports.view') && this.session.hasPermission('clients.view');
  }

  get actionTitle(): string {
    return ({
      ACTIVATE: 'Activar sucursal',
      DEACTIVATE: 'Desactivar sucursal',
      ARCHIVE: 'Archivar sucursal',
      MAIN: 'Establecer como principal'
    } as Record<BranchAction, string>)[this.pendingAction!];
  }

  get actionExplanation(): string {
    return this.pendingAction === 'ARCHIVE'
      ? 'Se conservará todo el historial. La sucursal dejará de aceptar operaciones nuevas.'
      : this.pendingAction === 'MAIN'
        ? 'La sucursal principal anterior conservará sus operaciones e historial.'
        : 'El cambio no modifica clientes, préstamos ni pagos históricos.';
  }

  ngOnInit(): void {
    this.load();
  }

  load(): void {
    this.loading = true;
    this.error = '';
    forkJoin({
      branches: this.organizationApi.branches(this.canManage),
      metrics: this.canViewMetrics
        ? this.organizationApi.branchMetrics().pipe(catchError(() => of([] as BranchMetric[])))
        : of([] as BranchMetric[])
    }).pipe(
      finalize(() => {
        this.loading = false;
        this.cdr.detectChanges();
      })
    ).subscribe({
      next: ({ branches, metrics }) => {
        this.branches = branches.items;
        this.branchMetrics = metrics;
      },
      error: (error) => this.error = apiErrorMessage(error, 'No pudimos cargar las sucursales.')
    });
  }

  openCreate(): void {
    this.editing = null;
    this.model = this.emptyModel();
    this.formError = '';
    this.showForm = true;
  }

  openEdit(branch: Branch): void {
    this.editing = branch;
    this.model = {
      code: branch.code,
      name: branch.name,
      description: branch.description ?? '',
      phone: branch.phone ?? '',
      email: branch.email ?? '',
      address: branch.address ?? '',
      province: branch.province ?? '',
      municipality: branch.municipality ?? '',
      sector: branch.sector ?? '',
      currency: branch.currency,
      timezone: branch.timezone
    };
    this.formError = '';
    this.showForm = true;
  }

  closeForm(): void {
    if (this.saving) return;
    this.showForm = false;
  }

  backdrop(event: MouseEvent): void {
    if (event.target === event.currentTarget) this.closeForm();
  }

  save(form: NgForm): void {
    if (form.invalid || this.saving) {
      form.control.markAllAsTouched();
      this.formError = 'Completa los campos obligatorios correctamente.';
      return;
    }
    this.saving = true;
    this.formError = '';
    const request = this.editing
      ? this.organizationApi.updateBranch(this.editing.id, this.model)
      : this.organizationApi.createBranch(this.model);
    request.pipe(finalize(() => {
      this.saving = false;
      this.cdr.detectChanges();
    })).subscribe({
      next: () => {
        this.showForm = false;
        this.toast.success(this.editing ? 'Sucursal actualizada.' : 'Sucursal creada.');
        this.load();
      },
      error: (error) => {
        this.formError = apiErrorMessage(error, 'No pudimos guardar la sucursal.');
      }
    });
  }

  openAction(branch: Branch, action: BranchAction): void {
    this.actionBranch = branch;
    this.pendingAction = action;
    this.actionReason = '';
    this.formError = '';
  }

  closeAction(): void {
    if (this.saving) return;
    this.pendingAction = null;
    this.actionBranch = null;
  }

  async confirmAction(): Promise<void> {
    if (!this.actionBranch || !this.pendingAction || this.actionReason.trim().length < REASON_MIN_LENGTH || this.saving) return;
    // Cambiar la sucursal principal o desactivar una mueve dónde opera la
    // gente: no es un ajuste de formulario.
    const principal = this.pendingAction === 'MAIN';
    const confirmado = await this.confirmation.ask({
      title: principal ? 'Confirmar sucursal principal' : 'Confirmar cambio de estado',
      message: principal
        ? `${this.actionBranch.name} pasará a ser la sucursal principal.`
        : `Se cambiará el estado de ${this.actionBranch.name}.`,
      detail: principal
        ? 'La principal recibe las operaciones sin sucursal explícita.'
        : 'Una sucursal inactiva deja de admitir operaciones nuevas.',
      confirmLabel: principal ? 'Hacer principal' : 'Cambiar estado',
      tone: principal ? 'primary' : 'danger'
    });
    if (!confirmado) return;
    this.saving = true;
    const request = this.pendingAction === 'MAIN'
      ? this.organizationApi.makeMainBranch(this.actionBranch.id, this.actionReason.trim())
      : this.organizationApi.changeBranchStatus(
        this.actionBranch.id,
        this.pendingAction,
        this.actionReason.trim()
      );
    request.pipe(finalize(() => {
      this.saving = false;
      this.cdr.detectChanges();
    })).subscribe({
      next: () => {
        this.toast.success('Cambio de sucursal aplicado.');
        this.pendingAction = null;
        this.actionBranch = null;
        this.load();
      },
      error: (error) => this.formError = apiErrorMessage(error, 'No pudimos aplicar el cambio.')
    });
  }

  statusLabel(status: Branch['status']): string {
    return ({ ACTIVE: 'Activa', INACTIVE: 'Inactiva', ARCHIVED: 'Archivada' })[status];
  }

  location(branch: Branch): string {
    return [branch.sector, branch.municipality, branch.province].filter(Boolean).join(', ')
      || branch.address
      || 'Sin registrar';
  }

  metricFor(branch: Branch): BranchMetric | undefined {
    return this.branchMetrics.find((metric) => metric.id === branch.id);
  }

  formatMoney(amount: string, currency: string): string {
    return money(Number(amount), currency);
  }

  private emptyModel() {
    return {
      code: '',
      name: '',
      description: '',
      phone: '',
      email: '',
      address: '',
      province: '',
      municipality: '',
      sector: '',
      currency: this.session.session()?.organization?.currency ?? 'DOP',
      timezone: this.session.session()?.organization?.timezone ?? 'America/Santo_Domingo'
    };
  }
}
