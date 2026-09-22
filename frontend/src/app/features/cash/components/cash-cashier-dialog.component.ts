import { Component, EventEmitter, Input, OnChanges, Output } from '@angular/core';
import { FormsModule, NgForm } from '@angular/forms';
import { LucideX as X } from '@lucide/angular';
import { AccessibleDialogDirective } from '../../../shared/ui/accessible-dialog.directive';
import { IconComponent } from '../../../shared/ui/icon.component';
import type { TeamMember } from '../../security/models/security.models';
import { assignableRegisters } from '../domain/cash-page.logic';
import type { CashRegister } from '../models/cash.models';
import type { CashCashierAssignForm } from '../domain/cash-page.types';

@Component({
  selector: 'app-cash-cashier-dialog',
  standalone: true,
  imports: [FormsModule, IconComponent, AccessibleDialogDirective],
  templateUrl: './cash-cashier-dialog.component.html',
  styleUrl: './cash-form-dialogs.scss'
})
export class CashCashierDialogComponent implements OnChanges {
  @Input({ required: true }) draft!: CashCashierAssignForm;
  /** Sucursales autorizadas para crear una asignación explícita. */
  @Input({ required: true }) branches: readonly {
    id: string; name: string; currency: string;
  }[] = [];
  @Input({ required: true }) teamMembers: readonly TeamMember[] = [];
  @Input() registers: readonly CashRegister[] = [];

  /** Cajas activas de la sucursal elegida, la predeterminada primero. */
  get registerChoices(): CashRegister[] {
    return assignableRegisters(this.registers, this.draft?.branchId ?? '');
  }

  branchChanged(): void {
    const choices = this.registerChoices;
    this.draft.cashRegisterId = choices.length === 1 ? choices[0]!.id : '';
  }

  ngOnChanges(): void {
    if (!this.draft) return;
    const choices = this.registerChoices;
    if (choices.some((register) => register.id === this.draft.cashRegisterId)) return;
    this.draft.cashRegisterId = choices.length === 1 ? choices[0]!.id : '';
  }
  @Input({ required: true }) saving = false;
  @Input({ required: true }) error = '';
  @Output() readonly closed = new EventEmitter<void>();
  @Output() readonly submitted = new EventEmitter<NgForm>();
  readonly icons = { X };
}
