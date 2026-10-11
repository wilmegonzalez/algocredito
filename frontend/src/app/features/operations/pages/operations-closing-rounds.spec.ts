import { of, Subject, throwError } from 'rxjs';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';
import { provideHttpClient } from '@angular/common/http';
import { OperationsPage } from './operations.page';
import { OperationsApiService } from '../data-access/operations-api.service';
import { SessionService } from '../../../core/session.service';
import type { OperationalDay, OperationalClosingRound } from '../models/operations.models';

const day: OperationalDay = {
  operationalDate:'2001-01-15',closure:null,blockers:[],capabilities:{canClose:false,canReopen:false},
  activity:{confirmedPayments:0,collectedAmount:'0',collectedCurrency:null,collectedAmounts:[],voidedPayments:0,
    confirmedDisbursements:0,cashSessions:0,openCashSessions:0,pendingReviewSessions:0,unresolvedDifferences:0,criticalFindings:0}
};
function round(n: number): OperationalClosingRound {
  return {roundId:`round-${n}`,closureId:'closure',roundNumber:n,provenance:n===0?'LEGACY':'CONFIRMED',
    operationalDate:day.operationalDate,closedAt:'2001-01-15T20:00:00Z',closedByName:'Gestora',closingNotes:'Original',
    summary:{...day.activity,blockers:[],collectedAmounts:[{currency:'DOP',amount:'100.25',payments:1},{currency:'USD',amount:'5.50',payments:1}]},
    status:'REOPENED',operationalStatus:'REOPENED',isCurrent:false,reopenedAt:'2001-01-15T21:00:00Z',
    reopenedByName:'Supervisora',reopenReason:'Corrección autorizada'};
}
describe('Rondas de cierre: snapshots autorizados',()=>{
  async function mount(history = of([round(2),round(1)])) {
    const api={operationalDay:jasmine.createSpy().and.returnValue(of(day)),closingRounds:jasmine.createSpy().and.returnValue(history)};
    await TestBed.configureTestingModule({imports:[OperationsPage],providers:[provideRouter([]),provideHttpClient(),
      {provide:OperationsApiService,useValue:api},
      {provide:ActivatedRoute,useValue:{queryParamMap:of(convertToParamMap({vista:'operational-day'}))}},
      {provide:SessionService,useValue:{hasPermission:()=>true,current:()=>null}}]}).compileComponents();
    const fixture=TestBed.createComponent(OperationsPage);fixture.detectChanges();await fixture.whenStable();
    return {fixture,api};
  }
  it('carga bajo demanda y separa historia, estado operacional y monedas',async()=>{
    const {fixture,api}=await mount();expect(api.closingRounds).not.toHaveBeenCalled();
    fixture.componentInstance.loadClosingRounds();fixture.detectChanges();
    expect(api.closingRounds).toHaveBeenCalledWith(day.operationalDate,undefined);
    const text=fixture.nativeElement.textContent as string;
    expect(text).toContain('Abierta');expect(text).toContain('Ronda 2');expect(text).toContain('Ronda 1');
    expect(text).toContain('Histórica');expect(text).not.toContain('Vigente');
    expect(text).toContain('DOP 100.25');expect(text).toContain('USD 5.50');expect(text).not.toContain('105.75');
    expect(text).toContain('Corrección autorizada');expect(fixture.componentInstance.canCloseDay).toBeFalse();
  });
  it('identifica el legado sin inventar su ordinal ni importes',async()=>{
    const legacy=round(0);legacy.summary={collectedAmount:"100.25"};
    const {fixture}=await mount(of([legacy]));fixture.componentInstance.loadClosingRounds();fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('ronda original desconocida');
    expect(fixture.nativeElement.textContent).not.toContain('Ronda 0');
    expect(fixture.nativeElement.textContent).toContain('Sin totales por moneda conservados');
    expect(fixture.nativeElement.textContent).toContain('No conservado');
  });
  it('una consulta vacía no presenta un cierre vigente',async()=>{
    const {fixture}=await mount(of([]));fixture.componentInstance.loadClosingRounds();fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('No hay cierres confirmados');
  });
  it('muestra error seguro y permite reintentar',async()=>{
    const {fixture}=await mount(throwError(()=>new Error('Failed')));fixture.componentInstance.loadClosingRounds();fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[role="alert"]').textContent).toContain('No pudimos consultar');
    expect(fixture.componentInstance.closingRounds).toBeNull();expect(fixture.componentInstance.loadingRounds).toBeFalse();
  });
  it('descarta respuesta anterior al refrescar el estado',async()=>{
    const pending=new Subject<OperationalClosingRound[]>();const {fixture}=await mount(pending.asObservable());
    fixture.componentInstance.loadClosingRounds();fixture.componentInstance.loadDay();
    pending.next([round(1)]);pending.complete();fixture.detectChanges();
    expect(fixture.componentInstance.closingRounds).toBeNull();expect(fixture.componentInstance.loadingRounds).toBeFalse();
  });
  it('pagina usando el ordinal estable recibido del backend',async()=>{
    const {fixture,api}=await mount(of(Array.from({length:30},(_,i)=>round(31-i))));
    fixture.componentInstance.loadClosingRounds();expect(fixture.componentInstance.hasOlderRounds).toBeTrue();
    api.closingRounds.and.returnValue(of([round(1)]));fixture.componentInstance.loadClosingRounds(true);
    expect(api.closingRounds).toHaveBeenCalledWith(day.operationalDate,2);
    expect(fixture.componentInstance.closingRounds?.length).toBe(31);expect(fixture.componentInstance.hasOlderRounds).toBeFalse();
  });
});
