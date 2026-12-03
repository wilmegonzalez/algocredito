import { DatePipe, DecimalPipe } from '@angular/common';
import { Component, DestroyRef, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { ApiClient } from '../../../core/http/api-client';
import { SessionService } from '../../../core/session.service';
import { PageHeaderComponent } from '../../../shared/ui/page-header.component';
import { apiErrorMessage } from '../../../shared/utils/ui-error';

const KINDS = { INITIAL:'Inicial', PERIODIC:'Periódica', EXTRAORDINARY:'Extraordinaria' };
type Kind = keyof typeof KINDS;
interface Reviewable {
  id:string; version:number; basis:string; status:'PROPOSED'|'APPROVED'|'REJECTED';
  otherReviewer:boolean; preparedBy:string; decidedBy:string|null; decidedAt:string|null; decisionReason:string|null;
}
interface MethodDraft { name:string; commercialPercent:string; realizationPercent:string; basis:string }
interface Method extends Reviewable, MethodDraft {}
interface Allocation { linkId:string; percent:string }
interface Lien { reference:string; priority:number|null; amount:string; currency:string }
interface Draft {
  kind:Kind; currency:string; commercial:string; realization:string; ownership:string; appraiser:string;
  appraisedOn:string; remindOn:string; validUntil:string; evidenceId:string; basis:string; restriction:string|null;
  allocations:Allocation[]; liens:Lien[];
}
interface Valuation extends Reviewable, Draft {
  methodId:string; methodLabel:string; preparedAt:string;
}
interface Asset { id:string; label:string; description:string; currency:string|null; appraisalStatus:string; eligible:string; approvedVersion:number|null; validUntil:string|null }
interface PortfolioRow { loanId:string; loanNumber:string; currency:string; principal:string; covered:string; uncovered:string; share:string }
interface Portfolio { rows:PortfolioRow[]; total:number; totals:Array<Pick<PortfolioRow,'currency'|'principal'|'covered'|'uncovered'|'share'>> }
interface View {
  items:Asset[]; methods:Method[]; approvedMethod?:Pick<Method,'id'|'version'|'name'>; valuations?:Valuation[];
  documents?:{ id:string; title:string; isActive:boolean }[];
  links?:{ id:string; loanNumber:string; currency:string }[];
  canPrepare:boolean; canReview:boolean; date:string; hasMore:boolean; hasMoreMethods:boolean;
}

@Component({
  imports:[DatePipe,DecimalPipe,FormsModule,RouterLink,PageHeaderComponent],
  templateUrl:'./collateral-valuation.page.html',
  styleUrl:'./collateral-valuation.page.scss'
})
export class CollateralValuationPage extends ApiClient {
  private readonly route=inject(ActivatedRoute);
  private readonly session=inject(SessionService);
  private readonly destroy=inject(DestroyRef);
  private loadVersion=0;
  readonly view=signal<View|null>(null);
  readonly coverage=signal<Portfolio|null>(null);
  readonly loading=signal(true);
  readonly busy=signal(false);
  readonly error=signal('');
  readonly notice=signal('');
  readonly method=signal<MethodDraft|null>(null);
  readonly draft=signal<Draft|null>(null);
  readonly decision=signal<{ record:Reviewable; type:'method'|'value'; action:'APPROVE'|'REJECT'; reason:string }|null>(null);
  readonly labels=KINDS;
  readonly kinds=Object.keys(KINDS) as Kind[];
  collateralId='';
  clientId='';
  loanId='';
  renewalOnly=false;
  mineOnly=false;
  page=1;
  coveragePage=1;
  methodPage=1;

  constructor() {
    super();
    this.route.queryParamMap.pipe(takeUntilDestroyed(this.destroy)).subscribe(params=>{
      this.clientId=params.get('cliente')??'';
      this.loanId=params.get('credito')??'';
      this.collateralId=params.get('bien')??'';
      this.renewalOnly=params.get('revalorar')==='1';
      this.mineOnly=params.get('mias')==='1';
      this.page=1;
      this.coveragePage=1;
      this.methodPage=1;
      this.draft.set(null);
      this.method.set(null);
      this.decision.set(null);
      void this.load();
    });
  }

  get canReport(){ return this.session.hasPermission('reports.view'); }
  get contextParams(){ return { cliente:this.clientId||null, credito:this.loanId||null, revalorar:this.renewalOnly?'1':null, mias:this.mineOnly?'1':null }; }

  async load(){
    this.loading.set(true);
    this.error.set('');
    const sequence=++this.loadVersion;
    const target={ ...(this.clientId&&{clientId:this.clientId}), ...(this.loanId&&{loanId:this.loanId}) };
    try {
      const result=await firstValueFrom(this.http.get<View>(`${this.base}/collateral-valuations`,{params:{
        ...target,page:this.page,methodPage:this.methodPage,...(this.collateralId&&{collateralId:this.collateralId}),
        ...(this.renewalOnly&&!this.collateralId&&{dueOnly:'1',...(this.mineOnly&&{mineOnly:'1'})})
      }}));
      if(sequence!==this.loadVersion) return;
      this.view.set(result);
      if (!this.collateralId && !this.renewalOnly) {
        const coverage=await firstValueFrom(this.http.get<Portfolio>(`${this.base}/collateral-coverage`,{params:{...target,page:this.coveragePage}}));
        if(sequence===this.loadVersion) this.coverage.set(coverage);
      } else this.coverage.set(null);
    } catch(error){
      if(sequence===this.loadVersion) {
        this.view.set(null); this.coverage.set(null);
        this.error.set(apiErrorMessage(error,'No pudimos consultar las garantías.'));
      }
    } finally { if(sequence===this.loadVersion) this.loading.set(false); }
  }

  startMethod(){ this.method.set({name:'',commercialPercent:'',realizationPercent:'',basis:''}); }
  startValuation(view:View){
    const prior=view.valuations?.find(item=>item.status==='APPROVED');
    this.draft.set({
      kind:view.items[0]?.approvedVersion?'PERIODIC':'INITIAL',currency:view.items[0]?.currency??view.links?.[0]?.currency??'',
      commercial:'',realization:'',ownership:prior?.ownership??'',appraiser:'',basis:'',restriction:null,evidenceId:'',
      appraisedOn:view.date,remindOn:'',validUntil:'',liens:[],allocations:[]
    });
  }

  async saveMethod(){
    const method=this.method(), view=this.view();
    if(!method||!view) return;
    await this.save(async()=>{
      await firstValueFrom(this.http.post(`${this.base}/collateral-valuation-methods`,{...method,expectedVersion:view.methods[0]?.version??0}));
      this.method.set(null);
      this.notice.set('Metodología enviada a revisión.');
    });
  }
  async saveValuation(){
    const draft=this.draft(), view=this.view();
    if(!draft||!view?.approvedMethod||!this.collateralId) return;
    await this.save(async()=>{
      await firstValueFrom(this.http.post(`${this.base}/collateral/${this.collateralId}/valuations`,{
        ...draft,currency:draft.currency.trim().toUpperCase(),restriction:draft.restriction?.trim()||null,
        methodId:view.approvedMethod!.id,expectedVersion:view.valuations?.[0]?.version??0
      }));
      this.draft.set(null);
      this.notice.set('Valoración enviada a revisión.');
    });
  }
  async review(){
    const decision=this.decision();
    if(!decision) return;
    await this.save(async()=>{
      const resource=decision.type==='method'?'collateral-valuation-methods':'collateral-valuations';
      await firstValueFrom(this.http.post(`${this.base}/${resource}/${decision.record.id}/review`,{
        action:decision.action,reason:decision.reason
      }));
      this.decision.set(null);
      this.notice.set(decision.action==='APPROVE'?'Versión aprobada.':'Versión rechazada.');
    });
  }
  documentTitle(view:View,id:string){ return view.documents?.find(item=>item.id===id)?.title??'Documento del expediente'; }
  loanNumber(view:View,id:string){ return view.links?.find(item=>item.id===id)?.loanNumber??'Vínculo histórico'; }
  status(record:Reviewable){ return { PROPOSED:'Pendiente de revisión', APPROVED:'Aprobada', REJECTED:'Rechazada' }[record.status]; }
  assetStatus(asset:Asset){
    return {PENDIENTE:'Pendiente de valoración',VENCIDA:'Vencida',RESTRINGIDA:'Restringida',REVALORAR:'Por revalorar',VIGENTE:'Vigente'}[asset.appraisalStatus];
  }
  async download(id:string){
    try {
      const blob=await firstValueFrom(this.http.get(`${this.base}/guarantee-documents/${id}/content`,{responseType:'blob',params:{download:'1'}}));
      const url=URL.createObjectURL(blob);
      const anchor=document.createElement('a');
      anchor.href=url;
      anchor.download='evidencia'+(blob.type==='application/pdf'?'.pdf':blob.type==='image/png'?'.png':'.jpg');
      anchor.click();
      setTimeout(()=>URL.revokeObjectURL(url),1000);
    } catch(error){ this.error.set(apiErrorMessage(error,'No pudimos descargar la evidencia.')); }
  }
  private async save(work:()=>Promise<void>){
    if(this.busy()) return;
    this.busy.set(true); this.error.set(''); this.notice.set('');
    try { await work(); await this.load(); }
    catch(error){ this.error.set(apiErrorMessage(error,'No pudimos guardar los cambios.')); }
    finally { this.busy.set(false); }
  }
}
