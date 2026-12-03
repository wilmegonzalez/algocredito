import { CommonModule } from '@angular/common';
import { Component, DestroyRef, OnInit, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { Subscription, finalize } from 'rxjs';
import {
  LucideDownload as Download,
  LucideRotateCcw as RotateCcw,
  LucideSearch as Search,
  LucideShieldCheck as ShieldCheck,
  LucideX as X
} from '@lucide/angular';
import { FORMAT_PIPES } from '../../../shared/format/format.pipes';
import { BrowserFileService } from '../../../shared/services/browser-file.service';
import { AccessibleDialogDirective } from '../../../shared/ui/accessible-dialog.directive';
import { EmptyStateComponent } from '../../../shared/ui/empty-state.component';
import { IconComponent } from '../../../shared/ui/icon.component';
import { PageHeaderComponent } from '../../../shared/ui/page-header.component';
import { PaginationBarComponent } from '../../../shared/ui/pagination-bar.component';
import { StatusBadgeComponent } from '../../../shared/ui/status-badge.component';
import { blobErrorBody } from '../../../shared/utils/blob-error';
import { apiErrorMessage } from '../../../shared/utils/ui-error';
import { SessionService } from '../../../core/session.service';
import { SecurityApiService } from '../data-access/security-api.service';
import {
  SOD_CLASSIFICATIONS, SOD_CONTROLS, SOD_CONTROL_LABELS, SOD_STEP_LABELS,
  defaultSodFilters, sodActorNames, sodErrorMessage, sodFilterError, sodNoteLabel, sodQueryParams, sodReferenceLabel,
  sodSummaryCards, type SodClassification, type SodFilters, type SodResponse, type SodRow, type SodSummaryCard
} from '../domain/sod-supervision.logic';

const PAGE_SIZE = 25;

/**
 * Supervisión de segregación de funciones (C-07, fase 3).
 *
 * Solo observa: muestra, para cada operación sensible del período, quién hizo cada paso. No bloquea nada ni califica
 * a nadie; «misma persona» es algo que la política vigente permite y que conviene revisar.
 */
@Component({
  selector: 'app-sod-supervision-page',
  standalone: true,
  imports: [
    CommonModule, FormsModule, RouterLink, IconComponent, PageHeaderComponent, PaginationBarComponent,
    StatusBadgeComponent, EmptyStateComponent, AccessibleDialogDirective, ...FORMAT_PIPES
  ],
  templateUrl: './sod-supervision.page.html',
  styleUrl: './sod-supervision.page.scss'
})
export class SodSupervisionPage implements OnInit {
  private readonly session = inject(SessionService, { optional: true });
  private readonly api = inject(SecurityApiService);
  private readonly files = inject(BrowserFileService);
  private readonly destroyRef = inject(DestroyRef);

  readonly icons = { Download, RotateCcw, Search, ShieldCheck, X };
  readonly controls = SOD_CONTROLS;
  readonly controlLabels = SOD_CONTROL_LABELS;
  readonly classifications = SOD_CLASSIFICATIONS;
  readonly classificationKeys = Object.keys(SOD_CLASSIFICATIONS) as SodClassification[];
  readonly pageSize = PAGE_SIZE;

  filters: SodFilters = defaultSodFilters();
  /** Los filtros de la última consulta: paginar y exportar no toman lo que se escribió sin aplicar. */
  private applied: SodFilters = { ...this.filters };

  readonly page = signal(1);
  readonly loading = signal(false);
  readonly exporting = signal(false);
  readonly response = signal<SodResponse | null>(null);
  readonly error = signal<string | null>(null);
  readonly blocked = signal<string | null>(null);
  readonly filterError = signal<string | null>(null);
  readonly exportError = signal<string | null>(null);
  readonly selected = signal<SodRow | null>(null);
  private request?: Subscription;

  ngOnInit(): void {
    this.load();
  }

  get rows(): SodRow[] { return this.response()?.rows ?? []; }
  get total(): number { return this.response()?.total ?? 0; }
  get totalPages(): number { return Math.max(1, Math.ceil(this.total / PAGE_SIZE)); }
  get actorOptions() { return this.response()?.options?.actors ?? []; }
  get branchOptions() { return this.response()?.options?.branches ?? []; }
  get summary(): SodSummaryCard[] {
    const response = this.response();
    return response ? sodSummaryCards(response) : [];
  }
  get omittedLabels(): string[] {
    return (this.response()?.omitted ?? []).map((control) => SOD_CONTROL_LABELS[control].title);
  }
  get hasActiveFilters(): boolean {
    const applied = this.applied;
    return Boolean(applied.control || applied.classification || applied.actorId || applied.branchId || applied.search.trim());
  }

  applyFilters(): void {
    const problem = sodFilterError(this.filters);
    this.filterError.set(problem);
    if (problem) return;
    this.applied = { ...this.filters };
    this.page.set(1);
    this.load();
  }

  resetFilters(): void {
    this.filters = defaultSodFilters();
    this.filterError.set(null);
    this.applyFilters();
  }

  /** Abre solo un control desde su tarjeta, conservando el resto de filtros. */
  focusControl(card: SodSummaryCard, classification: '' | SodClassification = ''): void {
    this.filters = { ...this.applied, control: card.control, classification };
    this.applyFilters();
  }

  goToPage(page: number): void {
    this.page.set(page);
    this.load();
  }

  load(): void {
    // Una consulta nueva deja sin efecto la anterior: una respuesta tardía no pisa los filtros recientes.
    this.request?.unsubscribe();
    this.loading.set(true);
    this.error.set(null);
    this.exportError.set(null);
    this.request = this.api.sodOperations(sodQueryParams(this.applied, this.page(), PAGE_SIZE))
      .pipe(takeUntilDestroyed(this.destroyRef), finalize(() => this.loading.set(false)))
      .subscribe({
        next: (response) => {
          this.blocked.set(null);
          this.response.set(response);
        },
        error: (error: unknown) => {
          const scoped = sodErrorMessage(errorCode(error));
          if (scoped && errorStatus(error) === 403) {
            this.blocked.set(scoped);
            this.response.set(null);
            return;
          }
          this.error.set(apiErrorMessage(error, 'No se pudo consultar la supervisión de funciones.'));
        }
      });
  }

  get canExportReport(): boolean {
    return this.session?.hasRolePermission('reports.export') ?? false;
  }

  exportCsv(format: 'csv' | 'pdf' | 'xlsx' = 'csv'): void {
    if (this.exporting() || (format !== 'csv' && !this.canExportReport)) return;
    this.exporting.set(true);
    this.exportError.set(null);
    const filters = this.applied;
    const params = sodQueryParams(filters);
    const request = format === 'csv' ? this.api.sodOperationsCsv(params) : this.api.sodOperationsReport(params, format);
    request
      .pipe(takeUntilDestroyed(this.destroyRef), finalize(() => this.exporting.set(false)))
      .subscribe({
        next: (blob) => this.files.download(blob, `supervision-funciones-${filters.from}-${filters.to}.${format}`),
        error: async (error: unknown) => {
          // La respuesta de error llega como archivo; se lee para mostrar su motivo.
          const body = await blobErrorBody(error);
          this.exportError.set(sodErrorMessage(body?.code) ?? body?.message ?? 'No se pudo exportar el resultado.');
        }
      });
  }

  open(row: SodRow): void { this.selected.set(row); }
  close(): void { this.selected.set(null); }
  closeOnBackdrop(event: MouseEvent): void {
    if (event.target === event.currentTarget) this.close();
  }

  controlTitle(row: Pick<SodRow, 'control'>): string { return SOD_CONTROL_LABELS[row.control].title; }
  stepLabel(step: string): string { return SOD_STEP_LABELS[step] ?? step; }
  actorNames = sodActorNames;
  noteLabel = sodNoteLabel;
  referenceLabel = sodReferenceLabel;
  classificationLabel(value: SodClassification) { return SOD_CLASSIFICATIONS[value]; }
}

function errorStatus(error: unknown): number | undefined {
  return (error as { status?: number } | null)?.status;
}

function errorCode(error: unknown): string | undefined {
  const body = (error as { error?: { code?: unknown } } | null)?.error;
  return typeof body?.code === 'string' ? body.code : undefined;
}
