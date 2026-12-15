import { TestBed } from '@angular/core/testing';
import { of } from 'rxjs';
import { CashApiService } from '../data-access/cash-api.service';
import { CashTransferDialogComponent } from './cash-transfer-dialog.component';
import { createCashTransferRequestForm } from '../domain/cash-page.logic';
import type { CashCashierAssignment, CashOfficerAssignment } from '../models/cash.models';

describe('Transferencia de caja: participantes operativos', () => {
  const date = '2026-12-13';
  const cashier = (id: string, vaultId: string, branchId = 'branch', until: string | null = null) => ({
    id, cashierUserId: id, cashierName: id, cashRegisterId: 'box-' + id, cashRegisterName: 'Caja ' + id,
    cashRegisterStatus: 'ACTIVE', branchId, vaultId, status: 'ACTIVE', latestSession: { status: 'OPEN' }, effectiveFrom: '2026-01-01', effectiveUntil: until
  }) as CashCashierAssignment;
  const officer = (id: string, vaultId: string, custodyStatus: string) => ({
    id, officerUserId: id, officerName: id, branchId: 'branch', vaultId, custodyStatus,
    status: 'ACTIVE', effectiveFrom: '2026-01-01', effectiveUntil: null
  }) as CashOfficerAssignment;

  it('ofrece los dos cajeros de la propia bóveda, no otros ni vencidos; fija caja y oficial', async () => {
    const api = {
      cashiers: jasmine.createSpy('cashiers').and.returnValue(of([
        cashier('A','vault'), cashier('B','vault'), cashier('Other','other'),
        cashier('External','vault','foreign'), cashier('Expired','vault','branch','2026-12-12')
      ])),
      officers: jasmine.createSpy('officers').and.returnValue(of([
        officer('me','vault','OPEN'), officer('other-officer','other','OPEN')
      ]))
    };
    await TestBed.configureTestingModule({ imports: [CashTransferDialogComponent], providers: [
      { provide: CashApiService, useValue: api }
    ] }).compileComponents();
    const f = TestBed.createComponent(CashTransferDialogComponent);
    const draft = createCashTransferRequestForm('branch');
    draft.transferType = 'CASHIER_TO_OFFICER';
    f.componentRef.setInput('draft', draft);
    f.componentRef.setInput('branchContext', { branches: [{ id: 'branch', name: 'Principal', currency: 'DOP' }] });
    f.componentRef.setInput('currentUserId', 'me');
    f.componentRef.setInput('operationalDate', date);
    f.detectChanges();
    const c = f.componentInstance;
    expect(api.cashiers).toHaveBeenCalledWith({ branchId: 'branch', status: 'ACTIVE' });
    expect(c.senderOptions.map(p => p.id)).toEqual(['A','B']);
    expect(c.receiverOptions.map(p => p.id)).toEqual(['me']);
    expect(draft.receiverUserId).toBe('me');
    draft.senderUserId = 'B';
    c.syncRegister();
    expect(draft.cashRegisterId).toBe('box-B');
    draft.senderUserId = 'External';
    expect(c.validationError).toContain('quién entrega');
  });

  it('advierte antes de enviar cuando el oficial no tiene custodia abierta', async () => {
    await TestBed.configureTestingModule({ imports: [CashTransferDialogComponent], providers: [
      { provide: CashApiService, useValue: { cashiers: () => of([cashier('A','vault')]), officers: () => of([officer('me','vault','SUBMITTED')]) } }
    ] }).compileComponents();
    const f = TestBed.createComponent(CashTransferDialogComponent);
    const draft = createCashTransferRequestForm('branch');
    draft.transferType = 'CASHIER_TO_OFFICER';
    f.componentRef.setInput('draft', draft);
    f.componentRef.setInput('currentUserId','me');
    f.componentRef.setInput('operationalDate',date);
    f.detectChanges();
    expect(f.componentInstance.receiverOptions).toEqual([]);
    expect(f.componentInstance.validationError).toContain('custodia abierta');
    expect(f.componentInstance.canSubmit).toBeFalse();
  });

  it('no mezcla cajeros de otras custodias ni personas sin nombramiento vigente', async () => {
    const api = {
      cashiers: () => of([
        cashier('A','vault'), cashier('B','other'),
        {...cashier('General','vault'), operationallyEligible:false},
        {...cashier('Atrasado','vault'), latestSession:{status:'CLOSED',operationalDate:'2026-12-12'}}
      ]),
      officers: () => of([officer('one','vault','OPEN'),officer('two','other','OPEN')])
    };
    await TestBed.configureTestingModule({imports:[CashTransferDialogComponent],
      providers:[{provide:CashApiService,useValue:api}]}).compileComponents();
    const f=TestBed.createComponent(CashTransferDialogComponent);
    const draft=createCashTransferRequestForm('branch');
    draft.transferType='CASHIER_TO_OFFICER';
    f.componentRef.setInput('draft',draft);
    f.componentRef.setInput('isOwner',true);
    f.componentRef.setInput('operationalDate',date);
    f.detectChanges();
    expect(f.componentInstance.senderOptions).toEqual([]);
    draft.receiverUserId='one';
    f.componentInstance.syncRegister();
    expect(f.componentInstance.senderOptions.map(p=>p.id)).toEqual(['A']);
    expect(draft.cashRegisterId).toBe('box-A');
    draft.receiverUserId='two';
    f.componentInstance.syncRegister();
    expect(f.componentInstance.senderOptions.map(p=>p.id)).toEqual(['B']);
    expect(draft.cashRegisterId).toBe('box-B');
  });

  it('no sustituye al propio oficial por otro cuando su nombramiento no es elegible', async () => {
    await TestBed.configureTestingModule({imports:[CashTransferDialogComponent], providers:[
      {provide:CashApiService,useValue:{
        cashiers:()=>of([cashier('A','other')]),
        officers:()=>of([{...officer('me','vault','OPEN'),operationallyEligible:false},officer('other','other','OPEN')])
      }}
    ]}).compileComponents();
    const f=TestBed.createComponent(CashTransferDialogComponent);
    const draft=createCashTransferRequestForm('branch');
    draft.transferType='OFFICER_TO_CASHIER';
    f.componentRef.setInput('draft',draft);
    f.componentRef.setInput('currentUserId','me');
    f.componentRef.setInput('operationalDate',date);
    f.detectChanges();
    expect(f.componentInstance.senderOptions).toEqual([]);
    expect(f.componentInstance.receiverOptions).toEqual([]);
    expect(f.componentInstance.canSubmit).toBeFalse();
  });
});
