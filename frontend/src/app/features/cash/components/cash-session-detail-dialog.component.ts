import { ApiErrorComponent } from '../../../shared/ui/api-error.component';
import { WorkflowStatusComponent } from '../../../shared/ui/workflow-status.component';
import { BlockedActionComponent } from '../../../shared/ui/blocked-action.component';
import type { CashSessionWorkflowView } from '../domain/cash-session-workflow';
import { AppDatePipe } from '../../../shared/format/format.pipes';
import { CommonModule } from '@angular/common';
import { Component, EventEmitter, Input, Output } from '@angular/core';
import { FormsModule, NgForm } from '@angular/forms';
import {
  LucidePlus as Plus,
  LucideX as X
} from '@lucide/angular';
import { AccessibleDialogDirective } from '../../../shared/ui/accessible-dialog.directive';
import { AccessibleTablesDirective } from '../../../shared/ui/accessible-tables.directive';
import { IconComponent } from '../../../shared/ui/icon.component';
import type { CashDifference, CashFundDelivery, CashSessionDetail } from '../models/cash.models';
import {
  cashierCashSummary, closureChecklist, countSummary, declarationDifference,
  type CashierCashSummary, type ClosureChecklist, type ClosureOutcome, type CountSummary
} from '../domain/cashier-day';
import type {
  CashActionKind,
  CashDenominationEntry,
  CashDeclarationLineForm
} from '../domain/cash-page.types';
import { denominationLinesTotal } from '../domain/cash-page.types';
import {
  cashEvidencePurposeLabel,
  cashMoney,
  cashMovementLabel,
  cashPaymentMethodLabel,
  cashStatusLabel
} from '../domain/cash-page.logic';
import { CashDenominationGridComponent } from './cash-denomination-grid.component';
import { StatusBadgeComponent } from '../../../shared/ui/status-badge.component';

export interface CashClosureEvidenceSelection {
  event: Event;
  line: CashDeclarationLineForm;
}

@Component({
  selector: 'app-cash-session-detail-dialog',
  standalone: true,
  imports: [ApiErrorComponent, WorkflowStatusComponent, BlockedActionComponent, AppDatePipe, StatusBadgeComponent, CommonModule, FormsModule, IconComponent, AccessibleDialogDirective, AccessibleTablesDirective, CashDenominationGridComponent],
  templateUrl: './cash-session-detail-dialog.component.html',
  styleUrl: './cash-session-detail-dialog.component.scss'
})
export class CashSessionDetailDialogComponent {
  @Input({ required: true }) detail!: CashSessionDetail;
  @Input({ required: true }) declarationLines: CashDeclarationLineForm[] = [];
  @Input({ required: true }) declarationObservations = '';
  @Input({ required: true }) saving = false;
  @Input({ required: true }) declarationUploading = false;
  @Input({ required: true }) modalError = '';
  @Input({ required: true }) canSubmit = false;
  @Input({ required: true }) canReview = false;
  @Input({ required: true }) canApprove = false;
  @Input({ required: true }) canClose = false;
  @Input({ required: true }) canReopen = false;
  @Input({ required: true }) canAddMovement = false;
  @Input({ required: true }) canReverseMovement = false;
  @Input({ required: true }) ownerResponsible = false;
  /** Estado, motivo y siguiente paso ya redactados por la fachada. */
  @Input() workflow: CashSessionWorkflowView | null = null;
  /** Entregas y devoluciones vivas; la lista previa al cierre mira las de esta jornada. */
  @Input() pendingDeliveries: readonly CashFundDelivery[] = [];
  /** Diferencias del cajero sin explicar. */
  @Input() pendingDifferences: readonly CashDifference[] = [];
  @Input() currentUserId = '';
  /** Cierre recién enviado: el diálogo pasa a enseñar el resultado. */
  @Input() closureResult: ClosureOutcome | null = null;

  @Input() canReturn = false;
  @Input() canCancelReturn = false;
  @Input() canReviewHandoffCustody = false;
  @Input() canRequestHistoricalRecovery = false;
  @Output() readonly historicalRecoveryRequested = new EventEmitter<void>();
  @Output() readonly handoffCustodyRequested = new EventEmitter<string>();
  @Output() readonly cancelPendingReturnRequested = new EventEmitter<string>();
  @Input() showReturn = false;
  @Input() returnEntries: CashDenominationEntry[] = [];
  @Input() returnReason = '';
  @Input() returnTotal = 0;
  @Output() readonly returnRequested = new EventEmitter<void>();
  @Output() readonly returnSubmitted = new EventEmitter<void>();
  @Output() readonly returnCancelled = new EventEmitter<void>();
  @Output() readonly returnReasonChange = new EventEmitter<string>();
  @Output() readonly refreshRequested = new EventEmitter<void>();
  get handoffBlocked(): boolean {
    const h = this.detail.handoff;
    return !!h && (h.amountDue !== 0 || !!h.pendingDelivery || !!h.pendingTransfer);
  }
  get reopenBlockedReason(): string {
    const h = this.detail.handoff;
    if (h?.pendingDelivery || h?.pendingTransfer) return 'Primero debes resolver la entrega o transferencia pendiente.';
    if (h?.confirmedReturn) return 'El efectivo ya fue entregado y confirmado. Finaliza la jornada; no se puede reabrir.';
    return '';
  }
  @Output() readonly closed = new EventEmitter<void>();
  @Output() readonly declarationObservationsChange = new EventEmitter<string>();
  @Output() readonly declarationSubmitted = new EventEmitter<NgForm>();
  @Output() readonly closureEvidenceSelected =
    new EventEmitter<CashClosureEvidenceSelection>();
  @Output() readonly evidenceOpened = new EventEmitter<string>();
  @Output() readonly movementRequested = new EventEmitter<void>();
  @Output() readonly movementReversalRequested = new EventEmitter<string>();
  @Output() readonly actionRequested = new EventEmitter<CashActionKind>();
  @Output() readonly deliveryConfirmRequested = new EventEmitter<string>();
  @Output() readonly differenceRequested = new EventEmitter<string>();

  readonly icons = { Plus, X };
  readonly statusLabel = cashStatusLabel;
  readonly methodLabel = cashPaymentMethodLabel;
  readonly movementLabel = cashMovementLabel;
  readonly evidencePurposeLabel = cashEvidencePurposeLabel;
  readonly money = cashMoney;

  selectClosureEvidence(
    event: Event,
    line: CashDeclarationLineForm
  ): void {
    this.closureEvidenceSelected.emit({ event, line });
  }

  recalcDeclaredAmount(line: CashDeclarationLineForm): void {
    line.declaredAmount = denominationLinesTotal(line.denominationLines);
  }

  /** Cada billete tecleado actualiza el declarado: el servidor exige que cuadren. */
  countChanged(line: CashDeclarationLineForm, total: number): void {
    line.declaredAmount = total;
  }

  /** Saldo inicial + entradas − salidas = esperado, sin cuentas contables. */
  get cashSummary(): CashierCashSummary | null {
    return cashierCashSummary(this.detail);
  }

  get checklist(): ClosureChecklist {
    return closureChecklist({
      sessionId: this.detail.session.id,
      userId: this.currentUserId,
      deliveries: this.pendingDeliveries,
      differences: this.pendingDifferences,
      money: cashMoney
    });
  }

  expectedFor(method: string): number {
    return this.detail.summary.find((line) => line.code === method)?.expectedAmount ?? 0;
  }

  count(line: CashDeclarationLineForm): CountSummary {
    return countSummary(line, this.expectedFor(line.method));
  }

  /** Efectivo contado (billetes si los hay; si no, lo declarado). */
  get cashCounted(): number {
    const line = this.declarationLines.find((item) => item.method === 'CASH');
    return line ? this.count(line).counted : 0;
  }

  /** Diferencia de toda la declaración, en vivo. */
  get declarationDifference(): number {
    return declarationDifference(this.declarationLines, this.detail.summary);
  }

  get submitBlocked(): boolean {
    return this.checklist.blockers.length > 0;
  }

  /** «Ver resumen de jornada»: baja a las declaraciones, ya en pantalla. */
  showSummary(): void {
    document.querySelector('.closure-card')?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  }

  differenceKind(value: number): 'BALANCED' | 'SHORTAGE' | 'OVERAGE' {
    return value === 0 ? 'BALANCED' : value < 0 ? 'SHORTAGE' : 'OVERAGE';
  }
}
