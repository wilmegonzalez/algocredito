import { CommonModule } from '@angular/common';
import { ListStateService, pickListState } from '../../../shared/services/list-state.service';
import {
  ChangeDetectorRef, Component, DestroyRef, inject, OnInit
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { Subject, debounceTime, finalize } from 'rxjs';
import {
  LucideBriefcase as Briefcase,
  LucideCalendarClock as CalendarClock,
  LucidePlus as Plus,
  LucidePencil as Pencil,
  LucideSearch as Search,
  LucideUsersRound as UsersRound
} from '@lucide/angular';
import { IconComponent } from '../../../shared/ui/icon.component';
import { PageHeaderComponent } from '../../../shared/ui/page-header.component';
import { PaginationBarComponent } from '../../../shared/ui/pagination-bar.component';
import { StatusBadgeComponent } from '../../../shared/ui/status-badge.component';
import { AppDatePipe } from '../../../shared/format/format.pipes';
import { CollectionViewComponent, readCollectionView, saveCollectionView, type CollectionView } from '../../../shared/ui/collection-view.component';
import { SessionService } from '../../../core/session.service';
import { ToastService } from '../../../core/toast.service';
import { apiErrorMessage } from '../../../shared/utils/ui-error';
import { formatMoney } from '../../../shared/utils/currency';
import { EmployeesApiService } from '../data-access/employees-api.service';
import type { Employee } from '../models/employees.models';
import {
  contractTone,
  contractTypeLabel,
  employeeStatusLabel
} from '../domain/employees-page.logic';
import { EmployeeFormDialogComponent } from '../components/employee-form-dialog.component';
import { ModuleWriteAccessDirective } from '../../../shared/ui/module-write-access.directive';

@Component({
  standalone: true,
  imports: [
    CommonModule, FormsModule, RouterLink, IconComponent, PageHeaderComponent,
    PaginationBarComponent, StatusBadgeComponent, EmployeeFormDialogComponent,
    ModuleWriteAccessDirective, AppDatePipe, CollectionViewComponent
  ],
  templateUrl: './employees.page.html',
  styleUrl: './employees.page.scss'
})
export class EmployeesPage implements OnInit {
  private readonly api = inject(EmployeesApiService);
  private readonly session = inject(SessionService);
  private readonly toast = inject(ToastService);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly destroyRef = inject(DestroyRef);

  readonly icons = { Briefcase, CalendarClock, Plus, Pencil, Search, UsersRound };
  readonly viewStorageKey = 'algocredito.employees.view';
  listView: CollectionView = 'TABLE';
  readonly statuses = [
    { value: '', label: 'Todos' },
    { value: 'ACTIVE', label: 'Activos' },
    { value: 'INACTIVE', label: 'Inactivos' },
    { value: 'TERMINATED', label: 'Dados de baja' }
  ];

  private readonly listState = inject(ListStateService);
  employees: Employee[] = [];
  search = '';
  status = 'ACTIVE';
  /** Filtro de contratos por vencer: vacío no filtra. */
  expiringInDays: number | '' = '';
  page = 1;
  readonly pageSize = 25;
  totalPages = 1;
  total = 0;
  loading = true;
  loadError = '';
  showForm = false;
  editing: Employee | null = null;

  private readonly searchInput = new Subject<string>();

  get canCreate(): boolean {
    return this.session.hasPermission('employees.create');
  }
  get mayCreate(): boolean {
    return this.session.hasRolePermission('employees.create');
  }
  get canSeeSalary(): boolean {
    return this.session.hasPermission('employees.salary.view');
  }
  get mayEdit(): boolean { return this.session.hasRolePermission('employees.edit'); }
  get currency(): string {
    return this.session.session()?.organization.currency ?? 'DOP';
  }
  ngOnInit(): void {
    this.listView = readCollectionView(this.viewStorageKey);
    // Volver de una ficha conserva búsqueda, filtros y página.
    const saved = pickListState(
      { search: '', status: 'ACTIVE', expiring: false, page: 1 },
      this.listState.restore('employees')
    );
    this.search = saved.search;
    if (this.statuses.some(option => option.value === saved.status)) this.status = saved.status;
    this.expiringInDays = saved.expiring ? 30 : '';
    this.page = Math.max(1, Math.trunc(saved.page));
    this.searchInput.pipe(
      debounceTime(350),
      takeUntilDestroyed(this.destroyRef)
    ).subscribe(() => {
      this.page = 1;
      this.load();
    });
    this.load();
  }

  load(): void {
    this.loading = true;
    this.loadError = '';
    this.listState.remember('employees', {
      search: this.search, status: this.status, expiring: this.expiringInDays !== '', page: this.page
    });
    this.api.employees({
      q: this.search,
      status: this.status,
      contractExpiringInDays: this.expiringInDays,
      page: this.page,
      limit: this.pageSize
    }).pipe(
      finalize(() => {
        this.loading = false;
        this.cdr.detectChanges();
      })
    ).subscribe({
      next: (response) => {
        this.employees = response.items;
        this.total = response.pagination.total;
        this.totalPages = response.pagination.totalPages;
        if (this.page > this.totalPages) {
          this.page = this.totalPages;
          this.load();
        }
      },
      error: (error: unknown) => {
        this.loadError = apiErrorMessage(
          error, 'No pudimos cargar el personal.'
        );
      }
    });
  }

  updateSearch(term: string): void {
    this.search = term;
    this.searchInput.next(term);
  }

  setStatus(value: string): void {
    this.status = value;
    this.page = 1;
    this.load();
  }

  /** Atajo del aviso: enseña solo lo que vence dentro de un mes. */
  toggleExpiring(): void {
    this.expiringInDays = this.expiringInDays === '' ? 30 : '';
    this.page = 1;
    this.load();
  }

  goToPage(page: number): void {
    if (page < 1 || page > this.totalPages || page === this.page) return;
    this.page = page;
    this.load();
  }

  openCreate(event?: Event): void {
    if (!this.session.canWriteModule('employees')) return;
    // Safari no enfoca el botón al pulsarlo con ratón: conservar un origen concreto.
    if (event?.currentTarget instanceof HTMLElement) event.currentTarget.focus({ preventScroll: true });
    this.editing = null;
    this.showForm = true;
  }

  openEdit(employee: Employee, event?: Event): void {
    if (!this.session.hasPermission('employees.edit') || !this.session.canWriteModule('employees')
      || employee.status === 'TERMINATED') return;
    if (event?.currentTarget instanceof HTMLElement) event.currentTarget.focus({ preventScroll: true });
    this.editing = employee;
    this.showForm = true;
  }

  setListView(view: CollectionView): void {
    this.listView = view;
    saveCollectionView(this.viewStorageKey, view);
  }

  onSaved(message: string): void {
    this.showForm = false;
    this.editing = null;
    this.toast.success(message);
    this.load();
  }

  statusLabel(value: string): string {
    return employeeStatusLabel(value);
  }
  contractLabel(value: string): string {
    return contractTypeLabel(value);
  }
  money(amount: number | undefined, currency: string | undefined): string {
    return formatMoney(amount ?? 0, currency ?? this.currency, 2);
  }
  /** El conteo lo hace la base: la fecha del navegador no es autoridad. */
  contractDays(employee: Employee): number | null {
    return employee.contractDaysRemaining;
  }
  contractBadge(employee: Employee): 'DANGER' | 'WARNING' | 'NEUTRAL' {
    return contractTone(this.contractDays(employee));
  }
  initials(name: string): string {
    return name.split(' ').filter(Boolean).slice(0, 2)
      .map((part) => part[0]?.toUpperCase() ?? '').join('');
  }
}
