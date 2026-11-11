import { CommonModule } from '@angular/common';
import { Component, EventEmitter, Input, OnInit, Output, inject } from '@angular/core';
import { FormsModule, NgForm } from '@angular/forms';
import { LucideX as X } from '@lucide/angular';
import { AccessibleDialogDirective } from '../../../shared/ui/accessible-dialog.directive';
import { IconComponent } from '../../../shared/ui/icon.component';
import type { CashMovementForm } from '../domain/cash-page.types';
import { denominationLinesTotal } from '../domain/cash-page.types';
import { CashDenominationGridComponent } from './cash-denomination-grid.component';
import { AccountingApiService } from '../../accounting/data-access/accounting-api.service';
import type { AccountingBankAccount, AccountingOperationalExpense } from '../../accounting/models/accounting.models';

@Component({
  selector: 'app-cash-movement-dialog',
  standalone: true,
  imports: [
    CommonModule,
    FormsModule,
    IconComponent,
    AccessibleDialogDirective,
    CashDenominationGridComponent
  ],
  templateUrl: './cash-movement-dialog.component.html',
  styleUrl: './cash-form-dialogs.scss'
})
export class CashMovementDialogComponent implements OnInit {
  private readonly accountingApi=inject(AccountingApiService);
  @Input({ required: true }) draft!: CashMovementForm;
  @Input({ required: true }) saving = false;
  @Input({ required: true }) uploading = false;
  @Input({ required: true }) error = '';
  @Input({ required: true }) cashRegisterName = '';
  @Input({ required: true }) currency = '';
  @Input({ required: true }) branchId = '';
  /** En la caja de otra persona solo se ofrece el ajuste formal. */
  @Input() correctionOnly = false;
  /** Si se ofrece el ajuste formal: sin el permiso, o en la propia caja salvo el propietario, no (C-07 / F2). */
  @Input() canAdjust = true;
  pendingExpenses:AccountingOperationalExpense[]=[];
  banks:AccountingBankAccount[]=[];
  @Output() readonly closed = new EventEmitter<void>();
  @Output() readonly submitted = new EventEmitter<NgForm>();
  @Output() readonly evidenceSelected = new EventEmitter<Event>();
  readonly icons = { X };

  ngOnInit():void {
    this.accountingApi.bankAccounts().subscribe({next:rows=>{
      this.banks=rows.filter(row=>row.isActive && row.branchId===this.branchId
        && row.currency===this.currency);
    }});
    this.accountingApi.operationalExpenses().subscribe({next:rows=>{
      this.pendingExpenses=rows.filter(row=>row.status==='PENDING'
        && row.branchId===this.branchId && row.currency===this.currency);
    }});
  }

  selectExpense():void {
    const selected=this.pendingExpenses.find(row=>row.id===this.draft.expenseId);
    if(!selected)return;
    this.draft.amount=Number(selected.amountDue);
    this.draft.direction='OUTFLOW';
    this.draft.category='Gasto autorizado';
  }

  syncAmountFromDenominations(): void {
    this.draft.amount = denominationLinesTotal(this.draft.denominationLines);
  }
}
