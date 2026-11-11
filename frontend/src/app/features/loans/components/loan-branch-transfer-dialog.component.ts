import { Component, EventEmitter, Input, Output } from '@angular/core';
import { FormsModule, NgForm } from '@angular/forms';
import { AccessibleDialogDirective } from '../../../shared/ui/accessible-dialog.directive';
import { REASON_MIN_LENGTH } from '../../../shared/utils/reason';
import type { Branch } from '../../organization/models/organization.models';

export interface LoanBranchTransferRequest { branchId: string; reason: string; }

/**
 * Traslado de la administración del préstamo a otra sucursal. Antes era un formulario siempre abierto en la ficha;
 * ahora se pide desde «Administración» y se confirma igual que antes: la página valida, pide confirmación y llama al
 * mismo servicio.
 */
@Component({
  selector: 'app-loan-branch-transfer-dialog',
  standalone: true,
  imports: [FormsModule, AccessibleDialogDirective],
  template: `
    <div class="modal-backdrop">
      <section class="modal transfer-modal" role="dialog" aria-modal="true" aria-labelledby="loan-transfer-title">
        <div class="modal-header">
          <div>
            <h2 id="loan-transfer-title">Transferir a otra sucursal</h2>
            <p>Hoy lo administra {{ currentBranchName }}. No cambian el saldo, el cronograma, los contratos ni los pagos.</p>
          </div>
          <button class="close-button" type="button" (click)="closeRequested.emit()" aria-label="Cerrar">×</button>
        </div>
        <form #transferForm="ngForm" (ngSubmit)="submit(transferForm)">
          <div class="form-grid">
            <label class="full">Nueva sucursal administradora
              <select name="branchId" [(ngModel)]="branchId" required>
                <option value="">Selecciona una sucursal</option>
                @for (branch of options; track branch.id) {
                  <option [value]="branch.id">{{ branch.name }}</option>
                }
              </select>
            </label>
            @if (!options.length) {
              <p class="full hint">No hay otra sucursal activa a la que trasladarlo.</p>
            }
            <label class="full">Motivo
              <textarea name="reason" [(ngModel)]="reason" required [minlength]="minLength" maxlength="500"
                placeholder="Explica por qué se transfiere"></textarea>
              <small>Mínimo {{ minLength }} caracteres. Queda en la auditoría del préstamo.</small>
            </label>
          </div>
          <div class="modal-actions">
            <button type="button" class="button secondary" (click)="closeRequested.emit()">Cancelar</button>
            <button class="button primary" [disabled]="transferring || transferForm.invalid">
              {{ transferring ? 'Transfiriendo…' : 'Transferir' }}
            </button>
          </div>
        </form>
      </section>
    </div>
  `,
  styles: [`
    .transfer-modal { max-width: 560px; }
    .hint { margin: 0; color: var(--text-neutral-muted); font-size: 13px; }
    label small { color: var(--text-neutral-muted); font-weight: 500; }
  `]
})
export class LoanBranchTransferDialogComponent {
  @Input({ required: true }) branches: readonly Branch[] = [];
  @Input({ required: true }) currentBranchId: string | null | undefined = null;
  @Input() currentBranchName = 'Sucursal principal';
  @Input() transferring = false;
  @Output() readonly closeRequested = new EventEmitter<void>();
  @Output() readonly submitted = new EventEmitter<LoanBranchTransferRequest>();

  readonly minLength = REASON_MIN_LENGTH;
  branchId = '';
  reason = '';

  get options(): Branch[] {
    return this.branches.filter((branch) => branch.id !== this.currentBranchId);
  }

  submit(form: NgForm): void {
    if (form.invalid) {
      form.control.markAllAsTouched();
      return;
    }
    this.submitted.emit({ branchId: this.branchId, reason: this.reason.trim() });
  }
}
