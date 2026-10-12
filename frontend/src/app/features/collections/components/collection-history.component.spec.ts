import { TestBed } from '@angular/core/testing';
import { CollectionHistoryComponent } from './collection-history.component';
import type { CollectionHistory } from '../models/collections.models';
import { formatMoney } from '../../../shared/utils/currency';

describe('historial compartido de gestiones y compromisos', () => {
  it('muestra actor, observaciones y próxima fecha sin convertir promesas en pagos', () => {
    TestBed.configureTestingModule({imports:[CollectionHistoryComponent]});
    const fixture = TestBed.createComponent(CollectionHistoryComponent);
    const history: CollectionHistory = {actions:[{id:'action',actionType:'CALL',outcome:'Sin respuesta',notes:'Nueva llamada requerida',
      operationalDate:'2026-10-12',occurredAt:'2026-10-12T15:00:00Z',recordedBy:'Gestor autorizado',nextFollowUpDate:'2026-10-13'}],
      promises:[{id:'promise',promisedAmount:25,promisedDate:'2026-10-13',status:'OPEN',notes:'Compromiso pendiente',recordedBy:'Gestor autorizado',createdAt:'2026-10-12T15:00:00Z'}],agreements:[]};
    const before = JSON.stringify(history);
    fixture.componentRef.setInput('history',history); fixture.componentRef.setInput('currency','USD'); fixture.detectChanges();
    const text = fixture.nativeElement.textContent;
    for (const value of ['Gestor autorizado','Nueva llamada requerida','2026-10-13','Compromiso pendiente',formatMoney(25,'USD')]) expect(text).toContain(value);
    expect(JSON.stringify(history)).toBe(before);
    expect(fixture.nativeElement.querySelector('button')).toBeNull();
  });
  it('un historial vacío comunica ausencia de datos', () => {
    TestBed.configureTestingModule({imports:[CollectionHistoryComponent]});
    const fixture=TestBed.createComponent(CollectionHistoryComponent); fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Sin gestiones, promesas ni acuerdos registrados');
  });
});
