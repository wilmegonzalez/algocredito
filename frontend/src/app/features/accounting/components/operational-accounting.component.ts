import { clientScopeIsAssigned } from '../../../shared/utils/client-access';
import {BankEvidenceComponent} from '../../documents/components/bank-evidence.component';
import { IntegralBankStatementsComponent } from './integral-bank-statements.component';
import { CommonModule } from '@angular/common';
import { Component, OnInit, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { SessionService } from '../../../core/session.service';
import { AccountingApiService } from '../data-access/accounting-api.service';
import { AccountingOverviewFacade } from '../application/accounting-overview.facade';
import { OperationalContextService } from '../../../core/operational-context.service';
import { ToastService } from '../../../core/toast.service';
import { apiErrorMessage } from '../../../shared/utils/ui-error';
import { REASON_MIN_LENGTH } from '../../../shared/utils/reason';
import type {
  AccountingBankAccount, AccountingBankReconciliation, AccountingOperationalExpense,
  AccountingPayrollPayable
} from '../models/accounting.models';

@Component({
  selector: 'app-operational-accounting',
  standalone: true,
  imports: [CommonModule,FormsModule,RouterLink,BankEvidenceComponent,IntegralBankStatementsComponent],
  templateUrl: './operational-accounting.component.html',
  styleUrls: ['../pages/accounting.page.scss','../pages/accounting-dialogs.scss']
})
export class OperationalAccountingComponent implements OnInit {
  /** El concepto del gasto sigue el mínimo de motivo del backend (`reasonText`). */
  readonly descriptionMin = REASON_MIN_LENGTH;
  private readonly api=inject(AccountingApiService);
  private readonly session=inject(SessionService);
  private readonly dates=inject(OperationalContextService);
  private readonly toast=inject(ToastService);
  readonly overview=inject(AccountingOverviewFacade);

  banks:AccountingBankAccount[]=[];
  expenses:AccountingOperationalExpense[]=[];
  payrollPayables:AccountingPayrollPayable[]=[];
  reconciliations:AccountingBankReconciliation[]=[];
  selected:AccountingBankReconciliation|null=null;
  error='';
  busy=false;
  selectedBankId='';
  paymentMode:'PENDING'|'BANK'='PENDING';
  bankForm={branchId:'',name:'',currency:'DOP',glAccountId:''};
  expenseForm={branchId:'',businessDate:'',currency:'DOP',description:'',
    expenseAccountId:'',taxAccountId:'',withholdingAccountId:'',payableAccountId:'',
    paidFromBankAccountId:'',baseAmount:'',taxAmount:'0',withholdingAmount:'0'};
  statementForm={statementDate:'',statementBalance:''};
  matchForm:Record<string,{bankDate:string;bankReference:string}>={};

  ngOnInit():void {
    const branchId=this.dates.context()?.branch?.id ?? this.overview.branches[0]?.id ?? '';
    this.bankForm.branchId=branchId;
    this.expenseForm.branchId=branchId;
    this.expenseForm.businessDate=this.dates.operationalDate();
    this.statementForm.statementDate=this.dates.operationalDate();
    this.refresh();
  }

  get assetAccounts() { return this.overview.accounts.filter(a=>a.isActive && a.allowsPosting && a.accountType==='ASSET'); }
  get expenseAccounts() { return this.overview.accounts.filter(a=>a.isActive && a.allowsPosting && ['EXPENSE','ASSET'].includes(a.accountType)); }
  get liabilityAccounts() { return this.overview.accounts.filter(a=>a.isActive && a.allowsPosting && a.accountType==='LIABILITY'); }
  get canViewBankReport() {
    return this.session.hasPermission('reports.view') && this.session.hasPermission('accounting.view') && !clientScopeIsAssigned(this.session.session()?.permissions);
  }
  get selectedBank() { return this.banks.find(b=>b.id===this.selectedBankId); }
  get pendingExpenses() { return this.expenses.filter(e=>e.status==='PENDING'); }

  refresh():void {
    this.api.bankAccounts().subscribe({next:rows=>{
      this.banks=rows;
      if (!this.selectedBankId && rows.length) this.selectedBankId=rows[0].id;
      this.loadReconciliations();
    },error:e=>this.error=apiErrorMessage(e,'No se pudieron cargar las cuentas bancarias.')});
    this.api.operationalExpenses().subscribe({next:rows=>this.expenses=rows,
      error:e=>this.error=apiErrorMessage(e,'No se pudieron cargar los gastos.')});
    this.api.payrollPayables().subscribe({next:rows=>this.payrollPayables=rows,
      error:()=>{this.payrollPayables=[];}});
  }

  saveBank():void {
    if(this.busy)return;
    this.busy=true;this.error='';
    this.api.createBankAccount(this.bankForm).subscribe({next:()=>{
      this.busy=false;this.bankForm.name='';this.bankForm.glAccountId='';
      this.toast.success('Banco ligado a una cuenta contable.');this.refresh();
    },error:e=>{this.busy=false;this.error=apiErrorMessage(e,'No se pudo mapear el banco.');}});
  }

  saveExpense():void {
    if(this.busy)return;
    this.busy=true;this.error='';
    const body:Record<string,unknown>={...this.expenseForm,idempotencyKey:crypto.randomUUID()};
    if(this.paymentMode==='PENDING')delete body['paidFromBankAccountId'];
    else delete body['payableAccountId'];
    for(const field of ['taxAccountId','withholdingAccountId','payableAccountId','paidFromBankAccountId']) {
      if(!body[field])delete body[field];
    }
    this.api.createOperationalExpense(body).subscribe({next:()=>{
      this.busy=false;this.toast.success('Gasto registrado en el mayor.');
      this.expenseForm.description='';this.expenseForm.baseAmount='';
      this.expenseForm.taxAmount='0';this.expenseForm.withholdingAmount='0';this.refresh();
    },error:e=>{this.busy=false;this.error=apiErrorMessage(e,'No se pudo registrar el gasto.');}});
  }

  payFromBank(expense:AccountingOperationalExpense,bankAccountId:string):void {
    if(this.busy || !bankAccountId)return;
    this.busy=true;this.error='';
    this.api.payOperationalExpenseFromBank(expense.id,{bankAccountId,
      businessDate:this.dates.operationalDate(),idempotencyKey:crypto.randomUUID()}).subscribe({
        next:()=>{this.busy=false;this.toast.success('Cuenta por pagar liquidada.');this.refresh();},
        error:e=>{this.busy=false;this.error=apiErrorMessage(e,'No se pudo pagar el gasto.');}
      });
  }

  payPayroll(period:AccountingPayrollPayable,bankAccountId:string):void {
    if(this.busy || !bankAccountId)return;
    this.busy=true;this.error='';
    this.api.payPayrollFromBank(period.id,{bankAccountId,
      businessDate:this.dates.operationalDate(),idempotencyKey:crypto.randomUUID()}).subscribe({
        next:()=>{this.busy=false;this.toast.success('Nómina pagada y contabilizada.');this.refresh();},
        error:e=>{this.busy=false;this.error=apiErrorMessage(e,'No se pudo pagar la nómina.');}
      });
  }

  loadReconciliations():void {
    if(!this.selectedBankId){this.reconciliations=[];this.selected=null;return;}
    this.api.bankReconciliations(this.selectedBankId).subscribe({next:rows=>{
      this.reconciliations=rows;
      this.showReport(rows.find(r=>r.id===this.selected?.id)??rows[0]??null);
    },error:e=>this.error=apiErrorMessage(e,'No se pudieron cargar las conciliaciones.')});
  }

  selectReconciliation(id:string):void {
    this.showReport(this.reconciliations.find(r=>r.id===id)??null);
  }

  private showReport(report:AccountingBankReconciliation|null):void {
    this.selected=report;
    if(!report)return;
    for(const movement of report.movements) {
      this.matchForm[movement.journalLineId]??={bankDate:report.statementDate,bankReference:''};
    }
  }

  startReconciliation():void {
    if(this.busy || !this.selectedBankId)return;
    this.busy=true;this.error='';
    this.api.createBankReconciliation({bankAccountId:this.selectedBankId,...this.statementForm}).subscribe({
      next:report=>{this.busy=false;this.showReport(report);this.loadReconciliations();},
      error:e=>{this.busy=false;this.error=apiErrorMessage(e,'No se pudo abrir la conciliación.');}
    });
  }

  match(journalLineId:string):void {
    if(!this.selected || this.busy)return;
    const draft=this.matchForm[journalLineId];
    if(!draft?.bankReference || !draft.bankDate)return;
    this.busy=true;this.error='';
    this.api.matchBankMovement(this.selected.id,{journalLineId,...draft}).subscribe({
      next:report=>{this.busy=false;this.showReport(report);this.loadReconciliations();},
      error:e=>{this.busy=false;this.error=apiErrorMessage(e,'No se pudo conciliar el movimiento.');}
    });
  }

  unmatch(journalLineId:string):void {
    if(!this.selected || this.selected.status!=='OPEN' || this.busy)return;
    this.busy=true;this.error='';
    this.api.unmatchBankMovement(this.selected.id,journalLineId).subscribe({
      next:report=>{this.busy=false;this.showReport(report);this.loadReconciliations();},
      error:e=>{this.busy=false;this.error=apiErrorMessage(e,'No se pudo retirar la conciliación del movimiento.');}
    });
  }

  closeReconciliation():void {
    if(!this.selected || this.busy)return;
    this.busy=true;this.error='';
    this.api.closeBankReconciliation(this.selected.id).subscribe({
      next:report=>{this.busy=false;this.showReport(report);this.toast.success('Conciliación cerrada.');this.loadReconciliations();},
      error:e=>{this.busy=false;this.error=apiErrorMessage(e,'La conciliación tiene diferencias o movimientos pendientes.');}
    });
  }
}
