import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { SessionService } from '../../../core/session.service';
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
      operationalExpenses:()=>of([]),payrollPayables:()=>of([]),bankReconciliations:()=>of([]),integralBankStatements:()=>of({ available: false, statements: [] }),
      createOperationalExpense:(body:Record<string,unknown>)=>{submitted.push(body);return of({});},
      createBankReconciliation:(body:Record<string,unknown>)=>{opened.push(body);return of(null);}
    };
    await TestBed.configureTestingModule({
      imports:[OperationalAccountingComponent],
      providers:[
        provideRouter([]),
        {provide:SessionService,useValue:{hasPermission:()=>false}},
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

  it('C-07: solo ofrece registrar un gasto ya pagado por banco a quien puede pagar', async () => {
    const api={
      bankAccounts:()=>of([{id:'b1',name:'Banco',branchId:'s1',currency:'DOP',glAccountId:'a1',glAccountCode:'1120',isActive:true}]),
      operationalExpenses:()=>of([{id:'e1',status:'PENDING',businessDate:'2026-09-27',description:'Luz',currency:'DOP',amountDue:'10.00',branchId:'s1'}]),
      payrollPayables:()=>of([]),bankReconciliations:()=>of([]),integralBankStatements:()=>of({ available: false, statements: [] })
    };
    const mount = async (mayPayPayables: boolean) => {
      TestBed.resetTestingModule();
      await TestBed.configureTestingModule({
        imports:[OperationalAccountingComponent],
        providers:[
        provideRouter([]),
        {provide:SessionService,useValue:{hasPermission:()=>false}},
          {provide:AccountingApiService,useValue:api},
          {provide:AccountingOverviewFacade,useValue:{branches:[{id:'s1',name:'Principal'}],accounts:[],mayPayPayables}},
          {provide:OperationalContextService,useValue:{context:()=>({branch:{id:'s1'}}),operationalDate:()=> '2026-09-27'}},
          {provide:ToastService,useValue:{success:()=>undefined}}
        ]
      }).compileComponents();
      const fixture=TestBed.createComponent(OperationalAccountingComponent);
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();
      return fixture.nativeElement as HTMLElement;
    };
    const preparer = await mount(false);
    expect([...preparer.querySelectorAll('select[name="expenseMode"] option')].map(o => (o as HTMLOptionElement).value)).toEqual(['PENDING']);
    expect(preparer.querySelector('select[aria-label="Banco para pagar el gasto"]')).toBeNull();
    expect(preparer.textContent).toContain('lo paga quien puede asentar pagos');
    const payer = await mount(true);
    expect([...payer.querySelectorAll('select[name="expenseMode"] option')].map(o => (o as HTMLOptionElement).value)).toEqual(['PENDING', 'BANK']);
    expect(payer.querySelector('select[aria-label="Banco para pagar el gasto"]')).not.toBeNull();
  });
});
