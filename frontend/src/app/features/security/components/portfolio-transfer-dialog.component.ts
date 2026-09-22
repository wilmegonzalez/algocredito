import { Component, EventEmitter, Input, Output, inject } from '@angular/core';
import { FormsModule, NgForm } from '@angular/forms';
import {
  LucideArrowRightLeft as ArrowRightLeft,
  LucideX as X
} from '@lucide/angular';
import { finalize } from 'rxjs';
import { ConfirmationService } from '../../../core/confirmation.service';
import { ToastService } from '../../../core/toast.service';
import { AccessibleDialogDirective } from '../../../shared/ui/accessible-dialog.directive';
import { IconComponent } from '../../../shared/ui/icon.component';
import { apiErrorMessage } from '../../../shared/utils/ui-error';
import { SecurityApiService } from '../data-access/security-api.service';
import type {
  BusinessOfficerCandidate,
  PortfolioTransferPreview,
  PortfolioTransferResult,
  TeamMember
} from '../models/security.models';

/**
 * Transferencia de cartera entre Oficiales de negocios.
 *
 * Antes de confirmar se muestra el resumen exacto de lo que va a cambiar,
 * calculado por el backend, no por esta pantalla. La operación viaja con una
 * clave de idempotencia: si la red falla y el usuario reintenta, no se
 * transfiere dos veces.
 *
 * Solo cambia la responsabilidad actual. El creador original, los pagos, las
 * gestiones históricas y los préstamos ya liquidados no se tocan.
 */
@Component({
  selector: 'app-portfolio-transfer-dialog',
  standalone: true,
  imports: [FormsModule, IconComponent, AccessibleDialogDirective],
  templateUrl: './portfolio-transfer-dialog.component.html',
  styleUrl: './portfolio-transfer-dialog.component.scss'
})
export class PortfolioTransferDialogComponent {
  private readonly securityApi = inject(SecurityApiService);
  private readonly confirmation = inject(ConfirmationService);
  private readonly toast = inject(ToastService);

  @Input({ required: true }) member!: TeamMember;
  @Input() candidates: BusinessOfficerCandidate[] = [];
  @Output() readonly closeDialog = new EventEmitter<void>();
  @Output() readonly transferred = new EventEmitter<PortfolioTransferResult>();

  readonly icons = { ArrowRightLeft, X };

  scope: 'ALL' | 'BRANCH' = 'ALL';
  targetUserId = '';
  selectedBranchIds: string[] = [];
  reason = '';
  preview: PortfolioTransferPreview | null = null;
  loadingPreview = false;
  transferring = false;
  error = '';
  /**
   * Clave de idempotencia estable durante toda la vida del diálogo: dos
   * envíos del mismo formulario son la misma operación, no dos.
   */
  private readonly idempotencyKey = `pt-${crypto.randomUUID()}`;

  ngOnInit(): void {
    this.refreshPreview();
  }

  get availableTargets(): BusinessOfficerCandidate[] {
    return this.candidates.filter((item) => item.id !== this.member.userId);
  }

  /** Sucursales donde el oficial de origen tiene cartera hoy. */
  get involvedBranches() {
    return this.preview?.branches ?? [];
  }

  get missingBranchNames(): string[] {
    const missing = new Set(this.preview?.target?.missingBranchIds ?? []);
    return this.involvedBranches
      .filter((branch) => missing.has(branch.branchId))
      .map((branch) => branch.branchName);
  }

  get blockedReason(): string {
    if (!this.preview) return '';
    if (!this.preview.clients && !this.preview.loans) {
      return 'No hay cartera viva que coincida con lo seleccionado.';
    }
    if (this.targetUserId && this.preview.target?.isEligible === false) {
      return 'El oficial de destino no tiene la función activa y vigente.';
    }
    if (this.missingBranchNames.length) {
      return 'El oficial de destino no está autorizado en: '
        + `${this.missingBranchNames.join(', ')}. Autorízalo en esas sucursales `
        + 'o transfiere por sucursal.';
    }
    return '';
  }

  toggleBranch(branchId: string, event: Event): void {
    const checked = (event.target as HTMLInputElement).checked;
    this.selectedBranchIds = checked
      ? [...new Set([...this.selectedBranchIds, branchId])]
      : this.selectedBranchIds.filter((id) => id !== branchId);
    this.refreshPreview();
  }

  onScopeChange(): void {
    if (this.scope === 'ALL') this.selectedBranchIds = [];
    this.refreshPreview();
  }

  refreshPreview(): void {
    this.loadingPreview = true;
    this.error = '';
    this.securityApi.previewPortfolioTransfer({
      sourceUserId: this.member.userId,
      targetUserId: this.targetUserId || undefined,
      scope: this.scope,
      branchIds: this.scope === 'BRANCH' ? this.selectedBranchIds : undefined
    }).pipe(finalize(() => { this.loadingPreview = false; })).subscribe({
      next: (preview) => { this.preview = preview; },
      error: (error) => {
        this.error = apiErrorMessage(
          error, 'No pudimos calcular el resumen de la transferencia.'
        );
      }
    });
  }

  async submit(form: NgForm): Promise<void> {
    if (form.invalid || this.transferring || this.blockedReason) {
      form.control.markAllAsTouched();
      return;
    }
    const target = this.availableTargets.find(
      (item) => item.id === this.targetUserId
    );
    if (!target || !this.preview) return;

    const confirmed = await this.confirmation.ask({
      title: 'Confirmar transferencia de cartera',
      message: `${this.preview.clients} cliente(s) y ${this.preview.loans} `
        + `préstamo(s) activos pasarán de ${this.member.name} a ${target.name}.`,
      detail: `Promesas abiertas que siguen a sus préstamos: ${this.preview.openPromises}. `
        + `Gestiones con seguimiento pendiente: ${this.preview.pendingFollowUps}. `
        + 'Los préstamos liquidados, los pagos y el creador original no cambian.',
      confirmLabel: 'Transferir cartera',
      tone: 'primary'
    });
    if (!confirmed) return;

    this.transferring = true;
    this.error = '';
    this.securityApi.transferPortfolio({
      sourceUserId: this.member.userId,
      targetUserId: this.targetUserId,
      scope: this.scope,
      branchIds: this.scope === 'BRANCH' ? this.selectedBranchIds : undefined,
      reason: this.reason,
      idempotencyKey: this.idempotencyKey
    }).pipe(finalize(() => { this.transferring = false; })).subscribe({
      next: (result) => {
        this.toast.success(
          result.alreadyApplied
            ? 'Esta transferencia ya se había aplicado.'
            : `Cartera transferida: ${result.clientsTransferred} cliente(s) y `
              + `${result.loansTransferred} préstamo(s).`
        );
        this.transferred.emit(result);
      },
      error: (error) => {
        this.error = apiErrorMessage(
          error, 'No pudimos transferir la cartera.'
        );
      }
    });
  }

  close(): void {
    if (!this.transferring) this.closeDialog.emit();
  }

  closeOnBackdrop(event: MouseEvent): void {
    if ((event.target as HTMLElement).classList.contains('modal-backdrop')) {
      this.close();
    }
  }
}
