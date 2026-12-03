import { Component, DestroyRef, OnInit, inject, input, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { ApiClient } from '../../../core/http/api-client';
import { BranchSelectionService } from '../../../core/branch-selection.service';
import { OperationalContextService } from '../../../core/operational-context.service';
import { SessionService } from '../../../core/session.service';
import { BrowserFileService } from '../../../shared/services/browser-file.service';
import { blobErrorBody } from '../../../shared/utils/blob-error';
import { apiErrorMessage } from '../../../shared/utils/ui-error';

type Format = 'pdf' | 'xlsx' | 'csv';
type ReportRow = Record<string, unknown> & { href?: string; hrefQuery?: Record<string, string> };

interface NativeReportData {
  definition: { title: string; columns: { key: string; label: string; type: string }[] };
  period: { from: string; to: string; operationalDate: string };
  notices: string[];
  rows: ReportRow[];
  canExport: boolean;
}

@Component({
  selector: 'app-native-accounting-report',
  standalone: true,
  imports: [FormsModule, RouterLink],
  templateUrl: './native-accounting-report.component.html',
  styleUrls: ['../pages/accounting.page.scss', './accounting-books.component.scss']
})
export class NativeAccountingReportComponent extends ApiClient implements OnInit {
  readonly kind = input.required<'auxiliary' | 'fiscal'>();
  readonly branches = inject(BranchSelectionService);
  private readonly session = inject(SessionService);
  private readonly dates = inject(OperationalContextService);
  private readonly destroy = inject(DestroyRef);
  private readonly files = inject(BrowserFileService);

  readonly report = signal<NativeReportData | null>(null);
  readonly loading = signal(false);
  readonly exporting = signal(false);
  readonly error = signal('');
  readonly formats: { value: Format; label: string }[] = [
    { value: 'pdf', label: 'PDF' }, { value: 'xlsx', label: 'Excel' }, { value: 'csv', label: 'CSV' }
  ];
  form = { from: '', to: '', branchId: '', currency: '', direction: '', status: '', documentType: '', basis: 'ISSUE' };
  private applied?: Record<string, string>;
  private reportScope?: string;

  ngOnInit(): void {
    const day = this.dates.operationalDate();
    this.form.from = `${day.slice(0, 7)}-01`;
    this.form.to = day;
    this.load();
  }

  private get path(): string {
    return this.kind() === 'fiscal' ? 'accounting/fiscal/register' : 'accounting/reports/auxiliary-control';
  }

  private scopeKey(): string {
    const session = this.session.session();
    return JSON.stringify([session?.membershipId, session?.currentSessionId, this.branches.selected()]);
  }

  load(): void {
    if (this.loading() || this.exporting()) return;
    const { from, to, branchId, direction, status, documentType, basis } = this.form;
    const scope = this.scopeKey();
    const filters: Record<string, string> = this.kind() === 'fiscal'
      ? { from, to, branchId, direction, status, documentType: documentType.trim().toUpperCase(), basis }
      : { from, asOf: to, branchId, currency: this.form.currency.trim().toUpperCase() };
    this.loading.set(true);
    this.error.set('');
    this.report.set(null);
    this.http.get<NativeReportData>(`${this.base}/${this.path}`, { params: this.optionalParams(filters) })
      .pipe(takeUntilDestroyed(this.destroy)).subscribe({
        next: report => {
          this.loading.set(false);
          if (scope !== this.scopeKey()) return;
          this.reportScope = scope;
          this.applied = { ...filters, from: report.period.from,
            ...(this.kind() === 'fiscal' ? { to: report.period.to } : { asOf: report.period.to }) };
          this.report.set(report);
        },
        error: error => {
          this.error.set(apiErrorMessage(error, 'No pudimos generar el reporte.'));
          this.loading.set(false);
        }
      });
  }

  download(format: Format): void {
    const report = this.report();
    if (!report?.canExport || !this.applied || this.exporting() || this.loading()) return;
    const scope = this.scopeKey();
    if (scope !== this.reportScope) { this.load(); return; }
    this.exporting.set(true);
    this.error.set('');
    this.http.get(`${this.base}/${this.path}/export`, {
      params: this.optionalParams({ ...this.applied, format }), responseType: 'blob'
    }).pipe(takeUntilDestroyed(this.destroy)).subscribe({
      next: blob => {
        if (this.scopeKey() === scope) {
          this.files.download(blob, `${this.path.split('/').at(-1)}-${report.period.to}.${format}`);
        }
        this.exporting.set(false);
      },
      error: async (error: unknown) => {
        const body = await blobErrorBody(error);
        this.error.set(body?.message ?? 'No pudimos exportar el reporte.');
        this.exporting.set(false);
      }
    });
  }
}
