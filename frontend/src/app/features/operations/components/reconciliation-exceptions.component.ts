import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  DestroyRef,
  EventEmitter,
  Input,
  OnInit,
  Output,
  inject
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { Subscription, finalize } from 'rxjs';
import { ToastService } from '../../../core/toast.service';
import { AppDatePipe, LabelPipe } from '../../../shared/format/format.pipes';
import { money } from '../../../shared/format/number-format';
import { AccessibleTablesDirective } from '../../../shared/ui/accessible-tables.directive';
import { PaginationBarComponent } from '../../../shared/ui/pagination-bar.component';
import { apiErrorMessage } from '../../../shared/utils/ui-error';
import { OperationsApiService } from '../data-access/operations-api.service';
import type {
  DuplicatePaymentPage,
  FindingHistoryEntry,
  ReconciliationFinding,
  ReconciliationFindingDetail,
  ReconciliationPage
} from '../models/operations.models';

/**
 * Excepciones de conciliación: lo que el detector encontró, quién lo
 * investiga y cómo se resolvió, y los cobros que parecen duplicados.
 *
 * Solo presenta y pide: el backend decide alcance, permisos y estados. Nada
 * de aquí aplica, anula ni ajusta dinero. Un duplicado se corrige anulando el
 * cobro en Pagos, con su permiso y su motivo.
 */
@Component({
  selector: 'app-reconciliation-exceptions',
  standalone: true,
  imports: [FormsModule, RouterLink, AppDatePipe, LabelPipe, AccessibleTablesDirective, PaginationBarComponent],
  templateUrl: './reconciliation-exceptions.component.html',
  styleUrl: './reconciliation-exceptions.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class ReconciliationExceptionsComponent implements OnInit {
  private readonly api = inject(OperationsApiService);
  private readonly toast = inject(ToastService);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly destroyRef = inject(DestroyRef);

  @Input() canRunDetection = false;
  @Input() canReview = false;
  @Input() initialSeverity = '';
  /** Tras detectar, el resto del centro operativo vuelve a contar. */
  @Output() readonly detected = new EventEmitter<void>();
  @Output() readonly loadingChange = new EventEmitter<boolean>();

  readonly findingLabels = FINDING_LABELS;
  readonly actionLabels = ACTION_LABELS;
  readonly statusLabels = STATUS_LABELS;
  readonly severityLabels = SEVERITY_LABELS;
  readonly findingTypes = Object.keys(FINDING_LABELS);

  view: 'findings' | 'duplicates' = 'findings';
  page: ReconciliationPage | null = null;
  loading = false;
  error = '';
  filters = { severity: '', reviewStatus: '', findingType: '', q: '' };
  currentPage = 1;
  readonly pageSize = 25;
  detecting = false;

  selected: ReconciliationFindingDetail | null = null;
  loadingDetail = false;
  detailError = '';
  action: ReviewAction | null = null;
  notes = '';
  resolutionReference = '';
  saving = false;
  formError = '';

  duplicates: DuplicatePaymentPage | null = null;
  loadingDuplicates = false;
  duplicatesError = '';
  duplicateFilters = { windowMinutes: '30', from: '', to: '' };
  duplicatePage = 1;

  private listRequest?: Subscription;
  private detailRequest?: Subscription;
  private duplicatesRequest?: Subscription;

  ngOnInit(): void {
    this.filters.severity = this.initialSeverity;
    this.load();
    this.destroyRef.onDestroy(() => {
      this.listRequest?.unsubscribe();
      this.detailRequest?.unsubscribe();
      this.duplicatesRequest?.unsubscribe();
    });
  }

  // --- Listado ---------------------------------------------------------------

  load(page = 1): void {
    this.currentPage = page;
    // Una respuesta tardía de otros filtros no pisa la vigente.
    this.listRequest?.unsubscribe();
    this.loading = true;
    this.error = '';
    this.loadingChange.emit(true);
    const params: Record<string, string> = { page: String(page), limit: String(this.pageSize) };
    for (const [key, value] of Object.entries(this.filters)) if (value.trim()) params[key] = value.trim();
    this.listRequest = this.api.findings(params).pipe(finalize(() => {
      this.loading = false;
      this.loadingChange.emit(false);
      this.cdr.markForCheck();
    })).subscribe({
      next: (result) => { this.page = result; },
      error: (error) => { this.error = apiErrorMessage(error, 'No pudimos cargar las excepciones.'); }
    });
  }

  applyFilters(): void { this.load(1); }

  clearFilters(): void {
    this.filters = { severity: '', reviewStatus: '', findingType: '', q: '' };
    this.load(1);
  }

  get hasFilters(): boolean {
    return Object.values(this.filters).some((value) => value.trim() !== '');
  }

  runDetection(): void {
    if (this.detecting) return;
    this.detecting = true;
    this.api.runDetection().pipe(finalize(() => {
      this.detecting = false;
      this.cdr.markForCheck();
    })).subscribe({
      next: (result) => {
        this.toast.success(result.detected === 0
          ? 'Sin inconsistencias: todo cuadra.'
          : `${result.detected} inconsistencias detectadas.`);
        this.load(1);
        this.detected.emit();
      },
      error: (error) => this.toast.error(apiErrorMessage(error, 'No pudimos ejecutar la detección.'))
    });
  }

  // --- Detalle ---------------------------------------------------------------

  /**
   * `keepAction` conserva la acción y su aviso: tras un conflicto se recarga
   * el estado actual sin borrar el mensaje que lo explica.
   */
  open(finding: ReconciliationFinding, keepAction = false): void {
    this.detailRequest?.unsubscribe();
    if (!keepAction) {
      this.selected = null;
      this.closeAction();
    }
    this.loadingDetail = true;
    this.detailError = '';
    this.detailRequest = this.api.finding(finding.id).pipe(finalize(() => {
      this.loadingDetail = false;
      this.cdr.markForCheck();
    })).subscribe({
      next: (detail) => { this.selected = detail; },
      error: (error) => { this.detailError = apiErrorMessage(error, 'No pudimos abrir la excepción.'); }
    });
  }

  closeDetail(): void {
    this.detailRequest?.unsubscribe();
    this.selected = null;
    this.detailError = '';
    this.closeAction();
  }

  isOpen(finding: ReconciliationFinding): boolean {
    return this.selected?.id === finding.id;
  }

  /** Acciones posibles según el estado actual; el servidor vuelve a decidir. */
  get availableActions(): ReviewAction[] {
    if (!this.selected || !this.canReview) return [];
    const status = this.selected.reviewStatus;
    const closed = CLOSED_STATUSES.has(status);
    const actions: ReviewAction[] = ['NOTE'];
    if (status !== 'UNDER_REVIEW') actions.push('UNDER_REVIEW');
    if (!closed) actions.push('RESOLVED', 'ACCEPTED', 'FALSE_POSITIVE');
    return actions;
  }

  startAction(action: ReviewAction): void {
    this.action = action;
    this.notes = '';
    this.formError = '';
    this.resolutionReference = action === 'RESOLVED'
      ? (this.selected?.resolutionCandidates[0]?.id ?? '') : '';
  }

  closeAction(): void {
    this.action = null;
    this.notes = '';
    this.resolutionReference = '';
    this.formError = '';
  }

  get canSubmitAction(): boolean {
    if (!this.action || this.saving || this.notes.trim().length < 5) return false;
    return this.action !== 'RESOLVED' || Boolean(this.resolutionReference);
  }

  submitAction(): void {
    const finding = this.selected;
    const action = this.action;
    if (!finding || !action || !this.canSubmitAction) return;
    this.saving = true;
    this.formError = '';
    const expectedStatus = finding.reviewStatus;
    const request = action === 'NOTE'
      ? this.api.addFindingNote(finding.id, { notes: this.notes.trim(), expectedStatus })
      : this.api.reviewFinding(finding.id, {
        reviewStatus: action,
        notes: this.notes.trim(),
        expectedStatus,
        ...(action === 'RESOLVED' ? { resolutionReference: this.resolutionReference } : {})
      });
    request.pipe(finalize(() => {
      this.saving = false;
      this.cdr.markForCheck();
    })).subscribe({
      next: () => {
        this.toast.success(action === 'NOTE' ? 'Nota agregada al historial.' : 'Excepción actualizada.');
        this.closeAction();
        this.open(finding);
        this.load(this.currentPage);
      },
      error: (error) => {
        this.formError = apiErrorMessage(error, 'No pudimos guardar el cambio.');
        // Si otra persona la cambió, se muestra su estado actual.
        if ((error as { error?: { code?: string } })?.error?.code === 'FINDING_STALE') {
          this.action = null;
          this.open(finding, true);
        }
      }
    });
  }

  historyText(entry: FindingHistoryEntry): string {
    if (entry.action === 'RECONCILIATION_FINDING_NOTED') return 'Nota de investigación';
    const to = entry.to ? STATUS_LABELS[entry.to] ?? entry.to : '';
    return to ? `Estado: ${to}` : 'Revisión';
  }

  // --- Duplicados ------------------------------------------------------------

  showView(view: 'findings' | 'duplicates'): void {
    this.view = view;
    if (view === 'duplicates' && !this.duplicates && !this.loadingDuplicates) this.loadDuplicates(1);
  }

  get duplicateRangeInvalid(): boolean {
    const { from, to } = this.duplicateFilters;
    return Boolean(from && to && from > to);
  }

  loadDuplicates(page = 1): void {
    if (this.duplicateRangeInvalid) return;
    this.duplicatePage = page;
    this.duplicatesRequest?.unsubscribe();
    this.loadingDuplicates = true;
    this.duplicatesError = '';
    const params: Record<string, string> = {
      page: String(page), limit: String(this.pageSize), windowMinutes: this.duplicateFilters.windowMinutes
    };
    if (this.duplicateFilters.from) params['from'] = this.duplicateFilters.from;
    if (this.duplicateFilters.to) params['to'] = this.duplicateFilters.to;
    this.duplicatesRequest = this.api.duplicatePayments(params).pipe(finalize(() => {
      this.loadingDuplicates = false;
      this.cdr.markForCheck();
    })).subscribe({
      next: (result) => { this.duplicates = result; },
      error: (error) => { this.duplicatesError = apiErrorMessage(error, 'No pudimos buscar cobros duplicados.'); }
    });
  }

  // --- Presentación ----------------------------------------------------------

  amount(value: string | null | undefined, currency: string | null | undefined): string {
    if (value === null || value === undefined || value === '') return '—';
    return money(Number(value), currency || 'DOP');
  }

  findingLabel(type: string): string {
    return FINDING_LABELS[type] ?? 'Inconsistencia';
  }
}

export type ReviewAction = 'NOTE' | 'UNDER_REVIEW' | 'RESOLVED' | 'ACCEPTED' | 'FALSE_POSITIVE';

const CLOSED_STATUSES = new Set(['RESOLVED', 'ACCEPTED', 'FALSE_POSITIVE']);

export const ACTION_LABELS: Record<ReviewAction, string> = {
  NOTE: 'Agregar nota',
  UNDER_REVIEW: 'Investigar',
  RESOLVED: 'Resolver',
  ACCEPTED: 'Aceptar diferencia',
  FALSE_POSITIVE: 'Falso positivo'
};

const STATUS_LABELS: Record<string, string> = {
  PENDING_REVIEW: 'Pendiente',
  UNDER_REVIEW: 'En investigación',
  RESOLVED: 'Resuelta',
  ACCEPTED: 'Diferencia aceptada',
  FALSE_POSITIVE: 'Falso positivo'
};

const SEVERITY_LABELS: Record<string, string> = {
  CRITICAL: 'Crítica',
  WARNING: 'Advertencia',
  INFO: 'Informativa'
};

/** Nombres legibles de cada hallazgo; el backend devuelve el código estable. */
const FINDING_LABELS: Record<string, string> = {
  PAYMENT_WITHOUT_ALLOCATION: 'Pago sin distribución',
  ALLOCATION_SUM_MISMATCH: 'La distribución no suma el pago',
  ALLOCATION_BREAKDOWN_MISMATCH: 'Las partes no suman su total',
  PAYMENT_WITHOUT_RECEIPT: 'Pago sin recibo',
  RECEIPT_WITHOUT_CONFIRMED_PAYMENT: 'Recibo sin pago confirmado',
  SCHEDULE_TOTAL_MISMATCH: 'La amortización no cuadra',
  INSTALLMENT_OVERPAID: 'Cuota cobrada de más',
  DISBURSED_WITHOUT_CONFIRMATION: 'Préstamo activo sin desembolso confirmado'
};
