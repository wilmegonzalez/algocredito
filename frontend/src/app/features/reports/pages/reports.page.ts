import { AppDatePipe } from '../../../shared/format/format.pipes';
import { LabelPipe } from '../../../shared/format/format.pipes';
import { CommonModule } from '@angular/common';
import { ChangeDetectorRef, Component, inject, OnInit } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { finalize } from 'rxjs';
import {
  LucideBanknote as Banknote,
  LucideCalendarClock as CalendarClock,
  LucideDownload as Download,
  LucideFileSpreadsheet as FileSpreadsheet,
  LucideLandmark as Landmark,
  LucideRotateCcw as RotateCcw,
  LucideTrendingDown as TrendingDown,
  LucideTrendingUp as TrendingUp,
  LucideTriangleAlert as TriangleAlert,
  LucideUsers as Users
} from '@lucide/angular';
import { formatMoney } from '../../../shared/utils/currency';
import { IconComponent } from '../../../shared/ui/icon.component';
import { BrowserFileService } from '../../../shared/services/browser-file.service';
import type { OperationalReport, ReportCurrencySummary } from '../models/reports.models';
import { SessionService } from '../../../core/session.service';
import { ToastService } from '../../../core/toast.service';
import { BrandService } from '../../../core/brand.service';
import { statusLabel as localizedStatusLabel } from '../../../shared/utils/ui-language';
import { ReportsApiService } from '../data-access/reports-api.service';
import { apiErrorMessage } from '../../../shared/utils/ui-error';

import { PageHeaderComponent } from '../../../shared/ui/page-header.component';
import { StatusBadgeComponent } from '../../../shared/ui/status-badge.component';

@Component({
  standalone: true,
  imports: [AppDatePipe, StatusBadgeComponent,  LabelPipe,PageHeaderComponent, CommonModule, FormsModule, IconComponent],
  templateUrl: './reports.page.html',
  styleUrl: './reports.page.scss'
})
export class ReportsPage implements OnInit {
  private readonly reportsApi = inject(ReportsApiService);
  private readonly session = inject(SessionService);
  private readonly toast = inject(ToastService);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly browserFiles = inject(BrowserFileService);
  private readonly brand = inject(BrandService);
  readonly icons = {
    Banknote, CalendarClock, Download, FileSpreadsheet, Landmark,
    RotateCcw, TrendingDown, TrendingUp, TriangleAlert, Users
  };
  readonly loanStatuses = [
    'DRAFT', 'PENDING_APPROVAL', 'APPROVED_PENDING_DOCUMENTS',
    'READY_FOR_DISBURSEMENT', 'DISBURSED', 'ACTIVE', 'PAID',
    'DEFAULTED', 'REJECTED', 'CANCELED'
  ];
  filters = {
    from: '', to: '', productId: '', status: '', userId: '', clientId: ''
  };
  report: OperationalReport | null = null;
  loading = true;
  exporting = false;
  error = '';

  get canExport(): boolean {
    return this.session.hasPermission('reports.export');
  }

  /**
   * Clientes con nombre (ranking de morosos y filtro por cliente) exigen
   * `clients.view` además de `reports.view`; el backend no los envía sin él.
   * Aquí solo se evita presentar una lista vacía como «sin atraso».
   */
  get canSeeClients(): boolean {
    return this.session.hasRolePermission('clients.view');
  }

  ngOnInit(): void {
    this.load();
  }

  load(): void {
    this.loading = true;
    this.error = '';
    this.reportsApi.reports(this.filters).pipe(
      finalize(() => {
        this.loading = false;
        this.cdr.detectChanges();
      })
    ).subscribe({
      next: (report) => {
        this.report = report;
        if (!this.filters.from) this.filters.from = report.period.from;
        if (!this.filters.to) this.filters.to = report.period.to;
      },
      error: (error) => {
        this.error = apiErrorMessage(error, 'Inténtalo nuevamente.');
      }
    });
  }

  reset(): void {
    this.filters = {
      from: '', to: '', productId: '', status: '', userId: '', clientId: ''
    };
    this.load();
  }

  export(format: 'pdf' | 'csv'): void {
    if (!this.canExport || this.exporting) return;
    this.exporting = true;
    this.reportsApi.exportReports(format, this.filters).pipe(
      finalize(() => {
        this.exporting = false;
        this.cdr.detectChanges();
      })
    ).subscribe({
      next: (blob) => {
        this.browserFiles.download(
          blob,
          `${this.brand.fileSlug()}-reporte-${this.filters.from}-${this.filters.to}.${format}`
        );
      },
      error: (error) => this.toast.error(
        apiErrorMessage(error, 'No pudimos exportar el reporte.')
      )
    });
  }

  summary(metric: string): string {
    return this.breakdown(this.report?.portfolio ?? [], metric);
  }

  collectionSummary(metric: string): string {
    return this.breakdown(this.report?.collections ?? [], metric);
  }

  breakdown(rows: ReportCurrencySummary[], metric: string): string {
    if (!rows.length) return formatMoney(0, this.report?.organization.currency ?? 'DOP');
    return rows.map((row) => this.money(row[metric] ?? '0', row.currency)).join(' · ');
  }

  money(value: string | number, currency: string): string {
    return formatMoney(Number(value), currency);
  }

  statusLabel(status: string): string {
    return localizedStatusLabel(status);
  }
}
