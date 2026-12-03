import { CommonModule } from '@angular/common';
import { ChangeDetectorRef, Component, DestroyRef, inject, OnInit } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { finalize } from 'rxjs';
import { ConfirmationService } from '../../../core/confirmation.service';
import { ToastService } from '../../../core/toast.service';
import { StatusBadgeComponent } from '../../../shared/ui/status-badge.component';
import { REASON_MIN_LENGTH } from '../../../shared/utils/reason';
import { apiErrorMessage } from '../../../shared/utils/ui-error';
import { AccountsApi } from '../accounts-api.service';
import { LINK_BASIS_LABELS, LINK_STATUS_LABELS, RELATIONSHIP_LABELS } from '../accounts.labels';
import type { DeclarationReviewItem, IdentityLink } from '../accounts.models';
import { clientDisplayName, ClientNamePipe } from '../../../shared/format/client-name';

type LinkDecision = 'CONFIRMED' | 'DISMISSED' | 'ENDED';

/**
 * Conflictos de interés (161): vínculos usuario-cliente detectados o
 * declarados y revisión de declaraciones. El backend decide quién puede
 * resolver (nunca la persona implicada) y oculta el documento completo.
 */
@Component({
  selector: 'app-identity-conflicts',
  standalone: true,
  imports: [ClientNamePipe, CommonModule, FormsModule, StatusBadgeComponent],
  templateUrl: './identity-conflicts.component.html',
  styleUrl: './identity-conflicts.component.scss'
})
export class IdentityConflictsComponent implements OnInit {
  private readonly api = inject(AccountsApi);
  private readonly confirmation = inject(ConfirmationService);
  private readonly toast = inject(ToastService);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly destroy = inject(DestroyRef);
  readonly basisLabels = LINK_BASIS_LABELS;
  readonly statusLabels = LINK_STATUS_LABELS;
  readonly relationshipLabels = RELATIONSHIP_LABELS;
  links: IdentityLink[] = [];
  declarations: DeclarationReviewItem[] = [];
  status = 'PENDING';
  error = ''; busy = false;

  ngOnInit() { this.load(); }

  load() {
    this.error = '';
    this.api.conflicts(this.status).pipe(finalize(() => this.cdr.markForCheck()), takeUntilDestroyed(this.destroy))
      .subscribe({ next: data => this.links = data.items, error: e => this.error = apiErrorMessage(e, 'No pudimos consultar los conflictos.') });
    this.api.declarations().pipe(finalize(() => this.cdr.markForCheck()), takeUntilDestroyed(this.destroy))
      .subscribe({ next: data => this.declarations = data.items, error: e => this.error = apiErrorMessage(e, 'No pudimos consultar las declaraciones.') });
  }

  tone(status: IdentityLink['status']) {
    if (status === 'PENDING') return 'WARNING' as const;
    if (status === 'CONFIRMED') return 'NEGATIVE' as const;
    return 'NEUTRAL' as const;
  }

  canDismiss(link: IdentityLink) { return link.status === 'PENDING' && link.basis === 'DOCUMENT_MATCH'; }

  async resolve(link: IdentityLink, decision: LinkDecision) {
    if (this.busy) return;
    const titles: Record<LinkDecision, string> = {
      CONFIRMED: 'Confirmar vínculo', DISMISSED: 'Descartar coincidencia', ENDED: 'Terminar vínculo'
    };
    const messages: Record<LinkDecision, string> = {
      CONFIRMED: `${link.userName} quedará vinculado a ${clientDisplayName(link)}: no podrá decidir sobre sus cuentas ni su perfil de cumplimiento.`,
      DISMISSED: 'Solo procede si son personas distintas con el mismo documento. Queda auditado con tu nombre.',
      ENDED: 'El vínculo deja de bloquear decisiones desde hoy. La historia se conserva.'
    };
    const reason = await this.confirmation.askReason({
      title: titles[decision], message: messages[decision], confirmLabel: titles[decision],
      tone: decision === 'CONFIRMED' ? 'primary' : 'danger',
      reason: { label: 'Motivo', minLength: REASON_MIN_LENGTH, maxLength: 1000 }
    });
    if (reason === null) return;
    this.busy = true;
    this.api.resolveConflict(link.id, decision, link.version, reason)
      .pipe(finalize(() => { this.busy = false; this.cdr.markForCheck(); }), takeUntilDestroyed(this.destroy))
      .subscribe({
        next: data => { this.links = data.items; this.toast.success('Vínculo actualizado.'); this.load(); },
        error: e => this.toast.error(apiErrorMessage(e, 'No pudimos resolver el vínculo.'))
      });
  }

  async review(item: DeclarationReviewItem, decision: 'ACCEPTED' | 'RETURNED') {
    if (this.busy) return;
    const reason = await this.confirmation.askReason({
      title: decision === 'ACCEPTED' ? 'Aceptar declaración' : 'Devolver declaración',
      message: `Declaración ${item.version} de ${item.userName}.`,
      confirmLabel: decision === 'ACCEPTED' ? 'Aceptar' : 'Devolver',
      tone: decision === 'ACCEPTED' ? 'primary' : 'danger',
      reason: { label: 'Motivo', minLength: REASON_MIN_LENGTH, maxLength: 1000 }
    });
    if (reason === null) return;
    this.busy = true;
    this.api.reviewDeclaration(item.id, decision, reason)
      .pipe(finalize(() => { this.busy = false; this.cdr.markForCheck(); }), takeUntilDestroyed(this.destroy))
      .subscribe({
        next: data => { this.declarations = data.items; this.toast.success('Revisión registrada.'); },
        error: e => this.toast.error(apiErrorMessage(e, 'No pudimos registrar la revisión.'))
      });
  }
}
