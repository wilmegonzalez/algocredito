import { ApiErrorComponent } from '../../../shared/ui/api-error.component';
import { AppDatePipe } from '../../../shared/format/format.pipes';
import { CommonModule } from '@angular/common';
import { Component, EventEmitter, Input, Output } from '@angular/core';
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
import type { CashAudit } from '../models/cash.models';
import { StatusBadgeComponent } from '../../../shared/ui/status-badge.component';

/**
 * Censo de arqueos. Solo aparecen una vez iniciados: nadie los conoce por
 * anticipado. Angular muestra el estado y ofrece la acción que corresponde;
 * quién puede hacer qué lo decide el backend en cada paso.
 */
@Component({
  selector: 'app-cash-audits',
  standalone: true,
  imports: [ApiErrorComponent, StatusBadgeComponent,  AppDatePipe,CommonModule, FormsModule, IconComponent],
  templateUrl: './cash-audits.component.html',
  styleUrl: './cash-audits.component.scss'
})
export class CashAuditsComponent {
  @Input({ required: true }) audits: readonly CashAudit[] = [];
  @Input({ required: true }) loading = false;
  @Input({ required: true }) saving = false;
  @Input({ required: true }) canRequest = false;
  @Input({ required: true }) canResolve = false;
  @Input({ required: true }) currentUserId = '';
  @Input({ required: true }) statusFilter = '';
  @Input() error = '';

  @Output() readonly requestCreationRequested = new EventEmitter<void>();
  @Output() readonly statusFilterChanged = new EventEmitter<string>();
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
