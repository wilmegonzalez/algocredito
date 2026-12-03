import { ComplianceReportDownloadComponent } from '../components/compliance-report-download.component';
import { StatusBadgeComponent } from '../../../shared/ui/status-badge.component';
import { EmptyStateComponent } from '../../../shared/ui/empty-state.component';
import { ComplianceTabsComponent } from '../components/compliance-tabs.component';
import {DatePipe} from '@angular/common';
import {Component,DestroyRef,inject,signal} from '@angular/core';
import {FormsModule} from '@angular/forms';
import {takeUntilDestroyed} from '@angular/core/rxjs-interop';
import {EMPTY,Subject,catchError,finalize,switchMap} from 'rxjs';
import {ApiClient} from '../../../core/http/api-client';
import {SessionService} from '../../../core/session.service';
import {PageHeaderComponent} from '../../../shared/ui/page-header.component';
import {apiErrorMessage} from '../../../shared/utils/ui-error';

interface Rule {approvedAt:string|null;approvalReason:string|null;disabledAt:string|null;id:string;code:string;title:string;version:number;basis:string;status:string;effectiveFrom:string;preparedBy:string;configuration:Record<string,unknown>}
interface Run {id:string;code:string;version:number;mode:string;state:string;fromDay:string;toDay:string;workDay:string;processed:number;failures:number;nextAttemptAt:string}
interface Finding {id:string;title:string;version:number;day:string;currency:string;subjectKind:string;subjectId:string;operationCount:number;simulation:boolean;canReview:boolean;decision:string|null;reviewReason:string|null;measurements:{total:string;strategy:string}}
interface Detail {basis:string;cutoffAt:string;measurements:Record<string,unknown>;total:number;operations:{key:string;kind:string;id:string;branchId:string;amount:string;day:string;channel:string;window:string}[]}
interface Dashboard {rules:Rule[];runs:Run[];items:Finding[];hasNext:boolean;next:string|null;actorId:string}

const itemLabels={
  PAYMENT:'Pago de préstamo',DISBURSEMENT:'Desembolso',DEPOSIT:'Depósito en efectivo',BANK_DEPOSIT:'Depósito bancario',
  WITHDRAWAL:'Retiro',TRANSFER_OUT:'Transferencia enviada',TRANSFER_IN:'Transferencia recibida',
  CASH_IN:'Entrada de caja',CASH_OUT:'Salida de caja',REVERSAL:'Reverso'
};
type Kind=keyof typeof itemLabels;
const inputDecimal=(value:string)=>value.trim().replace(',','.');
const blankRule=()=>({
  code:'',title:'',basis:'',effectiveFrom:'',currency:'',strategy:'ACCUMULATION',regulatoryAggregation:'',kinds:[] as Kind[],channel:'',
  windowDays:1,minTotal:'',maxIndividual:'',minCount:null as number|null,multiplier:'',periodic:false,intervalDays:null as number|null,
  scanDays:null as number|null,bands:{UP_TO_25K:'',UP_TO_100K:'',UP_TO_500K:'',OVER_500K:''}
});
@Component({
  standalone:true,imports:[ComplianceReportDownloadComponent, StatusBadgeComponent, EmptyStateComponent, DatePipe,FormsModule,PageHeaderComponent, ComplianceTabsComponent],
  templateUrl:'./monitoring.page.html',styleUrls: ['./compliance-workspace.scss', './monitoring.page.scss']
})
export class MonitoringPage extends ApiClient {
  private readonly destroy=inject(DestroyRef);
  private readonly session=inject(SessionService);
  private readonly endpoint=`${this.base}/compliance/monitoring`;
  private readonly requests=new Subject<void>();
  private readonly findings=new Subject<{id:string;page:number}>();
  private readonly operationKeys=new Map<string,string>();
  readonly data=signal<Dashboard|null>(null);
  readonly detail=signal<Detail|null>(null);
  readonly detailBusy=signal(false);
  readonly working=signal(false);
  readonly loading=signal(true);
  readonly error=signal('');
  readonly success=signal('');
  readonly itemLabels:Record<string,string>=itemLabels;
  readonly kinds=Object.keys(itemLabels) as Kind[];
  readonly strategies={
    STRUCTURING:'Posible fraccionamiento',ACCUMULATION:'Importe acumulado',PREPAYMENT:'Pago anticipado',
    THIRD_PARTY:'Posible ordenante tercero',PROFILE_DEVIATION:'Desviación del perfil',
    ACTIVITY_SPIKE:'Aumento de actividad',REGULATORY_THRESHOLD:'Umbral por operación'
  } as const;
  readonly strategyKeys=Object.keys(this.strategies) as (keyof typeof this.strategies)[];
  readonly bands=['UP_TO_25K','UP_TO_100K','UP_TO_500K','OVER_500K'] as const;
  readonly bandLabels={UP_TO_25K:'Hasta 25 mil',UP_TO_100K:'25 a 100 mil',UP_TO_500K:'100 a 500 mil',OVER_500K:'Más de 500 mil'};
  readonly labels:Record<string,string>={
    DRAFT:'Borrador',ACTIVE:'Aprobada',DISABLED:'Desactivada',PENDING:'Pendiente',COMPLETE:'Completada',FAILED:'Con error',CANCELED:'Cancelada',
    SIMULATION:'Simulación',RETROSPECTIVE:'Retrospectiva',PERIODIC:'Periódica',FALSE_POSITIVE:'Falso positivo',REFER:'Remitido para revisión'
  };
  tab:'rules'|'runs'|'findings'='findings';
  page=1;
  before?:string;
  runId?:string;
  findingId?:string;
  detailPage=1;
  editingRule=false;
  rule=blankRule();
  newRun={ruleId:'',mode:'SIMULATION',fromDay:'',toDay:''};
  decision:{ruleId:string;action:'APPROVE'|'DISABLE';text:string}|null=null;
  review:{findingId:string;decision:'FALSE_POSITIVE'|'REFER';text:string}|null=null;

  constructor(){
    super();
    this.requests.pipe(switchMap(()=>{
      this.loading.set(true);
      return this.http.get<Dashboard>(this.endpoint,{params:this.optionalParams({ before:this.before,runId:this.runId,page:this.page })}).pipe(
        catchError((err:unknown)=>{this.error.set(apiErrorMessage(err,'No pudimos consultar el monitoreo.'));this.data.set(null);return EMPTY;}),
        finalize(()=>this.loading.set(false)));
    }),takeUntilDestroyed(this.destroy)).subscribe(data=>this.data.set(data));
    this.findings.pipe(switchMap(({id,page})=>{
      this.detailBusy.set(true);
      return this.http.get<Detail>(`${this.endpoint}/findings/${id}`,{params:{page}}).pipe(
        catchError((err:unknown)=>{this.error.set(apiErrorMessage(err,'No pudimos consultar las operaciones relacionadas.'));return EMPTY;}),
        finalize(()=>this.detailBusy.set(false)));
    }),takeUntilDestroyed(this.destroy)).subscribe(result=>this.detail.set(result));
    this.refresh();
  }
  strategyLabel(value:unknown) {
    return this.strategies[value as keyof typeof this.strategies] ?? 'Detección';
  }
  operationLabels(value:unknown) {
    return Array.isArray(value) ? value.map((kind: string)=>this.itemLabels[kind] ?? kind).join(', ') : '';
  }
  get canManage(){return this.session.hasPermission('compliance.policies.manage');}
  get canApprove(){return this.session.hasPermission('compliance.policies.approve');}
  refresh(){this.error.set('');this.requests.next();}
  openTab(tab:typeof this.tab){this.tab=tab;this.runId=undefined;this.before=undefined;this.page=1;this.refresh();}
  showRun(run:Run){this.tab='findings';this.before=undefined;this.runId=run.id;this.findingId=undefined;this.refresh();}
  showFinding(id:string,page=1){this.findingId=id;this.detailPage=page;this.detail.set(null);this.findings.next({id,page});}
  nextHistory(before?:string){this.before=before;this.findingId=undefined;this.refresh();}
  selectKind(kind:Kind,selected:boolean){this.rule.kinds=selected?[...this.rule.kinds,kind]:this.rule.kinds.filter(item=>item!==kind);}
  editVersion(rule:Rule){
    const next=blankRule();
    const config=rule.configuration as Partial<Omit<typeof next,'periodic'>> & {periodic?: {intervalDays:number;scanDays:number}};
    this.rule={...next,code:rule.code,title:rule.title,basis:rule.basis,currency:config.currency??'',
      strategy:config.strategy??next.strategy,regulatoryAggregation:config.regulatoryAggregation??'',kinds:[...(config.kinds??[])],channel:config.channel??'',
      minTotal:config.minTotal??'',windowDays:config.windowDays??1,minCount:config.minCount??null,
      maxIndividual:config.maxIndividual??'',multiplier:config.multiplier??'',bands:{...next.bands,...config.bands},
      periodic:Boolean(config.periodic),intervalDays:config.periodic?.intervalDays??null,scanDays:config.periodic?.scanDays??null};
    this.editingRule=true;
  }
  create(){
    const r=this.rule;
    const {code,title,basis,effectiveFrom}=r;
    const configuration={strategy:r.strategy,currency:r.currency.trim().toUpperCase(),kinds:r.kinds,windowDays:r.windowDays,minTotal:inputDecimal(r.minTotal),
      ...(r.channel&&{channel:r.channel}), ...(r.strategy==='REGULATORY_THRESHOLD'&&{regulatoryAggregation:r.regulatoryAggregation}), ...(r.strategy==='STRUCTURING'&&{maxIndividual:inputDecimal(r.maxIndividual),minCount:r.minCount}),
      ...(r.strategy==='ACTIVITY_SPIKE'&&{multiplier:inputDecimal(r.multiplier)}),
      ...(r.strategy==='PROFILE_DEVIATION'&&{bands:Object.fromEntries(Object.entries(r.bands).map(([key,value])=>[key,inputDecimal(value)]).filter(([,value])=>value))}),
      ...(r.periodic&&{periodic:{intervalDays:r.intervalDays,scanDays:r.scanDays}})};
    this.write('/rules',{code,title,basis,effectiveFrom,configuration},'Versión guardada como borrador.',()=>{
      this.editingRule=false;this.rule=blankRule();
    },true);
  }
  queue(){
    this.write('/runs',{...this.newRun},'Ejecución en cola. Actualiza para consultar el progreso.',()=>{this.tab='runs';},true);
  }
  saveDecision(){
    const item=this.decision;
    if(item) this.write(`/rules/${item.ruleId}/decision`,{action:item.action,justification:item.text},
      'Decisión registrada.',()=>{this.decision=null;});
  }
  saveReview(){
    const item=this.review;
    if(item) this.write(`/findings/${item.findingId}/review`,{decision:item.decision,justification:item.text},
      'Revisión guardada.',()=>{this.review=null;});
  }
  private write(path:string,payload:object,message:string,done:()=>void,idempotent=false){
    if(this.working()) return;
    const key=path+JSON.stringify(payload);
    let input=payload;
    if(idempotent){
      const requestId=this.operationKeys.get(key)??crypto.randomUUID();
      this.operationKeys.clear();
      this.operationKeys.set(key,requestId);
      input={...payload,requestId};
    }
    this.working.set(true);this.error.set('');this.success.set('');
    this.http.post(this.endpoint+path,input).pipe(finalize(()=>this.working.set(false)),takeUntilDestroyed(this.destroy)).subscribe({
      next:()=>{this.operationKeys.delete(key);done();this.success.set(message);this.refresh();},
      error:(err:unknown)=>this.error.set(apiErrorMessage(err,'La operación no se pudo completar.'))
    });
  }
}
