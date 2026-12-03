import { DatePipe } from '@angular/common';
import { Component, computed, DestroyRef, effect, inject, signal, untracked } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { finalize, forkJoin, Observable, Subscription } from 'rxjs';
import { BrandService } from '../../../core/brand.service';
import { BrowserFileService } from '../../../shared/services/browser-file.service';
import { BranchSelectionService } from '../../../core/branch-selection.service';
import { ConfirmationService } from '../../../core/confirmation.service';
import { SessionService } from '../../../core/session.service';
import { SensitiveBrowserStateService } from '../../../core/sensitive-browser-state.service';
import { PageHeaderComponent } from '../../../shared/ui/page-header.component';
import { apiErrorMessage } from '../../../shared/utils/ui-error';
import { reportStatusLabel } from '../domain/report-detail.logic';
import { ReportsApiService } from '../data-access/reports-api.service';
import type { ReportSchedule, ScheduleFrequency, ScheduleBatchInput, ScheduleStatus, ScheduledFile } from '../models/report-schedules.models';
import type { DetailedReportFormat, ReportDefinition } from '../models/reports.models';

const frequencies: Record<ScheduleFrequency, string> = {
  DAILY: 'Diaria', WEEKLY: 'Semanal', MONTHLY: 'Mensual', QUARTERLY: 'Trimestral', ANNUAL: 'Anual'
};
const states: Record<ScheduleStatus | ScheduledFile['status'], string> = {
  ACTIVE: 'Activa', SUSPENDED: 'Suspendida', CANCELED: 'Cancelada', WAITING: 'En cola',
  PENDING: 'Pendiente', RUNNING: 'Generando', SUCCEEDED: 'Disponible', FAILED: 'Fallida', EXPIRED: 'Vencida', WITHDRAWN: 'Archivo retirado'
};

@Component({
  standalone: true,
  imports: [DatePipe, FormsModule, PageHeaderComponent],
  templateUrl: './report-schedules.page.html',
  styleUrl: './report-schedules.page.scss'
})
export class ReportSchedulesPage {
  private readonly browserFiles = inject(BrowserFileService);
  private readonly brand = inject(BrandService);
  private readonly api = inject(ReportsApiService);
  private readonly session = inject(SessionService);
  private readonly confirmation = inject(ConfirmationService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly branchSelection = inject(BranchSelectionService);
  private readonly sensitive = inject(SensitiveBrowserStateService);
  private requests = new Subscription();
  private listRequest?: Subscription;
  private historyRequest?: Subscription;
  private recipientsRequest?: Subscription;
  private createKey?: string;
  private runKeys = new Map<string, string>();
  readonly states = states;
  readonly statusLabel = reportStatusLabel;
  readonly frequencies = frequencies;
  readonly frequencyOptions = Object.keys(frequencies) as ScheduleFrequency[];
  readonly branchLimit = 20;
  readonly formatOptions: DetailedReportFormat[] = ['pdf', 'xlsx', 'csv'];
  readonly branches = computed(() => {
    const context = this.branchSelection.context();
    const branch = this.branchSelection.selected();
    return context?.branches.filter(option => branch === 'ALL' || option.id === branch) ?? [];
  });
  readonly reports = signal<ReportDefinition[]>([]);
  readonly schedules = signal<ReportSchedule[]>([]);
  readonly files = signal<ScheduledFile[]>([]);
  readonly people = signal<{ id: string; name: string }[]>([]);
  readonly loading = signal(true);
  readonly loadingHistory = signal(true);
  readonly available = signal(false);
  readonly busy = signal(false);
  readonly findingRecipients = signal(false);
  readonly error = signal('');
  readonly success = signal('');
  readonly historyFor = signal<ReportSchedule | null>(null);
  readonly moreSchedules = signal(false);
  readonly moreFiles = signal(false);
  readonly formOpen = signal(false);
  form = this.emptyForm();
  selected: { id: string; name: string }[] = [];
  recipientSearch = '';
  offset = 0;
  historyOffset = 0;

  constructor() {
    const unregister = this.sensitive.onClear(() => this.clearContext());
    this.destroyRef.onDestroy(unregister);
    const contextKey = computed(() => {
      const current = this.session.session();
      const branch = this.branchSelection.selected();
      return current?.membershipId && branch ? `${current.currentSessionId}:${current.membershipId}:${branch}` : null;
    });
    effect(() => {
      const key = this.sensitive.blocked() ? null : contextKey();
      untracked(() => key ? this.openContext() : this.clearContext());
    });
  }

  private emptyForm(): ScheduleBatchInput {
    const first = this.branches()[0];
    return { report: '', branchIds: first ? [first.id] : [], frequency: 'MONTHLY',
      startsOn: '', localTime: '08:00',
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
      formats: ['pdf'], recipientIds: [], filters: {} };
  }

  private clearContext() {
    this.requests.unsubscribe();
    this.requests = new Subscription();
    this.formOpen.set(false);
    this.form = this.emptyForm();
    this.resetRecipients();
    this.schedules.set([]);
    this.files.set([]);
    this.reports.set([]);
    this.available.set(false);
    this.historyFor.set(null);
    this.offset = 0;
    this.historyOffset = 0;
    this.moreSchedules.set(false);
    this.moreFiles.set(false);
    this.createKey = undefined;
    this.runKeys.clear();
    this.error.set('');
    this.success.set('');
  }

  openContext() {
    this.clearContext();
    this.loading.set(true);
    this.loadingHistory.set(true);
    this.requests.add(forkJoin({ catalog: this.api.catalog(), options: this.api.scheduleOptions() })
      .pipe(takeUntilDestroyed(this.destroyRef), finalize(() => this.loading.set(false)))
      .subscribe({
        next: ({ catalog, options }) => {
          this.reports.set(catalog.reports.filter(report => report.canExport && options.reports.includes(report.code)));
          this.available.set(true);
          this.refreshSchedules(0);
          this.refreshHistory(0);
        },
        error: error => this.showError(error)
      }));
  }

  title(code: string) { return this.reports().find(report => report.code === code)?.title ?? code; }
  definition() { return this.reports().find(report => report.code === this.form.report); }
  branchName(id: string) { return this.branches().find(branch => branch.id === id)?.name ?? 'Sucursal'; }

  openForm() {
    this.form = this.emptyForm();
    this.resetRecipients();
    this.formOpen.set(true);
  }

  resetRecipients() {
    this.recipientsRequest?.unsubscribe();
    this.selected = [];
    this.recipientSearch = '';
    this.people.set([]);
  }

  updateScope(clearFilters: boolean) {
    if (clearFilters) this.form.filters = {};
    this.resetRecipients();
    this.findRecipients();
  }

  findRecipients() {
    this.recipientsRequest?.unsubscribe();
    if (!this.form.branchIds.length || !this.form.report) return;
    this.people.set([]);
    this.findingRecipients.set(true);
    this.recipientsRequest = this.api.scheduleOptions(this.form.branchIds, this.form.report, this.recipientSearch)
      .pipe(takeUntilDestroyed(this.destroyRef), finalize(() => this.findingRecipients.set(false)))
      .subscribe({ next: result => this.people.set(result.recipients), error: error => this.showError(error) });
    this.requests.add(this.recipientsRequest);
  }

  selectedPerson(id: string) { return this.selected.some(person => person.id === id); }

  togglePerson(person: { id: string; name: string }) {
    if (this.selectedPerson(person.id)) this.selected = this.selected.filter(item => item.id !== person.id);
    else if (this.selected.length < 5) this.selected = [...this.selected, person];
  }

  toggleBranch(branchId: string) {
    const selected = this.form.branchIds;
    if (selected.includes(branchId)) this.form.branchIds = selected.filter(id => id !== branchId);
    else if (selected.length < this.branchLimit) this.form.branchIds = [...selected, branchId];
    this.updateScope(false);
  }

  toggleFormat(format: DetailedReportFormat) {
    this.form.formats = this.form.formats.includes(format)
      ? this.form.formats.filter(value => value !== format) : [...this.form.formats, format];
  }

  refreshSchedules(offset = this.offset) {
    this.listRequest?.unsubscribe();
    this.loading.set(true);
    this.listRequest = this.api.schedules(offset).pipe(takeUntilDestroyed(this.destroyRef), finalize(() => this.loading.set(false)))
      .subscribe({
        next: result => {
          this.offset = offset;
          this.schedules.set(result.items);
          this.moreSchedules.set(result.hasMore);
        },
        error: error => this.showError(error)
      });
    this.requests.add(this.listRequest);
  }

  refreshHistory(offset = this.historyOffset) {
    this.historyRequest?.unsubscribe();
    this.loadingHistory.set(true);
    this.historyRequest = this.api.scheduledFiles(this.historyFor()?.id ?? null, offset)
      .pipe(takeUntilDestroyed(this.destroyRef), finalize(() => this.loadingHistory.set(false)))
      .subscribe({
        next: result => {
          this.historyOffset = offset;
          this.files.set(result.items);
          this.moreFiles.set(result.hasMore);
        },
        error: error => this.showError(error)
      });
    this.requests.add(this.historyRequest);
  }

  viewHistory(schedule: ReportSchedule | null) {
    this.historyFor.set(schedule);
    this.files.set([]);
    this.refreshHistory(0);
  }

  save() {
    if (!this.form.branchIds.length || !this.selected.length || !this.form.formats.length || this.busy()) return;
    const key = this.createKey ??= crypto.randomUUID();
    const { branchIds, ...form } = this.form;
    const input = { ...form, recipientIds: this.selected.map(person => person.id) };
    const requests: Observable<ReportSchedule | { items: ReportSchedule[] }> = branchIds.length === 1
      ? this.api.createSchedule({ ...input, branchId: branchIds[0]! }, key)
      : this.api.createScheduleBatch({ ...input, branchIds }, key);
    this.mutate(requests, branchIds.length === 1 ? 'Programación creada.' : 'Programaciones creadas.', () => {
      this.createKey = undefined;
      this.formOpen.set(false);
      this.refreshSchedules(0);
    }, () => this.createKey = undefined);
  }

  run(schedule: ReportSchedule) {
    const key = this.runKeys.get(schedule.id) ?? crypto.randomUUID();
    this.runKeys.set(schedule.id, key);
    this.mutate(this.api.runSchedule(schedule.id, key), 'Ejecución solicitada.', () => {
      this.runKeys.delete(schedule.id);
      this.viewHistory(schedule);
    }, () => this.runKeys.delete(schedule.id));
  }

  async change(schedule: ReportSchedule, status: ScheduleStatus) {
    const context = this.requests;
    if (status === 'CANCELED' && !await this.confirmation.ask({
      title: 'Cancelar programación',
      message: 'Se detendrán las ejecuciones futuras y se retirarán los archivos disponibles de esta programación.',
      confirmLabel: 'Cancelar programación', cancelLabel: 'Volver', tone: 'danger'
    })) return;
    if (context !== this.requests) return;
    this.mutate(this.api.changeSchedule(schedule.id, status), `Programación ${this.states[status].toLowerCase()}.`, () => {
      this.refreshSchedules();
      this.refreshHistory();
    });
  }

  download(file: ScheduledFile) {
    if (!file.downloadId) return;
    this.mutate(this.api.downloadReportJob(file.downloadId), 'Descarga iniciada.', blob => {
      this.browserFiles.download(blob, `${this.brand.fileSlug()}-${file.report.toLowerCase()}.${file.format}`);
    }, () => this.refreshHistory());
  }

  private mutate<T>(request: Observable<T>, message: string, done: (result: T) => void, rejected?: () => void) {
    if (this.busy()) return;
    this.busy.set(true);
    this.error.set('');
    this.success.set('');
    this.requests.add(request.pipe(takeUntilDestroyed(this.destroyRef), finalize(() => this.busy.set(false))).subscribe({
      next: result => {
        this.success.set(message);
        done(result);
      },
      error: error => {
        this.showError(error);
        if (error?.status !== 0) rejected?.();
      }
    }));
  }

  private showError(error: unknown) {
    this.error.set(apiErrorMessage(error, 'No fue posible completar la operación. Intenta de nuevo.'));
  }
}
