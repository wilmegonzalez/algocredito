import { CommonModule } from '@angular/common';
import { AppDatePipe, QuantityPipe } from '../../../shared/format/format.pipes';
import { ChangeDetectorRef, Component, inject, OnInit } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { finalize } from 'rxjs';
import {
  LucideCalendarDays as CalendarDays,
  LucidePlus as Plus,
  LucideReceiptText as ReceiptText,
  LucideSettings2 as Settings2,
  LucideX as X
} from '@lucide/angular';
import { IconComponent } from '../../../shared/ui/icon.component';
import { PageHeaderComponent } from '../../../shared/ui/page-header.component';
import { PaginationBarComponent } from '../../../shared/ui/pagination-bar.component';
import {
  StatusBadgeComponent,
  type StatusTone
} from '../../../shared/ui/status-badge.component';
import { SessionService } from '../../../core/session.service';
import { ToastService } from '../../../core/toast.service';
import { apiErrorMessage } from '../../../shared/utils/ui-error';
import { formatMoney } from '../../../shared/utils/currency';
import { EmployeesApiService } from '../data-access/employees-api.service';
import type { PayrollPeriod, PayrollPeriodForm } from '../models/payroll.models';
import { payrollStatusLabel } from '../domain/employees-page.logic';
import { ModuleWriteAccessDirective } from '../../../shared/ui/module-write-access.directive';

/**
 * Tono del estado.
 *
 * `IN_REVIEW` va en ámbar porque es el único que espera a alguien: el resto
 * describe dónde está la nómina, no que haga falta actuar.
 */
const STATUS_TONES: Readonly<Record<string, StatusTone>> = {
  DRAFT: 'NEUTRAL',
  CALCULATED: 'INFO',
  IN_REVIEW: 'WARNING',
  APPROVED: 'POSITIVE',
  CLOSED: 'POSITIVE',
  CANCELED: 'NEGATIVE'
};

@Component({
  standalone: true,
  imports: [
    AppDatePipe, QuantityPipe, CommonModule, FormsModule, RouterLink, IconComponent, PageHeaderComponent,
    PaginationBarComponent, StatusBadgeComponent, ModuleWriteAccessDirective
  ],
  templateUrl: './payroll.page.html'
})
export class PayrollPage implements OnInit {
  private readonly api = inject(EmployeesApiService);
  private readonly session = inject(SessionService);
  private readonly toast = inject(ToastService);
  private readonly cdr = inject(ChangeDetectorRef);

  readonly icons = { CalendarDays, Plus, ReceiptText, Settings2, X };
  readonly statuses = [
    { value: '', label: 'Todas' },
    { value: 'DRAFT', label: 'Borrador' },
    { value: 'CALCULATED', label: 'Calculadas' },
    { value: 'IN_REVIEW', label: 'En revisión' },
    { value: 'APPROVED', label: 'Aprobadas' },
    { value: 'CLOSED', label: 'Cerradas' }
  ];
  readonly frequencies = [
    { value: 'MONTHLY', label: 'Mensual' },
    { value: 'BIWEEKLY', label: 'Quincenal' },
    { value: 'FORTNIGHTLY', label: 'Catorcenal' },
    { value: 'WEEKLY', label: 'Semanal' }
  ];

  periods: PayrollPeriod[] = [];
  status = '';
  page = 1;
  readonly pageSize = 25;
  totalPages = 1;
  total = 0;
  loading = true;
  loadError = '';
  showForm = false;
  saving = false;
  formError = '';
  form: PayrollPeriodForm = this.emptyForm();

  get canManage(): boolean {
    return this.session.hasPermission('payroll.manage');
  }
  get mayManage(): boolean {
    return this.session.hasRolePermission('payroll.manage');
  }
  get currency(): string {
    return this.session.session()?.organization.currency ?? 'DOP';
  }
  get visibleInReview(): number {
    return this.periods.filter((period) => period.status === 'IN_REVIEW').length;
  }
  get visibleClosed(): number {
    return this.periods.filter((period) => period.status === 'CLOSED').length;
  }
  get activeStatusLabel(): string {
    return this.statuses.find((item) => item.value === this.status)?.label ?? 'Todas';
  }

  ngOnInit(): void { this.load(); }

  private emptyForm(): PayrollPeriodForm {
    return {
      name: '', branchId: '', startsOn: '', endsOn: '', payDate: '',
      payFrequency: 'MONTHLY',
      currency: this.session.session()?.organization.currency ?? 'DOP',
      notes: ''
    };
  }

  load(): void {
    this.loading = true;
    this.loadError = '';
    this.api.payrollPeriods({
      status: this.status, page: this.page, limit: this.pageSize
    }).pipe(
      finalize(() => {
        this.loading = false;
        this.cdr.detectChanges();
      })
    ).subscribe({
      next: (response) => {
        this.periods = response.items;
        this.total = response.pagination.total;
        this.totalPages = response.pagination.totalPages;
        if (this.page > this.totalPages) {
          this.page = this.totalPages;
          this.load();
        }
      },
      error: (error: unknown) => {
        this.loadError = apiErrorMessage(error, 'No pudimos cargar las nóminas.');
      }
    });
  }

  setStatus(value: string): void {
    this.status = value;
    this.page = 1;
    this.load();
  }

  goToPage(page: number): void {
    if (page < 1 || page > this.totalPages || page === this.page) return;
    this.page = page;
    this.load();
  }

  openForm(): void {
    if (!this.session.canWriteModule('payroll')) return;
    this.form = this.emptyForm();
    this.formError = '';
    this.showForm = true;
  }

  create(): void {
    if (!this.session.canWriteModule('payroll')) return;
    this.formError = this.formErrorMessage();
    if (this.formError) return;
    this.saving = true;
    this.api.createPayrollPeriod({ ...this.form }).pipe(
      finalize(() => { this.saving = false; })
    ).subscribe({
      next: () => {
        this.showForm = false;
        this.toast.success('Período creado. Ahora puedes calcularlo.');
        this.load();
      },
      error: (error: unknown) => {
        this.formError = apiErrorMessage(error, 'No pudimos crear el período.');
      }
    });
  }

  /** Se valida aquí lo mismo que el servidor, para no ir y volver por nada. */
  private formErrorMessage(): string {
    if (this.form.name.trim().length < 3) return 'Ponle nombre al período.';
    if (!this.form.startsOn || !this.form.endsOn) {
      return 'Indica el inicio y el fin del período.';
    }
    if (this.form.endsOn < this.form.startsOn) {
      return 'El período no puede terminar antes de empezar.';
    }
    if (!this.form.payDate) return 'Indica la fecha de pago.';
    if (this.form.payDate < this.form.startsOn) {
      return 'La fecha de pago no puede ser anterior al inicio del período.';
    }
    return '';
  }

  backdrop(event: MouseEvent): void {
    if (event.target === event.currentTarget) this.showForm = false;
  }

  statusLabel(value: string): string { return payrollStatusLabel(value); }
  statusTone(value: string): StatusTone {
    return STATUS_TONES[value] ?? 'NEUTRAL';
  }
  money(amount: number, currency: string): string {
    return formatMoney(amount, currency || this.currency, 2);
  }
}
