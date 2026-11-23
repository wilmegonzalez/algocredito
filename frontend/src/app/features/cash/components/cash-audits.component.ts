import { CashCountSummaryComponent } from './cash-count-summary.component';
import { ApiErrorComponent } from '../../../shared/ui/api-error.component';
import { AppDatePipe, MoneyPipe } from '../../../shared/format/format.pipes';
import { PaginationBarComponent } from '../../../shared/ui/pagination-bar.component';
import { CommonModule } from '@angular/common';
import { Component, EventEmitter, Input, OnChanges, Output, SimpleChanges } from '@angular/core';
import { FormsModule } from '@angular/forms';
import {
  LucideClipboardCheck as ClipboardCheck,
  LucideLock as Lock,
  LucidePlus as Plus,
  LucideX as X
} from '@lucide/angular';
import { IconComponent } from '../../../shared/ui/icon.component';
import {
  cashAuditLocksOperations,
  cashAuditResultLabel,
  cashAuditStatusLabel,
  cashAuditTypeLabel
} from '../domain/cash-page.logic';
import type { CashAudit, CashAuditView, CashHistoryFilters } from '../models/cash.models';
import { StatusBadgeComponent } from '../../../shared/ui/status-badge.component';

/**
 * Censo de arqueos. Solo aparecen una vez iniciados: nadie los conoce por
 * anticipado. Angular muestra el estado y ofrece la acción que corresponde;
 * quién puede hacer qué lo decide el backend en cada paso.
 */
@Component({
  selector: 'app-cash-audits',
  standalone: true,
  imports: [CashCountSummaryComponent, ApiErrorComponent, StatusBadgeComponent, AppDatePipe, MoneyPipe, PaginationBarComponent, CommonModule, FormsModule, IconComponent],
  templateUrl: './cash-audits.component.html',
  styleUrl: './cash-audits.component.scss'
})
export class CashAuditsComponent implements OnChanges {
  @Input({ required: true }) audits: readonly CashAudit[] = [];
  @Input({ required: true }) loading = false;
  @Input({ required: true }) saving = false;
  @Input({ required: true }) canRequest = false;
  @Input({ required: true }) canResolve = false;
  @Input({ required: true }) currentUserId = '';
  @Input() filters: CashHistoryFilters = {};
  @Input() page = 1;
  @Input() pageSize = 25;
  @Input() total = 0;
  @Input() detail: CashAuditView | null = null;
  @Input() loadingDetail = false;
  @Input() error = '';

  @Output() readonly requestCreationRequested = new EventEmitter<void>();
  @Output() readonly filtersChanged = new EventEmitter<CashHistoryFilters>();
  @Output() readonly pageChange = new EventEmitter<number>();
  @Output() readonly detailRequested = new EventEmitter<CashAudit>();
  @Output() readonly detailClosed = new EventEmitter<void>();
  @Output() readonly countRequested = new EventEmitter<CashAudit>();
  @Output() readonly resolutionRequested = new EventEmitter<CashAudit>();
  @Output() readonly signatureRequested = new EventEmitter<{
    audit: CashAudit;
    note: string;
  }>();
  @Output() readonly cancelRequested = new EventEmitter<CashAudit>();

  readonly icons = { ClipboardCheck, Lock, Plus, X };

  signingAudit: CashAudit | null = null;
  signatureNote = '';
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
    return Boolean(this.filters.status || this.filters.type || this.filters.from || this.filters.to);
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

  participantRoleLabel(role: string): string {
    return ({ SUPERVISOR: 'Supervisor', CUSTODIAN: 'Custodio', WITNESS: 'Testigo' } as Record<string, string>)[role] ?? role;
  }

  differenceTone(audit: CashAudit): 'exact' | 'overage' | 'shortage' | null {
    if (audit.differenceAmount === null || audit.differenceAmount === undefined) return null;
    const value = Number(audit.differenceAmount);
    if (value === 0) return 'exact';
    return value > 0 ? 'overage' : 'shortage';
  }

  differenceLabel(audit: CashAudit): string {
    const tone = this.differenceTone(audit);
    if (tone === 'exact') return 'Cuadra';
    if (tone === 'overage') return 'Sobrante';
    if (tone === 'shortage') return 'Faltante';
    return 'Sin conteo';
  }

  typeLabel(type: string): string {
    return cashAuditTypeLabel(type);
  }

  statusLabel(status: string): string {
    return cashAuditStatusLabel(status);
  }

  resultLabel(result: string | null): string {
    return cashAuditResultLabel(result);
  }

  locked(audit: CashAudit): boolean {
    return cashAuditLocksOperations(audit);
  }

  target(audit: CashAudit): string {
    if (audit.auditType === 'VAULT') return `Bóveda ${audit.branchName}`;
    return audit.custodianName ?? audit.cashRegisterName ?? audit.branchName;
  }

  canDeclare(audit: CashAudit): boolean {
    return audit.status === 'OPEN';
  }

  canResolveAudit(audit: CashAudit): boolean {
    // El custodio arqueado nunca resuelve su propio arqueo; el backend lo
    // vuelve a rechazar.
    return this.canResolve
      && audit.status === 'DECLARED'
      && audit.custodianUserId !== this.currentUserId;
  }

  canSign(audit: CashAudit): boolean {
    return ['DECLARED', 'RESOLVED'].includes(audit.status);
  }

  canCancel(audit: CashAudit): boolean {
    return audit.status === 'OPEN'
      && audit.requestedByUserId === this.currentUserId;
  }

  beginSignature(audit: CashAudit): void {
    this.signingAudit = audit;
    this.signatureNote = '';
  }

  cancelSignature(): void {
    this.signingAudit = null;
    this.signatureNote = '';
  }

  confirmSignature(): void {
    if (!this.signingAudit) return;
    this.signatureRequested.emit({
      audit: this.signingAudit,
      note: this.signatureNote.trim()
    });
    this.cancelSignature();
  }
}
