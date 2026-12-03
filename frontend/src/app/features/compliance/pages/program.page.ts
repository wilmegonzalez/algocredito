import { StatusBadgeComponent } from '../../../shared/ui/status-badge.component';
import { EmptyStateComponent } from '../../../shared/ui/empty-state.component';
import { ComplianceTabsComponent } from '../components/compliance-tabs.component';
import { DatePipe, JsonPipe, NgTemplateOutlet } from '@angular/common';
import { Component, DestroyRef, computed, effect, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { EMPTY, Observable, Subject, catchError, finalize, switchMap } from 'rxjs';
import { BranchSelectionService } from '../../../core/branch-selection.service';
import { ApiClient } from '../../../core/http/api-client';
import { SessionService } from '../../../core/session.service';
import { BrowserFileService } from '../../../shared/services/browser-file.service';
import { PageHeaderComponent } from '../../../shared/ui/page-header.component';
import { apiErrorMessage } from '../../../shared/utils/ui-error';
import { ComplianceEvidenceComponent } from '../components/compliance-evidence.component';

type Kind = 'PROGRAM'|'OBLIGATION'|'ACTIVITY'|'TRAINING'|'CONTROL'|'FINDING'|'REMEDIATION';
type Definition = {title:string;description:string;assigneeId:string;startOn:string|null;dueOn:string|null;reminderOn:string|null;
  catalogCode:string|null;basis:string|null;frequency:string|null;policyVersionId:string|null};
type Item = {id:string;kind:Kind;year:number;parentId:string|null;status:string;revision:number;definition:Definition;
  authorId:string;lastActorId:string;assigneeName:string};
type Listing = {items:Item[];more:boolean;today:string;actorId:string;canManage:boolean;canReview:boolean};
type Options = {members:{id:string;name:string}[];parents:{id:string;title:string;kind:Kind}[];
  catalog:{code:string;title:string;legalReference:string}[];policies:{id:string;title:string;version:number}[]};
type History = {id:string;action:string;status:string;revision:number;payload:unknown;reason:string;actorName:string;createdAt:string};
type Detail = {item:Item;history:History[];more:boolean;published?:{revision:number;definition:Definition};
  attendance:{participantId:string;name:string;attendance:string;result:string}[];moreAttendance:boolean};
type Management = {year:number;totals:{kind:Kind;status:string;total:number;overdue:number}[];
  policyCounts:{status:string;total:number}[]};
const blank=():Definition=>({title:'',description:'',assigneeId:'',startOn:null,dueOn:null,reminderOn:null,
  catalogCode:null,basis:null,frequency:null,policyVersionId:null});

@Component({
  standalone:true, imports:[EmptyStateComponent, StatusBadgeComponent, FormsModule,DatePipe,JsonPipe,NgTemplateOutlet,RouterLink,PageHeaderComponent, ComplianceTabsComponent,ComplianceEvidenceComponent],
  templateUrl:'./program.page.html',styleUrls:['./compliance-workspace.scss','./program.page.scss']
})
export class ProgramPage extends ApiClient {
  private readonly route=inject(ActivatedRoute, {optional:true});
  private readonly life=inject(DestroyRef);
  private readonly session=inject(SessionService);
  private readonly branches=inject(BranchSelectionService);
  private readonly files=inject(BrowserFileService);
  private readonly root=`${this.base}/compliance/program`;
  private readonly requests=new Subject<void>();
  private readonly selected=new Subject<string|null>();
  private readonly optionRequests=new Subject<void>();
  private readonly context=computed(()=>{
    const s=this.session.session();
    return [s?.membershipId,s?.currentSessionId,this.branches.selected()].join(':');
  });
  private generation=0;
  private requestId=crypto.randomUUID();
  readonly listing=signal<Listing|null>(null);
  readonly detail=signal<Detail|null>(null);
  readonly options=signal<Options|null>(null);
  readonly report=signal<Management|null>(null);
  readonly loading=signal(false);
  readonly busy=signal(false);
  readonly success=signal('');
  readonly error=signal('');
  readonly descriptions:Record<Kind,string>={
    PROGRAM:'Programa anual', OBLIGATION:'Obligación', ACTIVITY:'Actividad', TRAINING:'Capacitación',
    CONTROL:'Control interno', FINDING:'Hallazgo de gobierno', REMEDIATION:'Remediación'
  };
  readonly kinds=Object.keys(this.descriptions) as Kind[];
  readonly labels:Record<string,string>={
    DRAFT:'Borrador', ACTIVE:'Activo', IN_REVIEW:'En revisión', COMPLETED:'Completado', APPROVED:'Aprobada', SUPERSEDED:'Sustituida',
    CREATE:'Crear', EDIT:'Editar', OPEN:'Activar', LOG:'Registrar resultado', SUBMIT:'Enviar a revisión',
    APPROVE:'Validar', RETURN:'Devolver', REVISE:'Nueva versión', PRESENT:'Presente',ABSENT:'Ausente',EXCUSED:'Excusado',
    EFFECTIVE:'Efectivo',PARTIAL:'Parcial',INEFFECTIVE:'Inefectivo'
  };
  view:'items'|'calendar'|'report'='items';
  year=new Date().getFullYear();
  kindFilter='';
  status='';
  month='';
  page=1;
  historyPage=1;
  itemId:string|null=null;
  creating=false;
  kind:Kind='PROGRAM';
  parentId='';
  search='';
  action='';
  note='';
  form=blank();
  log={result:'',participantId:'',attendance:'',effectiveness:''};

  constructor(){
    super();
    this.requests.pipe(switchMap(()=>{
      this.loading.set(true);
      const request:Observable<Listing|Management>=this.view==='report'
        ?this.http.get<Management>(`${this.root}/report`,{params:{year:this.year}})
        :this.http.get<Listing>(this.root,{params:this.optionalParams({
          year:this.year,kind:this.kindFilter,status:this.status,month:this.view==='calendar'?this.month:'',
          calendar:this.view==='calendar'?'1':'',page:this.page
        })});
      return request.pipe(catchError(err=>this.failed(err,'No se pudo consultar el programa.')),finalize(()=>this.loading.set(false)));
    }),takeUntilDestroyed(this.life)).subscribe(result=>{
      if('totals'in result)this.report.set(result);
      else this.listing.set(result);
    });
    this.selected.pipe(switchMap(id=>id?this.http.get<Detail>(`${this.root}/${id}`,{params:{page:this.historyPage}})
      .pipe(catchError(err=>this.failed(err,'No se pudo abrir el registro.'))):EMPTY),takeUntilDestroyed(this.life)).subscribe(result=>this.detail.set(result));
    this.optionRequests.pipe(switchMap(()=>this.creating||['EDIT','REVISE','LOG'].includes(this.action)
      ?this.http.get<Options>(`${this.root}/options`,{params:this.optionalParams({year:this.year,search:this.search})})
        .pipe(catchError(err=>this.failed(err,'No se pudieron consultar las opciones.'))):EMPTY
    ),takeUntilDestroyed(this.life)).subscribe(result=>this.options.set(result));
    effect(()=>{
      this.context();
      this.generation++;
      this.view=this.route?.snapshot.queryParamMap.get('vista')==='informe'?'report':'items';this.page=1;this.kindFilter='';this.status='';this.month='';
      this.listing.set(null);this.report.set(null);
      this.close();
      this.error.set('');this.success.set('');
      this.refresh();
    });
  }
  refresh(){this.requests.next();}
  openView(view:'items'|'calendar'|'report'){
    if(this.busy())return;
    this.view=view;this.close();this.page=1;this.refresh();
  }
  close(){
    this.creating=false;this.itemId=null;this.action='';this.options.set(null);this.detail.set(null);
    this.selected.next(null);this.optionRequests.next();
  }
  open(id:string){this.close();this.itemId=id;this.historyPage=1;this.selected.next(id);}
  openHistory(delta:number){this.historyPage+=delta;this.selected.next(this.itemId);}
  searchOptions(){this.optionRequests.next();}
  start(kind?:Kind,parentId=''){
    this.close();this.creating=true;this.kind=kind??'PROGRAM';this.parentId=parentId;
    this.form=blank();this.note='';this.search='';this.requestId=crypto.randomUUID();this.searchOptions();
  }
  changeKind(kind:Kind){this.kind=kind;this.parentId='';this.form.catalogCode=null;}
  changeCatalog(code:string|null){
    this.form.catalogCode=code;
    const selected=this.options()?.catalog.find(option=>option.code===code);
    this.form.basis=selected?.legalReference??null;
    if(selected&&!this.form.title)this.form.title=selected.title;
  }
  get activeKind(){return this.creating?this.kind:this.detail()?.item.kind;}
  get parentChoices(){
    const accepted:Partial<Record<Kind,Kind[]>>={ACTIVITY:['PROGRAM','OBLIGATION'],TRAINING:['PROGRAM'],CONTROL:['PROGRAM'],
      FINDING:['PROGRAM','CONTROL'],REMEDIATION:['FINDING']};
    return this.options()?.parents.filter(parent=>(accepted[this.kind]??[]).includes(parent.kind))??[];
  }
  get choices():string[]{
    const item=this.detail()?.item,data=this.listing();
    if(!item||!data)return [];
    const governance=item.kind==='PROGRAM'||item.kind==='OBLIGATION';
    const actions:string[]=[];
    if(data.canManage){
      if(item.status==='DRAFT'){
        actions.push('EDIT',governance?'SUBMIT':'OPEN');
      }else if(item.status==='ACTIVE'){
        if(governance)actions.push('REVISE');
        else{
          actions.push('EDIT','SUBMIT');
          if(['TRAINING','CONTROL','REMEDIATION'].includes(item.kind))actions.push('LOG');
        }
      }
    }
    const independent=data.actorId!==item.authorId&&data.actorId!==item.lastActorId&&
      (governance||data.actorId!==item.definition.assigneeId);
    if(item.status==='IN_REVIEW'&&data.canReview&&independent)actions.push('APPROVE','RETURN');
    return actions;
  }
  setAction(action:string){
    this.action=action;this.note='';this.requestId=crypto.randomUUID();this.search='';
    const item=this.detail()?.item;
    if(item&&(action==='EDIT'||action==='REVISE'))this.form={...item.definition};
    this.log={result:'',participantId:'',attendance:'',effectiveness:''};
    this.searchOptions();
  }
  due(item:Item,today:string){
    const {dueOn,reminderOn}=item.definition;
    if(!dueOn||item.status==='COMPLETED')return '';
    if(dueOn<today)return 'Vencido';
    if(dueOn===today)return 'Vence hoy';
    return reminderOn&&reminderOn<=today?'Recordatorio vigente':'Programado';
  }
  private definition():Definition{
    return {...this.form,startOn:this.form.startOn||null,dueOn:this.form.dueOn||null,reminderOn:this.form.reminderOn||null,
      basis:this.form.basis||null,frequency:this.form.frequency||null,policyVersionId:this.form.policyVersionId||null};
  }
  create(){this.save(this.root,{id:this.requestId,kind:this.kind,year:this.year,parentId:this.parentId||null,definition:this.definition(),reason:this.note});}
  transition(){
    const item=this.detail()?.item;
    if(!item||!this.action)return;
    const action=this.action;
    const extra=action==='LOG'?{log:{result:this.log.result,participantId:this.log.participantId||null,
       attendance:this.log.attendance||null,effectiveness:this.log.effectiveness||null}}
      :['EDIT','REVISE'].includes(action)?{definition:this.definition()}:{};
    this.save(`${this.root}/${item.id}/events`,{...extra,id:this.requestId,action,revision:item.revision,reason:this.note},item.id);
  }
  get canExportReport(): boolean {
    return this.session.hasRolePermission('reports.export');
  }

  downloadSummary(format: 'pdf' | 'xlsx' | 'csv') {
    const summary = this.report();
    if (!summary || !this.canExportReport || this.loading()) return;
    const generation = this.generation;
    this.http.get(`${this.root}/report/export`, { params: { year: summary.year, format }, responseType: 'blob' })
      .pipe(takeUntilDestroyed(this.life)).subscribe({
        next: blob => {
          if (generation === this.generation) this.files.download(blob, `programa-anual-${summary.year}.${format}`);
        },
        error: err => { if (generation === this.generation) this.failed(err, 'No se pudo exportar el informe.'); }
      });
  }

  exportReport(withEvidence=false){
    const generation=this.generation;
    this.http.get<Management>(`${this.root}/report`,{params:this.optionalParams({year:this.year,audit:withEvidence?'1':''})})
      .pipe(takeUntilDestroyed(this.life)).subscribe({next:report=>{
        if(generation!==this.generation)return;
        this.files.download(new Blob([JSON.stringify(report,null,2)],{type:'application/json'}),
           `${withEvidence?'indice-de-evidencias':'informe-de-gestion'}-${report.year}.json`);
      },error:err=>{if(generation===this.generation)this.failed(err,'No se pudo exportar el informe.');}});
  }
  private save(url:string,body:unknown,existing?:string){
    if(this.busy())return;
    const generation=this.generation;
    this.busy.set(true);this.error.set('');this.success.set('');
    this.http.post<{id:string}>(url,body).pipe(takeUntilDestroyed(this.life),finalize(()=>this.busy.set(false))).subscribe({
      next:result=>{if(generation!==this.generation)return;this.success.set('Se registró el cambio.');this.open(existing??result.id);this.refresh();},
      error:err=>{if(generation===this.generation)this.failed(err,'No se pudo guardar el cambio.');}
    });
  }
  private failed(error:unknown,fallback:string){this.error.set(apiErrorMessage(error,fallback));return EMPTY;}
}
