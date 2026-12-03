import { Component, DestroyRef, effect, inject, input, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ApiClient } from '../../../core/http/api-client';
import { SessionService } from '../../../core/session.service';
import { BrowserFileService } from '../../../shared/services/browser-file.service';
import { apiErrorMessage } from '../../../shared/utils/ui-error';

interface BankOrder {
  id:string; state:string; currency:string; gross:string; withheld:string; net:string;
  prepared_by:string; dispatch_by:string|null; approved_by:string|null;
  return_requested_by:string|null;return_approved_by:string|null;
  pending_observation:string|null;pending_result:string|null; matched:boolean;
}
interface BankState {
  ready:boolean; actorId:string; rows:BankOrder[];
  beneficiaries:Array<{id:string;prepared_by:string;approved_by:string|null}>;
  requests:Array<{id:string;amount:string;currency:string;rule_id:string}>;
}

@Component({
  standalone:true,selector:'app-interest-bank',imports:[FormsModule],
  template:`
    @if (model(); as data) {
      @if (data.ready) {
        <section class="surface" aria-label="Liquidación de intereses bancaria simulada">
          <div class="surface-header"><h3>Transferencias bancarias simuladas</h3></div>
          <p>Usa destinos generados para pruebas. Las operaciones no mueven fondos reales.</p>
          @if (allowed('accounts.interest.manage')) {
            <button class="button secondary small" type="button" [disabled]="busy()" (click)="addBeneficiary()">Crear beneficiario de prueba</button>
          }
          @for (b of data.beneficiaries; track b.id) {
            @if (!b.approved_by && b.prepared_by !== data.actorId && allowed('accounts.interest.approve')) {
              <p>Beneficiario {{ b.id.slice(0,8) }}
                <button class="button secondary small" type="button" [disabled]="busy()" (click)="send('/beneficiaries/'+b.id+'/approve',{})">Aprobar</button>
              </p>
            }
          }
          @if (data.requests.length && allowed('accounts.interest.approve')) {
            <label>Beneficiario aprobado
              <select [(ngModel)]="destination">
                <option value="">Selecciona un beneficiario</option>
                @for (b of data.beneficiaries; track b.id) {
                  @if (b.approved_by) { <option [value]="b.id">Simulado · {{ b.id.slice(0,8) }}</option> }
                }
              </select>
            </label>
            @for (r of data.requests; track r.id) {
              <p>{{ r.currency }} {{ r.amount }} · {{ r.id.slice(0,8) }}
                <button class="button secondary small" type="button" [disabled]="busy() || !destination" (click)="prepare(r.id,r.rule_id)">Preparar y reservar</button>
              </p>
            }
          }
          @for (row of data.rows; track row.id) {
            <article>
              <h4>{{ row.id.slice(0,8) }} · {{ labels[row.state] }}</h4>
              <p>Bruto {{ row.currency }} {{ row.gross }} · Retención {{ row.withheld }} · Neto {{ row.net }}</p>
              @if (row.state==='PREPARED' && row.prepared_by!==data.actorId && allowed('accounts.interest.approve')) {
                <button class="button secondary small" [disabled]="busy()" (click)="command(row,'approve')">Aprobar orden</button>
              }
              @if (row.state==='APPROVED' && row.approved_by!==data.actorId && row.prepared_by!==data.actorId && allowed('accounting.journal.post')) {
                <button class="button secondary small" [disabled]="busy()" (click)="command(row,'send')">Emitir orden simulada</button>
              }
              @if ((row.state==='PREPARED' || row.state==='APPROVED') && allowed('accounts.interest.approve')) {
                <button class="button secondary small" [disabled]="busy()" (click)="command(row,'cancel')">Cancelar antes del envío</button>
              }
              @if (row.dispatch_by===data.actorId && allowed('accounting.journal.post')) {
                @if (row.pending_observation) {
                  <p>Respuesta persistida · {{ labels[row.pending_result ?? ''] }}
                    <button class="button secondary small" [disabled]="busy()" (click)="send('/'+row.id+'/apply',{eventId:row.pending_observation})">Aplicar respuesta</button>
                  </p>
                } @else if (row.state==='SENT' || row.state==='PROCESSING' || row.state==='UNCERTAIN') {
                  <label>Respuesta de prueba
                    <select [(ngModel)]="scenario">
                      <option value="PROCESSING">En procesamiento</option><option value="UNCERTAIN">Resultado incierto</option>
                      <option value="CONFIRMED">Confirmación</option><option value="REJECTED">Rechazo definitivo</option>
                    </select>
                  </label>
                  <button class="button secondary small" [disabled]="busy()" (click)="observe(row,scenario)">Registrar respuesta simulada</button>
                } @else if (row.state==='CONFIRMED' && row.return_approved_by) {
                  <button class="button secondary small" [disabled]="busy()" (click)="observe(row,'REVERSED')">Simular abono de devolución</button>
                }
              }
              @if (row.state==='CONFIRMED' || row.state==='REVERSED') {
                <button class="button secondary small" [disabled]="busy()" (click)="receipt(row)">Comprobante</button>
                <p>{{ row.matched ? 'Extracto simulado conciliado' : 'Pendiente de conciliación' }} · Contabilidad → Conciliación bancaria</p>
              }
              @if (row.state==='CONFIRMED' && !row.return_requested_by && allowed('accounts.interest.reverse')) {
                <button class="button secondary small" [disabled]="busy()" (click)="command(row,'request-return')">Solicitar devolución</button>
              }
              @if (row.state==='CONFIRMED' && row.return_requested_by && !row.return_approved_by &&
                row.return_requested_by!==data.actorId && row.dispatch_by!==data.actorId &&
                allowed('accounts.interest.approve') && allowed('fiscal.manage')) {
                <label><input type="checkbox" [(ngModel)]="unremitted"> Verifiqué que la retención no fue remitida o no aplica</label>
                <button class="button secondary small" [disabled]="busy() || !unremitted" (click)="command(row,'approve-return')">Aprobar devolución</button>
              }
            </article>
          } @empty { <p>Sin órdenes bancarias registradas.</p> }
        </section>
      }
    }
    @if (error()) { <p role="alert">{{ error() }}</p> }
  `
})
export class InterestBankComponent extends ApiClient {
  readonly subject=input.required<string>();
  readonly model=signal<BankState|null>(null);
  readonly busy=signal(false);
  readonly error=signal('');
  readonly labels:Record<string,string>={ PREPARED:'Preparada',APPROVED:'Aprobada',SENT:'Enviada',
    PROCESSING:'En procesamiento',UNCERTAIN:'Resultado incierto',CONFIRMED:'Confirmada',REJECTED:'Rechazada',
    CANCELLED:'Cancelada',REVERSED:'Restituida' };
  destination=''; scenario='PROCESSING'; unremitted=false;
  private readonly session=inject(SessionService);
  private readonly files=inject(BrowserFileService);
  private readonly destroy=inject(DestroyRef);
  private pendingKeys=new Map<string,string>();
  constructor() {
    super();
    effect(cleanup=>{
      const active=this.session.session();
      const path=this.path;
      this.model.set(null);
      this.error.set('');
      this.busy.set(false);
      this.destination='';
      this.unremitted=false;
      this.pendingKeys.clear();
      if (!active || !['accounts.interest.manage','accounts.interest.approve','accounts.interest.reverse','accounting.journal.post'].some(p=>this.allowed(p))) return;
      const loading=this.load(path);
      cleanup(()=>loading.unsubscribe());
    });
  }
  private get path() { return `${this.base}/accounts/${encodeURIComponent(this.subject())}/interest/external-bank`; }
  allowed(permission:string) {return this.session.hasPermission(permission);}
  private load(path=this.path) {
    return this.http.get<BankState>(path).pipe(takeUntilDestroyed(this.destroy)).subscribe({
      next:data=>{if(path===this.path) this.model.set(data);},
      error:error=>{if(path===this.path) this.error.set(apiErrorMessage(error,'No fue posible obtener las órdenes.'));}
    });
  }
  private key(scope:string) {
    const existing=this.pendingKeys.get(scope);
    if(existing) return existing;
    const id=crypto.randomUUID();
    this.pendingKeys.set(scope,id);
    return id;
  }
  send(suffix:string,body:object,key?:string) {
    if(this.busy()) return;
    this.busy.set(true);
    this.error.set('');
    const path=this.path;
    this.http.post(path+suffix,body).pipe(takeUntilDestroyed(this.destroy)).subscribe({
      next:()=>{if(path!==this.path) return; if(key) this.pendingKeys.delete(key); this.busy.set(false); this.unremitted=false; this.load();},
      error:error=>{if(path!==this.path) return; this.busy.set(false); this.error.set(apiErrorMessage(error,'No se pudo confirmar el cambio.'));}
    });
  }
  addBeneficiary() {
    this.send('/beneficiaries',{id:this.key('beneficiary'),destination:this.key('destination')},'beneficiary');
  }
  prepare(requestId:string,ruleId:string) {
    this.send('',{id:this.key(requestId),requestId,ruleId,beneficiaryId:this.destination},requestId);
  }
  command(row:BankOrder,action:string) {
    this.send('/'+row.id+'/command',{action,...(action==='approve-return'?{withholdingUnremitted:this.unremitted}:{})});
  }
  observe(row:BankOrder,result:string) {
    const key=row.id+result;
    this.send('/'+row.id+'/observe',{eventId:this.key(key),result},key);
  }
  receipt(row:BankOrder) {
    this.http.get(this.path+'/'+row.id+'/receipt',{responseType:'blob'}).pipe(takeUntilDestroyed(this.destroy))
      .subscribe({next:file=>this.files.download(file,'intereses-banco-simulado.pdf'),
        error:error=>this.error.set(apiErrorMessage(error,'No se pudo descargar el comprobante.'))});
  }
}
