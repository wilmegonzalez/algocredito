import { WorkflowStatusComponent } from '../../../shared/ui/workflow-status.component';
import { loanWorkflow, type LoanWorkflowView } from '../domain/loan-next-step';
import { Component, EventEmitter, Input, Output } from '@angular/core';
import { RouterLink } from '@angular/router';
import {
  LucideArrowLeft as ArrowLeft,
  LucideHandCoins as HandCoins,
  LucidePenLine as PenLine,
  LucideShieldCheck as ShieldCheck
} from '@lucide/angular';
import { IconComponent } from '../../../shared/ui/icon.component';
import { StatusBadgeComponent } from '../../../shared/ui/status-badge.component';
import type { LoanDetail } from '../models/loans.models';
import { isLiveLoanStatus } from '../../../shared/utils/loan-status';

export type LoanHeaderAction = 'EDIT' | 'REJECT' | 'APPROVE' | 'DISBURSE';

@Component({
  selector: 'app-loan-detail-header',
  standalone: true,
  imports: [WorkflowStatusComponent, RouterLink, IconComponent, StatusBadgeComponent],
  templateUrl: './loan-detail-header.component.html',
  styleUrl: './loan-detail-header.component.scss'
})
export class LoanDetailHeaderComponent {
  @Input({ required: true }) loan!: LoanDetail;
  @Input() canViewOperations = false;
  @Input() canEdit = false;
  @Input() editable = false;
  @Input() canApprove = false;
  /** Puede rechazar: no creó la solicitud (aunque no pueda aprobarla). */
  @Input() canReject = false;
  /** Creó la solicitud y no es propietario: no se ofrecen Aprobar/Rechazar. */
  @Input() awaitingOtherReviewer = false;
  /** Motivo, decidido por el backend, por el que no puede aprobar. */
  @Input() reviewNotice = '';
  @Input() reviewable = false;
  @Input() approvable = false;
  @Input() canDisburse = false;
  @Input() canRegisterPayment = false;

  @Output() readonly actionRequested = new EventEmitter<LoanHeaderAction>();

  readonly icons = { ArrowLeft, HandCoins, PenLine, ShieldCheck };
  readonly isLiveLoanStatus = isLiveLoanStatus;

  dateOnly(value?: string | null): string {
    if (!value) return '—';
    const datePart = value.slice(0, 10);
    return new Intl.DateTimeFormat('es-DO', {
      day: 'numeric',
      month: 'short',
      year: 'numeric'
    }).format(new Date(`${datePart}T12:00:00`));
  }

  get workflow(): LoanWorkflowView {
    return loanWorkflow(
      {
        id: this.loan.id,
        status: this.loan.status,
        statusReason: this.loan.statusReason,
        missingRequirements: this.loan.readiness?.missingRequirements ?? [],
        balance: this.loan.balance
      },
      {
        canApprove: this.canApprove && this.approvable,
        awaitingOtherReviewer: this.awaitingOtherReviewer,
        reviewNotice: this.reviewNotice,
        canDisburse: this.canDisburse,
        canRegisterPayment: this.canRegisterPayment,
        canEdit: this.canEdit && this.editable
      }
    );
  }
}
