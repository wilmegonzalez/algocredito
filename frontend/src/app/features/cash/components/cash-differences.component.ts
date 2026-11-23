import { CashCountSummaryComponent } from './cash-count-summary.component';
import { ApiErrorComponent } from '../../../shared/ui/api-error.component';
import { RowActionsMenuComponent, type RowAction } from '../../../shared/ui/row-actions-menu.component';
import { StatusBadgeComponent } from '../../../shared/ui/status-badge.component';
import { AppDatePipe } from '../../../shared/format/format.pipes';
import { MoneyPipe } from '../../../shared/format/format.pipes';
import { PaginationBarComponent } from '../../../shared/ui/pagination-bar.component';
import { CommonModule } from '@angular/common';
import { Component, EventEmitter, Input, OnChanges, Output, SimpleChanges } from '@angular/core';
import { FormsModule } from '@angular/forms';
import {
  LucideScale as Scale,
  LucideShieldAlert as ShieldAlert,
  LucideX as X
} from '@lucide/angular';
import { IconComponent } from '../../../shared/ui/icon.component';
import {
  cashDifferenceClassificationLabel,
  cashDifferenceIsOpen,
  cashDifferenceOriginLabel,
  cashDifferenceStatusLabel
} from '../domain/cash-page.logic';
import type {
  CashDifference,
  CashDifferenceDetail,
  CashHistoryFilters
} from '../models/cash.models';

export type CashDifferenceDecision =
  'JUSTIFY' | 'APPROVED' | 'REJECTED' | 'ESCALATED';

/**
 * Censo de sobrantes y faltantes. La pantalla solo muestra el expediente y
 * ofrece la acción que corresponde a su estado: quién puede explicar, decidir,
 * aprobar o cerrar lo resuelve el backend, que además impide que el
 * responsable se revise a sí mismo. OWNER unipersonal puede resolver y cerrar
 * directamente, pero backend registra esa excepción y la compensación.
 *
 * Aquí no existe ninguna acción para editar o borrar la diferencia. Se cierra
 * con un registro compensatorio, nunca corrigiendo el movimiento original.
 */
@Component({
  selector: 'app-cash-differences',
  standalone: true,
  imports: [CashCountSummaryComponent, ApiErrorComponent, RowActionsMenuComponent, StatusBadgeComponent, AppDatePipe, MoneyPipe, PaginationBarComponent, CommonModule, FormsModule, IconComponent],
  templateUrl: './cash-differences.component.html',
  styleUrl: './cash-differences.component.scss'
})
export class CashDifferencesComponent implements OnChanges {
  @Input({ required: true }) differences: readonly CashDifference[] = [];
  @Input({ required: true }) loading = false;
  @Input({ required: true }) saving = false;
  @Input({ required: true }) canReview = false;
  @Input({ required: true }) canApprove = false;
  @Input({ required: true }) canClose = false;
  @Input({ required: true }) isOwner = false;
  @Input({ required: true }) currentUserId = '';
  @Input() filters: CashHistoryFilters = {};
  @Input() page = 1;
  @Input() pageSize = 25;
  @Input() total = 0;
  @Input() detail: CashDifferenceDetail | null = null;
  @Input() loadingDetail = false;
  @Input() error = '';

  @Output() readonly filtersChanged = new EventEmitter<CashHistoryFilters>();
  @Output() readonly pageChange = new EventEmitter<number>();
  @Output() readonly detailRequested = new EventEmitter<CashDifference>();
  @Output() readonly detailClosed = new EventEmitter<void>();
  @Output() readonly explanationRequested = new EventEmitter<CashDifference>();
  @Output() readonly decisionRequested = new EventEmitter<{
    difference: CashDifference;
    decision: CashDifferenceDecision;
  }>();
  @Output() readonly additionalApprovalRequested =
    new EventEmitter<CashDifference>();
  @Output() readonly closureRequested = new EventEmitter<CashDifference>();

  readonly icons = { Scale, ShieldAlert, X };

  /** Borrador de filtros: el rango se valida antes de consultar. */
  draft: CashHistoryFilters = {};
  rangeError = '';

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['filters']) this.draft = { ...this.filters };
  }

  get totalPages(): number {
    return Math.max(1, Math.ceil(this.total / this.pageSize));
  }

  get hasFilters(): boolean {
    const f = this.filters;
    return Boolean(f.status || f.origin || f.type || f.from || f.to);
  }

  applyFilters(): void {
    const { from, to } = this.draft;
    this.rangeError = from && to && from > to
      ? 'La fecha final no puede ser anterior a la inicial.'
      : '';
    if (this.rangeError) return;
    this.filtersChanged.emit({ ...this.draft });
  }

  clearFilters(): void {
    this.draft = {};
    this.rangeError = '';
    this.filtersChanged.emit({});
  }

  originLabel(origin: string): string {
    return cashDifferenceOriginLabel(origin);
  }

  statusLabel(status: string): string {
    return cashDifferenceStatusLabel(status);
  }

  classificationLabel(classification: string | null): string {
    return cashDifferenceClassificationLabel(classification);
  }

  isOpen(difference: CashDifference): boolean {
    return cashDifferenceIsOpen(difference.status);
  }

  /** Explica quien es responsable, mientras el expediente lo espere. */
  canExplain(difference: CashDifference): boolean {
    return ['PENDING_EXPLANATION', 'PENDING'].includes(difference.status)
      && difference.responsibleUserId === this.currentUserId;
  }

  canDecide(difference: CashDifference): boolean {
    return this.canReview
      && ['UNDER_REVIEW', 'JUSTIFIED', 'ESCALATED'].includes(difference.status)
      && difference.responsibleUserId !== this.currentUserId;
  }

  canJustify(difference: CashDifference): boolean {
    return this.canReview
      && difference.status === 'UNDER_REVIEW'
      && difference.responsibleUserId !== this.currentUserId;
  }

  /** Tercer par de ojos: ni el responsable ni quien revisó. */
  canApproveAdditionally(difference: CashDifference): boolean {
    return this.canApprove
      && difference.requiresAdditionalApproval
      && !difference.additionalApprovedByUserId
      && difference.responsibleUserId !== this.currentUserId
      && difference.reviewerUserId !== this.currentUserId;
  }

  canCloseDifference(difference: CashDifference): boolean {
    const ownerDirect = this.isOwner
      && difference.responsibleUserId === this.currentUserId
      && ['UNDER_REVIEW', 'JUSTIFIED', 'APPROVED', 'REJECTED', 'ESCALATED']
        .includes(difference.status);
    if (ownerDirect) return true;
    return this.canClose
      && ['APPROVED', 'REJECTED', 'JUSTIFIED'].includes(difference.status)
      && difference.responsibleUserId !== this.currentUserId
      && (!difference.requiresAdditionalApproval
        || !!difference.additionalApprovedByUserId);
  }

  isOwnerDirectClosure(difference: CashDifference): boolean {
    return this.isOwner && difference.responsibleUserId === this.currentUserId;
  }

  /** Falta la aprobación adicional que su monto exige. */
  awaitingAdditionalApproval(difference: CashDifference): boolean {
    return difference.requiresAdditionalApproval
      && !difference.additionalApprovedByUserId;
  }

  /**
   * Acciones de la fila, en un menú. Una diferencia en revisión llegaba a
   * ofrecer seis botones en la misma celda; con el menú la tabla conserva
   * sus columnas y las decisiones quedan escritas con su nombre.
   */
  rowActions(difference: CashDifference): RowAction[] {
    const actions: RowAction[] = [];
    if (this.canExplain(difference)) {
      actions.push({ id: 'EXPLAIN', label: 'Explicar' });
    }
    if (this.canJustify(difference)) {
      actions.push({ id: 'JUSTIFY', label: 'Justificar' });
    }
    if (this.canDecide(difference)) {
      actions.push(
        { id: 'APPROVED', label: 'Aprobar' },
        { id: 'REJECTED', label: 'Rechazar', danger: true },
        { id: 'ESCALATED', label: 'Escalar' }
      );
    }
    if (this.canApproveAdditionally(difference)) {
      actions.push({ id: 'ADDITIONAL', label: 'Aprobación adicional' });
    }
    if (this.canCloseDifference(difference)) {
      actions.push({
        id: 'CLOSE',
        label: this.isOwnerDirectClosure(difference) ? 'Resolver y cerrar' : 'Cerrar'
      });
    }
    return this.saving
      ? actions.map((action) => ({ ...action, disabled: true, disabledReason: 'Guardando…' }))
      : actions;
  }

  onRowAction(difference: CashDifference, id: string): void {
    switch (id) {
      case 'EXPLAIN': this.explanationRequested.emit(difference); break;
      case 'JUSTIFY': this.decisionRequested.emit({ difference, decision: 'JUSTIFY' }); break;
      case 'APPROVED':
      case 'REJECTED':
      case 'ESCALATED':
        this.decisionRequested.emit({ difference, decision: id }); break;
      case 'ADDITIONAL': this.additionalApprovalRequested.emit(difference); break;
      case 'CLOSE': this.closureRequested.emit(difference); break;
    }
  }
}
