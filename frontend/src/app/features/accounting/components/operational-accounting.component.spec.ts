import { TestBed } from '@angular/core/testing';
import { of } from 'rxjs';
import { OperationalAccountingComponent } from './operational-accounting.component';
import { AccountingApiService } from '../data-access/accounting-api.service';
import { AccountingOverviewFacade } from '../application/accounting-overview.facade';
import { OperationalContextService } from '../../../core/operational-context.service';
import { ToastService } from '../../../core/toast.service';

describe('Contabilidad operativa (141)', () => {
  it('envía gasto pendiente y conciliación con cuenta bancaria real', async () => {
    const submitted: Record<string,unknown>[]=[];
    const opened: Record<string,unknown>[]=[];
    const api={
      bankAccounts:()=>of([{id:'b1',name:'Banco',branchId:'s1',currency:'DOP',glAccountId:'a1',glAccountCode:'1120',isActive:true}]),
      operationalExpenses:()=>of([]),payrollPayables:()=>of([]),bankReconciliations:()=>of([]),
      createOperationalExpense:(body:Record<string,unknown>)=>{submitted.push(body);return of({});},
      createBankReconciliation:(body:Record<string,unknown>)=>{opened.push(body);return of(null);}
    };
    await TestBed.configureTestingModule({
      imports:[OperationalAccountingComponent],
      providers:[
        {provide:AccountingApiService,useValue:api},
        {provide:AccountingOverviewFacade,useValue:{branches:[{id:'s1',name:'Principal'}],accounts:[]}},
        {provide:OperationalContextService,useValue:{context:()=>({branch:{id:'s1'}}),operationalDate:()=> '2026-09-27'}},
        {provide:ToastService,useValue:{success:()=>undefined}}
      ]
    }).compileComponents();
    const fixture=TestBed.createComponent(OperationalAccountingComponent);
    fixture.detectChanges();
    const component=fixture.componentInstance;
    component.expenseForm.description='Servicio';
    component.expenseForm.expenseAccountId='g1';
    component.expenseForm.payableAccountId='p1';
    component.expenseForm.baseAmount='100.00';
    component.saveExpense();
    expect(submitted.length).toBe(1);
    expect(submitted[0]['payableAccountId']).toBe('p1');
    expect(submitted[0]['paidFromBankAccountId']).toBeUndefined();
    component.statementForm.statementBalance='-100.00';
    component.startReconciliation();
    expect(opened).toEqual([{bankAccountId:'b1',statementDate:'2026-09-27',statementBalance:'-100.00'}]);
  });
});
