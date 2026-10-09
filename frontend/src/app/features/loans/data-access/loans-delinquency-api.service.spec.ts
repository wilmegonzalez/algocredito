import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { LoansApiService } from './loans-api.service';
import { LOAN_STATUS_FILTERS, loanStatusLabel } from '../domain/loans-page.logic';

describe('filtro operativo de mora',()=>{
  let api:LoansApiService;let http:HttpTestingController;
  beforeEach(()=>{
    TestBed.configureTestingModule({providers:[provideHttpClient(),provideHttpClientTesting()]});
    api=TestBed.inject(LoansApiService);http=TestBed.inject(HttpTestingController);
  });
  afterEach(()=>http.verify());
  it('En mora pide la autoridad backend y conserva búsqueda y paginación',()=>{
    const value=LOAN_STATUS_FILTERS.find(f=>f.label==='En mora')!.value;
    api.loans(value,'cliente',2,50).subscribe();
    const req=http.expectOne(r=>r.url.endsWith('/loans'));
    expect(req.request.params.get('status')).toBe('');
    expect(req.request.params.get('delinquency')).toBe('OVERDUE');
    expect(req.request.params.get('q')).toBe('cliente');
    expect(req.request.params.get('page')).toBe('2');expect(req.request.params.get('limit')).toBe('50');
    req.flush({items:[],pagination:{total:0}});
  });
  it('DEFAULTED conserva el filtro formal y no solicita mora',()=>{
    api.loans('DEFAULTED').subscribe();const req=http.expectOne(r=>r.url.endsWith('/loans'));
    expect(req.request.params.get('status')).toBe('DEFAULTED');
    expect(req.request.params.get('delinquency')).toBe('');
    expect(loanStatusLabel('DEFAULTED')).toBe('Incumplimiento formal');
    req.flush({items:[],pagination:{total:0}});
  });
});
