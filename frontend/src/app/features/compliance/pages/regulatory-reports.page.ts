import { ComplianceReportDownloadComponent } from '../components/compliance-report-download.component';
import { StatusBadgeComponent } from '../../../shared/ui/status-badge.component';
import { EmptyStateComponent } from '../../../shared/ui/empty-state.component';
import { ComplianceTabsComponent } from '../components/compliance-tabs.component';
import { DatePipe, JsonPipe } from '@angular/common';
import { Component, DestroyRef, computed, effect, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { EMPTY, Subject, catchError, finalize, switchMap } from 'rxjs';
import { ApiClient } from '../../../core/http/api-client';
import { BranchSelectionService } from '../../../core/branch-selection.service';
import { SessionService } from '../../../core/session.service';
import { BrowserFileService } from '../../../shared/services/browser-file.service';
import { PageHeaderComponent } from '../../../shared/ui/page-header.component';
import { apiErrorMessage } from '../../../shared/utils/ui-error';

type Kind = 'ROS' | 'RTE';
type Entry = {id:string;kind:Kind;period:string|null;status:string;dueOn:string|null;remindDays:string|null;title:string|null};
type Overview = {items:Entry[];more:boolean;today:string;actorId:string;hasPolicy:boolean;canPrepare:boolean;canApprove:boolean;canExport:boolean};
type Origin = {id:string;label:string};
type Snapshot = {dueOn:string|null;operationDay:string|null;operationReferences:string;conclusion:string;limitationsAcknowledged:boolean;
  original?:{title:string;escalationBasis:string};sources?:{source:string;sourceId:string}[];evidence?:{id:string;title:string;sha256:string}[];
  cash?:{complete:boolean;missingRates:string[];windows:{fromIndex:number;throughIndex:number;usdTotal:string}[];
    facts:{ref:string;currency:string;amount:string;day:string;usd:string|null}[]};inconsistentDates?:string[]};
type History = {id:string;revision:number;event:string;reason:string;createdAt:string;actorName:string;sha256:string|null;receipt:unknown;snapshot:Snapshot|null};
type Detail = {report:{id:string;kind:Kind;period:string|null;status:string;revision:number;makerId:string;snapshot:Snapshot};history:History[];more:boolean};

@Component({
  standalone:true, imports:[ComplianceReportDownloadComponent, EmptyStateComponent, StatusBadgeComponent, FormsModule,DatePipe,JsonPipe,PageHeaderComponent, ComplianceTabsComponent],
  templateUrl:'./regulatory-reports.page.html',styleUrls:['./compliance-workspace.scss','./regulatory-reports.page.scss']
})
export class RegulatoryReportsPage extends ApiClient {
  private readonly life=inject(DestroyRef);
  private readonly session=inject(SessionService);
  private readonly branch=inject(BranchSelectionService);
  private readonly files=inject(BrowserFileService);
  private readonly root=`${this.base}/compliance/regulatory-reports`;
  private readonly requests=new Subject<void>();
  private readonly detailRequests=new Subject<string|null>();
  private readonly originRequests=new Subject<void>();
  private readonly context=computed(()=>{
    const session=this.session.session();
    return [session?.membershipId,session?.currentSessionId,this.branch.selected()].join(':');
  });
  private generation=0;
  private requestId=crypto.randomUUID();
  readonly overview=signal<Overview|null>(null);
  readonly detail=signal<Detail|null>(null);
  readonly origins=signal<Origin[]>([]);
  readonly oldVersion=signal<History|null>(null);
  readonly loading=signal(false);
  readonly detailLoading=signal(false);
  readonly searching=signal(false);
  readonly searched=signal(false);
  readonly busy=signal(false);
  readonly error=signal('');
  readonly success=signal('');
  readonly labels:Record<string,string>={DRAFT:'Borrador',IN_REVIEW:'En revisión',APPROVED:'Aprobado internamente',EXPORTED:'Exportado',
    RECORDED:'Constancia registrada',SUBMIT:'Enviar a revisión',RETURN:'Devolver',APPROVE:'Aprobar internamente',EXPORT:'Descargar expediente interno',
    RECORD:'Registrar constancia externa',CORRECT:'Crear versión corregida'};
  kind:Kind='ROS';
  status='';
  page=1;
  factPage=1;
  historyPage=1;
  historyVersion:number|null=null;
  selected:string|null=null;
  creating=false;
  action='';
  origin='';
  month='';
  search='';
  form={operationDay:'',operationReferences:'',conclusion:'',reason:'',limitationsAcknowledged:false,relatedClients:'',relatedUsers:''};
  receipt={reference:'',sha256:'',filedOn:''};

  constructor(){
    super();
    this.requests.pipe(switchMap(()=>{
      this.loading.set(true);
      return this.http.get<Overview>(this.root,{params:this.optionalParams({kind:this.kind,status:this.status,page:this.page})}).pipe(
        catchError(err=>this.fail(err,'No se pudieron consultar los reportes.' )),finalize(()=>this.loading.set(false)));
    }),takeUntilDestroyed(this.life)).subscribe(data=>this.overview.set(data));
    this.detailRequests.pipe(switchMap(id=>{
      if(!id)return EMPTY;
      this.detailLoading.set(true);
      return this.http.get<Detail>(`${this.root}/${id}`,{params:this.optionalParams({page:this.historyPage,version:this.historyVersion})}).pipe(
        catchError(err=>this.fail(err,'No se pudo consultar el expediente.')),finalize(()=>this.detailLoading.set(false)));
    }),takeUntilDestroyed(this.life)).subscribe(data=>{
      this.detail.set(data);
      if(this.historyVersion!==null) this.oldVersion.set(data.history.find(item=>item.revision===this.historyVersion)??null);
    });
    this.originRequests.pipe(switchMap(()=>{
      if(!this.creating) return EMPTY;
      this.searching.set(true);
      return this.http.get<Origin[]>(`${this.root}/origins`,{params:this.optionalParams({kind:this.kind,month:this.month,search:this.search})}).pipe(
        catchError(err=>this.fail(err,'No se pudieron consultar los registros de origen.')),finalize(()=>this.searching.set(false)));
    }),takeUntilDestroyed(this.life)).subscribe(data=>{this.origins.set(data);this.searched.set(true);});
    effect(()=>{
      this.context();
      this.generation++;
      this.overview.set(null);
      this.close();
      this.cancelDraft();
      this.status='';this.page=1;
      this.error.set('');this.success.set('');
      this.refresh();
    });
  }

  refresh(){this.requests.next();}
  selectKind(kind:Kind){if(this.busy())return;this.kind=kind;this.close();this.cancelDraft();this.status='';this.page=1;this.refresh();}
  startDraft(){
    this.close();this.cancelDraft();this.creating=true;
    this.form={operationDay:'',operationReferences:'',conclusion:'',reason:'',limitationsAcknowledged:false,relatedClients:'',relatedUsers:''};
    this.requestId=crypto.randomUUID();
    if(this.kind==='ROS')this.originRequests.next();
  }
  searchOrigins(){this.origin='';this.origins.set([]);this.searched.set(false);this.originRequests.next();}
  cancelDraft(){this.creating=false;this.origin='';this.origins.set([]);this.searched.set(false);this.originRequests.next();}
  open(id:string){this.cancelDraft();this.selected=id;this.factPage=1;this.historyPage=1;this.historyVersion=null;this.detail.set(null);this.oldVersion.set(null);this.action='';this.detailRequests.next(id);}
  close(){this.selected=null;this.historyVersion=null;this.detail.set(null);this.oldVersion.set(null);this.action='';this.detailRequests.next(null);}
  changeHistory(offset:number){this.historyPage+=offset;this.showVersion(null);}
  showVersion(revision:number|null){
    this.historyVersion=revision;
    this.oldVersion.set(null);
    this.detailRequests.next(this.selected);
  }
  get choices():string[]{
    const entry=this.detail()?.report,data=this.overview();
    if(!entry||!data)return [];
    const actions:string[]=[];
    if(entry.status==='DRAFT'&&entry.makerId===data.actorId&&data.canPrepare)actions.push('SUBMIT');
    if(entry.status==='IN_REVIEW'&&entry.makerId!==data.actorId&&data.canApprove)actions.push('APPROVE','RETURN');
    if(['APPROVED','EXPORTED'].includes(entry.status)&&data.canExport)actions.push('EXPORT','RECORD');
    if(data.canPrepare&&['DRAFT','APPROVED','EXPORTED','RECORDED'].includes(entry.status))actions.push('CORRECT');
    return actions;
  }
  setAction(action:string){
    this.action=action;this.requestId=crypto.randomUUID();this.form.reason='';
    const snapshot=this.detail()?.report.snapshot;
    if(action==='CORRECT'&&snapshot){
      this.form={...this.form,operationDay:snapshot.operationDay??'',operationReferences:snapshot.operationReferences,
        conclusion:snapshot.conclusion,limitationsAcknowledged:snapshot.limitationsAcknowledged};
    }
    this.receipt={reference:'',sha256:'',filedOn:''};
  }
  dueState(item:Entry,today:string){
    if(item.status==='RECORDED')return 'Constancia registrada';
    if(!item.dueOn)return 'Calendario pendiente';
    const days=(Date.parse(item.dueOn)-Date.parse(today))/86400000;
    if(days<0)return 'Vencido';
    if(days===0)return 'Vence hoy';
    return item.remindDays&&days<=Number(item.remindDays)?'Próximo a vencer':'En plazo';
  }
  private payload(){
    return {operationDay:this.form.operationDay||null,operationReferences:this.form.operationReferences,
      conclusion:this.form.conclusion,limitationsAcknowledged:this.form.limitationsAcknowledged};
  }
  create(){
    const ids=(value:string)=>value.split(/[\s,]+/).filter(Boolean);
    const origin=this.kind==='ROS'?{investigationId:this.origin,relatedClients:ids(this.form.relatedClients),relatedUsers:ids(this.form.relatedUsers)}
      :{beneficiaryId:this.origin,month:this.month};
    this.post(this.root,{...origin,id:this.requestId,kind:this.kind,content:this.payload(),reason:this.form.reason});
  }
  transition(){
    const entry=this.detail()?.report;
    if(!entry||!this.action)return;
    const extra=this.action==='CORRECT'?{content:this.payload()}:this.action==='RECORD'?{receipt:this.receipt}:{};
    this.post(`${this.root}/${entry.id}/events`,{...extra,id:this.requestId,revision:entry.revision,event:this.action,reason:this.form.reason});
  }
  private post(url:string,body:unknown){
    if(this.busy())return;
    const active=this.generation;
    this.busy.set(true);this.error.set('');this.success.set('');
    this.http.post<{id:string;format?:string}>(url,body).pipe(
      takeUntilDestroyed(this.life),finalize(()=>this.busy.set(false))
    ).subscribe({next:result=>{
      if(active!==this.generation)return;
      if(result.format==='INTERNAL_PREPARATION'){
        this.files.download(new Blob([JSON.stringify(result,null,2)],{type:'application/json'}),`expediente-interno-${result.id}.json`);
      }
      this.success.set('Se registró la acción en el historial.');
      this.open(result.id);this.refresh();
    },error:err=>{if(active===this.generation)this.fail(err,'No se pudo guardar el reporte.');}});
  }
  private fail(error:unknown,text:string){this.error.set(apiErrorMessage(error,text));return EMPTY;}
}
