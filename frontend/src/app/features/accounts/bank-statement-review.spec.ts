import { TestBed } from '@angular/core/testing';
import { of, Subject, throwError } from 'rxjs';
import { BankStatementReviewComponent } from './components/bank-statement-review.component';
import { AccountsApi } from './accounts-api.service';
import { ConfirmationService } from '../../core/confirmation.service';
describe('Revisión de extractos', () => {
    const review = { id: 'import-1', credits: [] };
    function setup() {
        const api = { statementBanks: jasmine.createSpy().and.returnValue(of([{ id: 'bank', name: 'Banco de prueba', currency: 'DOP' }])), importBankStatement: jasmine.createSpy().and.returnValue(of({ id: 'import-1', replayed: false })), reviewBankStatement: jasmine.createSpy().and.returnValue(of(review)), confirmBankDepositFromStatement: jasmine.createSpy().and.returnValue(of({})) };
        TestBed.configureTestingModule({ imports: [BankStatementReviewComponent], providers: [{ provide: AccountsApi, useValue: api }, { provide: ConfirmationService, useValue: { ask: () => Promise.resolve(true) } }] });
        const fixture = TestBed.createComponent(BankStatementReviewComponent);
        fixture.detectChanges();
        return { fixture, component: fixture.componentInstance, api };
    }
    it('carga bancos y revisa sin llamar al contrato monetario', async () => {
        const { fixture, component, api } = setup();
        await fixture.whenStable();
        fixture.detectChanges();
        expect(fixture.nativeElement.textContent).toContain('Banco de prueba');
        component.bankId = 'bank';
        component.csv = 'synthetic';
        await component.importFile();
        expect(component.review).toEqual(review);
        expect(api.confirmBankDepositFromStatement).not.toHaveBeenCalled();
    });
    it('bloquea el doble envío y conserva archivo y error al rechazar el servidor', async () => {
        const { component, api } = setup();
        component.bankId = 'bank';
        component.csv = 'synthetic';
        const pending = new Subject<{
            id: string;
            replayed: boolean;
        }>();
        api.importBankStatement.and.returnValue(pending);
        const first = component.importFile();
        await component.importFile();
        expect(api.importBankStatement).toHaveBeenCalledTimes(1);
        pending.error({ status: 409, error: { message: 'La transacción cambió' } });
        await first;
        expect(component.csv).toBe('synthetic');
        expect(component.error).toBeTruthy();
        expect(component.busy).toBeFalse();
    });
    it('un fallo de confirmación conserva la revisión y permite reintentar', async () => {
        const { component, api } = setup();
        component.review = review;
        component.evidence = 'Verificado en el banco';
        api.confirmBankDepositFromStatement.and.returnValue(throwError(() => ({ status: 409, error: { message: 'Ya utilizado' } })));
        await component.confirm('credit', { id: 'deposit', version: 1, amount: '100.00', currency: 'DOP', date: '2026-11-11', canConfirm: true });
        expect(component.review).toEqual(review);
        expect(component.evidence).toBe('Verificado en el banco');
        expect(component.error).toBeTruthy();
        expect(component.busy).toBeFalse();
    });
});

describe('Confirmación persistida y refresco fallido',()=>{
 it('no presenta como fallida una acreditación ya confirmada',async()=>{
  const row={id:'credit',transactionId:'TX',date:'2026-11-11',amount:'100.00',currency:'DOP',reference:'REF',usedBy:null,classification:'EXACT',candidates:[]};
  const api={statementBanks:()=>of([]),confirmBankDepositFromStatement:()=>of({}),reviewBankStatement:()=>throwError(()=>({status:503}))};
  TestBed.configureTestingModule({imports:[BankStatementReviewComponent],providers:[{provide:AccountsApi,useValue:api},{provide:ConfirmationService,useValue:{ask:()=>Promise.resolve(true)}}]});
  const f=TestBed.createComponent(BankStatementReviewComponent);f.componentInstance.review={id:'import',credits:[row]};f.componentInstance.evidence='Comprobado en el banco';
  await f.componentInstance.confirm('credit',{id:'deposit',version:1,amount:'100.00',currency:'DOP',date:'2026-11-11',canConfirm:true});
  expect(f.componentInstance.message).toContain('Depósito confirmado');expect(f.componentInstance.review?.credits[0].classification).toBe('DUPLICATE');expect(f.componentInstance.error).toContain('quedó confirmado');
 });
});
