import { provideHttpClient } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';
import { of } from 'rxjs';
import { SessionService } from '../../../core/session.service';
import { CollectionsApiService } from '../../collections/data-access/collections-api.service';
import { LoansApiService } from '../data-access/loans-api.service';
import { LoanOperationsPage } from './loan-operations.page';

describe('Garantías del expediente', () => {
  it('se pueden consultar sin permiso de cobranza, reestructuraciones o contratos', async () => {
    const loanDocuments = jasmine.createSpy();
    const loanWorkouts = jasmine.createSpy();
    const loanCollectionHistory = jasmine.createSpy();
    await TestBed.configureTestingModule({
      imports: [LoanOperationsPage],
      providers: [
        provideRouter([]), provideHttpClient(),
        { provide: ActivatedRoute, useValue: { snapshot: { paramMap: convertToParamMap({ id: 'loan' }) } } },
        { provide: SessionService, useValue: {
          hasPermission: (permission: string) => ['loans.view', 'guarantees.view'].includes(permission),
          session: () => null
        } },
        { provide: LoansApiService, useValue: {
          loanDetail: () => of({ id: 'loan', clientId: 'client', loanNumber: 'PRE-SYNTH', currency: 'DOP' }),
          loanGuarantees: () => of({ loanId: 'loan', guarantors: [], collateral: [], documents: [] }),
          interestRateChanges: () => of({ items: [] }), loanDocuments, loanWorkouts
        } },
        { provide: CollectionsApiService, useValue: { loanCollectionHistory } }
      ]
    }).compileComponents();
    const fixture = TestBed.createComponent(LoanOperationsPage);
    fixture.detectChanges();
    expect((fixture.nativeElement as HTMLElement).textContent).toContain('Garantes personales');
    expect((fixture.nativeElement as HTMLElement).textContent).not.toContain('Vincular garante');
    expect(loanCollectionHistory).not.toHaveBeenCalled();
    expect(loanDocuments).not.toHaveBeenCalled();
    expect(loanWorkouts).not.toHaveBeenCalled();
  });
});
