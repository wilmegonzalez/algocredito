import { CommonModule } from '@angular/common';
import {
  ChangeDetectionStrategy, ChangeDetectorRef, Component, DestroyRef, inject, Input, OnChanges, OnInit, SimpleChanges
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { LucideX as X } from '@lucide/angular';
import { finalize, type Subscription } from 'rxjs';
import { BranchSelectionService } from '../../../core/branch-selection.service';
import { ToastService } from '../../../core/toast.service';
import { AccessibleDialogDirective } from '../../../shared/ui/accessible-dialog.directive';
import { IconComponent } from '../../../shared/ui/icon.component';
import { StatusBadgeComponent, type StatusTone } from '../../../shared/ui/status-badge.component';
import { apiErrorMessage } from '../../../shared/utils/ui-error';
import { AccountsApi } from '../accounts-api.service';
import { AUTODEBIT_ALERT_KIND_LABELS, AUTODEBIT_ALERT_STATUS_LABELS, AUTODEBIT_OUTCOME_LABELS, formatMoneyText, newIdempotencyKey } from '../accounts.labels';
import type {
  AutoDebitException, AutoDebitExceptionDetail, AutoDebitExceptionSummary, AutoDebitExceptionView, AutoDebitFailureClass,
  AutoDebitObligationState, AutoDebitSituation
} from '../accounts.models';

const VIEWS: Array<{ view: AutoDebitExceptionView; label: string; count: keyof AutoDebitExceptionSummary | null }> = [
  { view: 'ATTENTION', label: 'Requieren atención', count: 'attention' },
  { view: 'FAILED', label: 'Fallidos', count: 'failed' },
  { view: 'RESCHEDULED', label: 'Reprogramados', count: 'rescheduled' },
  { view: 'PENDING', label: 'Pendientes', count: 'pending' },
  { view: 'COMPLETED', label: 'Completados', count: 'completed' },
  { view: 'ALL', label: 'Todos', count: null }
];
const SITUATION: Readonly<Record<AutoDebitSituation, { label: string; tone: StatusTone }>> = {
  PENDING: { label: 'Programado', tone: 'INFO' },
  RESCHEDULED: { label: 'Reprogramado', tone: 'WARNING' },
  FAILED: { label: 'Fallido', tone: 'NEGATIVE' },
  COMPLETED: { label: 'Completado', tone: 'POSITIVE' },
  CLOSED: { label: 'Cancelado o revertido', tone: 'NEUTRAL' }
};
const CLASS_LABELS: Readonly<Record<AutoDebitFailureClass, string>> = {
  TECHNICAL: 'Falla técnica', OPERATIONAL: 'Falla operativa', BUSINESS: 'Motivo del cliente'
};
const OBLIGATION_LABELS: Readonly<Record<AutoDebitObligationState, string>> = {
  PAID: 'Cuota cobrada', PENDING: 'Cuota pendiente', UNKNOWN: 'Cuota sustituida o sin datos'
};

/**
 * Bandeja de débitos automáticos para gestionar excepciones. Solo consulta y
 * registra observaciones: no reintenta, no cobra ni cambia estados. La cuota
 * pendiente se recupera con el cobro canónico de Pagos, que vuelve a validar
 * mandato, fondos y préstamo. El servidor decide alcance y permisos.
 */
@Component({
  selector: 'app-autodebit-exceptions',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CommonModule, FormsModule, RouterLink, IconComponent, StatusBadgeComponent, AccessibleDialogDirective],
  templateUrl: './autodebit-exceptions.component.html',
  styleUrl: './autodebit-exceptions.component.scss'
})
export class AutoDebitExceptionsComponent implements OnInit, OnChanges {
  private readonly api = inject(AccountsApi);
  private readonly toast = inject(ToastService);
  private readonly branches = inject(BranchSelectionService);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly destroy = inject(DestroyRef);
  /** Abre el detalle de un débito al cargar (por ejemplo, desde una alerta). */
  @Input() openId: string | null = null;
  readonly views = VIEWS;
  readonly icons = { X };
  readonly money = formatMoneyText;
  readonly situation = SITUATION;
  readonly classLabels = CLASS_LABELS;
  readonly obligationLabels = OBLIGATION_LABELS;
  readonly outcomeLabels = AUTODEBIT_OUTCOME_LABELS;
  readonly alertKindLabels = AUTODEBIT_ALERT_KIND_LABELS;
  readonly alertStatusLabels = AUTODEBIT_ALERT_STATUS_LABELS;
  view: AutoDebitExceptionView = 'ATTENTION';
  branchId = ''; search = ''; from = ''; to = '';
  items: AutoDebitException[] = [];
  summary: AutoDebitExceptionSummary | null = null;
  total = 0; page = 1; readonly pageSize = 20;
  loading = false; loaded = false; error = '';
  detail: AutoDebitExceptionDetail | null = null;
  detailError = ''; noteText = ''; noteBusy = false; private noteKey = newIdempotencyKey();
  private request: Subscription | null = null;

  get branchOptions() { return this.branches.context()?.branches ?? []; }
  get pages() { return Math.max(1, Math.ceil(this.total / this.pageSize)); }
  get periodInvalid() { return Boolean(this.from && this.to && this.from > this.to); }

  ngOnInit() { this.load(); }
  ngOnChanges(changes: SimpleChanges) {
    if (changes['openId'] && this.openId) this.openById(this.openId);
  }

  load() {
    if (this.periodInvalid) { this.error = 'El período es inválido: la fecha inicial es posterior a la final.'; return; }
    this.request?.unsubscribe();
    this.loading = true; this.error = '';
    this.request = this.api.autoDebitExceptions({ view: this.view, page: this.page, pageSize: this.pageSize,
      branchId: this.branchId || undefined, search: this.search.trim() || undefined, from: this.from || undefined, to: this.to || undefined })
      .pipe(finalize(() => { this.loading = false; this.cdr.markForCheck(); }), takeUntilDestroyed(this.destroy))
      .subscribe({
        next: page => { this.items = page.items; this.total = page.total; this.summary = page.summary; this.loaded = true; },
        error: e => { this.items = []; this.total = 0; this.error = apiErrorMessage(e, 'No pudimos cargar los débitos automáticos.'); }
      });
  }
  setView(view: AutoDebitExceptionView) { if (this.view !== view) { this.view = view; this.page = 1; this.load(); } }
  applyFilters() { this.page = 1; this.load(); }
  clearFilters() { this.branchId = ''; this.search = ''; this.from = ''; this.to = ''; this.applyFilters(); }
  go(page: number) { this.page = page; this.load(); }

  open(item: AutoDebitException) { this.openById(item.id); }
  openById(id: string) {
    this.detailError = '';
    this.api.autoDebitException(id).pipe(finalize(() => this.cdr.markForCheck()), takeUntilDestroyed(this.destroy))
      .subscribe({
        next: detail => { this.detail = detail; this.noteText = ''; this.noteKey = newIdempotencyKey(); },
        error: e => { this.error = apiErrorMessage(e, 'No pudimos abrir el débito automático.'); }
      });
  }
  close() { this.detail = null; this.detailError = ''; }
  backdrop(event: MouseEvent) { if (event.target === event.currentTarget) this.close(); }

  addNote() {
    const detail = this.detail, note = this.noteText.trim();
    if (!detail || this.noteBusy || note.length < 3) return;
    this.noteBusy = true; this.detailError = '';
    // La misma clave en un reintento devuelve la misma observación, sin duplicarla.
    this.api.addAutoDebitExceptionNote(detail.id, note, this.noteKey)
      .pipe(finalize(() => { this.noteBusy = false; this.cdr.markForCheck(); }), takeUntilDestroyed(this.destroy))
      .subscribe({
        next: result => {
          if (this.detail?.id === detail.id) this.detail = { ...this.detail, notes: result.notes };
          this.noteText = ''; this.noteKey = newIdempotencyKey();
          this.toast.success('Observación registrada.');
        },
        error: e => { this.detailError = apiErrorMessage(e, 'No pudimos registrar la observación.'); }
      });
  }
  noteChanged() { this.noteKey = newIdempotencyKey(); }
}
