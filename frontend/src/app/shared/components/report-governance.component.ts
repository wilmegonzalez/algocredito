import { clientScopeIsAssigned } from '../utils/client-access';
import { DatePipe } from '@angular/common';
import { Component, DestroyRef, inject, input, output, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { finalize, type Observable } from 'rxjs';
import { ApiClient } from '../../core/http/api-client';
import { BranchSelectionService } from '../../core/branch-selection.service';
import { SessionService } from '../../core/session.service';
import { apiErrorMessage } from '../utils/ui-error';

type Kind = 'MAP'|'GOAL';
type Option = {id:string;name:string};
type Responsible = Option & {allBranches:boolean;branches:string[]};
type Line = {id:string;label:string;section:string;statement:string};
type Mapping = {id:string;code:string;name:string;accountType:string;before:string;after:string;debitMinusCredit:string};
type Preview = {available:boolean;lines:Line[];accounts:Mapping[];currency:string;version:string|null};
type Goal = {metric:string;formula:string;from:string;to:string;currency:string;responsible:string;direction:'UP'|'DOWN';target:string;weight:string};
type Version = {id:string;branchId:string|null;effectiveOn:string;reason:string;decisionReason:string|null;
  preparedBy:string;preparedAt:string;decidedAt:string|null;preparedName:string;decidedName:string|null;
  responsibleName:string|null;branchName:string|null;status:'PROPOSED'|'APPROVED'|'REJECTED';
  payload:{entries?: {accountId:string;lineId:string}[]} & Partial<Goal>};

const indicators = {
  PLACEMENT:{label:'Colocación de préstamos',formulas:{EXTERNAL_NET:'Desembolsos externos netos'}},
  RECOVERY:{label:'Recuperación de cartera',formulas:{PRINCIPAL:'Capital neto',TOTAL:'Importe total neto'}},
  SAVINGS:{label:'Captación de ahorros',formulas:{NET_LEDGER:'Entradas menos salidas'}},
  PORTFOLIO_GROWTH:{label:'Crecimiento de cartera',formulas:{CHANGE:'Variación de capital',GROWTH_RATE:'Variación / capital inicial (%)'}},
  CLIENTS:{label:'Incorporación de clientes',formulas:{REGISTRATIONS:'Altas en sucursal de origen'}},
  PROFITABILITY:{label:'Rentabilidad',formulas:{NET_RESULT:'Ingresos menos gastos',NET_MARGIN:'Resultado / ingresos (%)'}},
  DELINQUENCY:{label:'Morosidad',formulas:{PAR30:'PAR > 30 días (%)',PAR60:'PAR > 60 días (%)',PAR90:'PAR > 90 días (%)'}},
  EFFICIENCY:{label:'Eficiencia operativa',formulas:{EXPENSE_RATIO:'Gasto operativo / ingreso bruto (%)'}}
};

@Component({
  selector:'app-report-governance',
  standalone:true,
  imports:[DatePipe,FormsModule],
  templateUrl:'./report-governance.component.html',
  styles:[`
    :host { display:block; margin-block:1rem }
    details, article { padding:1rem }
    .fields { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(100%,15rem),1fr)); gap:.8rem }
    label { display:grid; gap:.25rem }
    .actions { display:flex; flex-wrap:wrap; gap:.5rem; align-items:end; margin-block:1rem }
    summary { cursor:pointer }
    .scroll { max-height:30rem; overflow:auto }
  `]
})
export class ReportGovernanceComponent extends ApiClient {
  private readonly session = inject(SessionService);
  private readonly branch = inject(BranchSelectionService);
  private readonly destroy = inject(DestroyRef);
  readonly kind = input.required<Kind>();
  readonly reportDate = input('');
  readonly updated = output<void>();
  readonly open = signal(false);
  readonly available = signal(false);
  readonly busy = signal(false);
  readonly error = signal('');
  readonly message = signal('');
  readonly history = signal<Version[]>([]);
  readonly preview = signal<Preview|null>(null);
  readonly choices = Object.entries(indicators);
  readonly statuses = {PROPOSED:'Pendiente de revisión',APPROVED:'Aprobada',REJECTED:'Rechazada'};
  readonly reasons:Record<string,string> = {};
  branchId='';
  date='';
  previewOn='';
  previewFrom='';
  readonly sections=[['ASSET','Activo'],['LIABILITY','Pasivo'],['EQUITY','Patrimonio'],['INCOME','Ingresos'],['EXPENSE','Gastos']];
  newLine={section:'ASSET',lineKey:'',label:'',sortOrder:0};
  currency='';
  reason='';
  search='';
  offset=0;
  previewId:string|null=null;
  hasMore=false;
  branches:Option[]=[];
  users:Responsible[]=[];
  goal:Goal={metric:'PLACEMENT',formula:'EXTERNAL_NET',from:'',to:'',currency:'',responsible:'',direction:'UP',target:'',weight:'100'};
  mappings:Record<string,string>={};

  get endpoint() { return `${this.base}/reports/governance`; }
  get canAccess() {
    const current=this.session.session();
    return this.branch.selected()==='ALL' && !!current
      && !clientScopeIsAssigned(current.permissions) && this.session.hasPermission('branches.view-all')
      && this.session.hasPermission(this.kind()==='MAP'?'accounting.view':'branches.reports.view');
  }
  get canPropose() { return this.session.hasPermission(this.kind()==='MAP'?'accounting.mappings.manage':'collection-goals.manage'); }
  get eligibleUsers() { return this.users.filter(user=>user.allBranches || user.branches.includes(this.branchId)); }

  get formulas() { return Object.entries(indicators[this.goal.metric as keyof typeof indicators].formulas); }
  get mapRows() {
    const text=this.search.trim().toLowerCase();
    return this.preview()?.accounts.filter(account=>!text || (`${account.code} ${account.name}`).toLowerCase().includes(text)) ?? [];
  }

  selectMetric() {
    this.goal.formula=this.formulas[0]![0];
    this.goal.direction=['EFFICIENCY','DELINQUENCY'].includes(this.goal.metric)?'DOWN':'UP';
    this.goal.currency=this.goal.metric==='CLIENTS'?'':this.session.session()?.organization.currency ?? '';
  }
  toggle(event:Event) {
    this.open.set((event.target as HTMLDetailsElement).open);
    if (!this.open()) return;
    this.previewOn ||= this.reportDate();
    this.goal.currency ||= this.session.session()?.organization.currency ?? '';
    this.load(0);
    if (this.kind()==='GOAL' && this.canPropose) this.http.get<{branches:Option[];users:Responsible[]}>(`${this.endpoint}/options`)
      .pipe(takeUntilDestroyed(this.destroy)).subscribe({
        next:options=>{this.branches=options.branches;this.users=options.users;},
        error:error=>this.error.set(apiErrorMessage(error,'No se pudo cargar el alcance de las metas.'))
      });
  }

  load(offset:number) {
    this.http.get<{available:boolean;items:Version[];hasMore:boolean}>(`${this.endpoint}/${this.kind()}/history`,{params:this.optionalParams({offset})})
      .pipe(takeUntilDestroyed(this.destroy)).subscribe({
        next:result=>{this.available.set(result.available);this.history.set(result.items);this.hasMore=result.hasMore;this.offset=offset;},
        error:error=>this.error.set(apiErrorMessage(error,'No se pudo consultar el historial.'))
      });
  }

  loadPreview(version?:Version) {
    const on=this.previewOn || this.reportDate() || new Intl.DateTimeFormat('en-CA',{
      timeZone:this.session.session()?.organization.timezone,year:'numeric',month:'2-digit',day:'2-digit'
    }).format(new Date());
    if (!on || (version && version.status==='PROPOSED' && this.busy())) return;
    const draft=this.preview() && !this.previewId && !version ? {...this.mappings} : null;
    this.preview.set(null);
    this.previewId=version?.id ?? null;
    this.run(this.http.get<Preview>(`${this.endpoint}/mapping-preview`,
      {params:this.optionalParams({on,from:this.previewFrom,currency:this.currency.toUpperCase(),id:version?.id,baselineOn:version?.effectiveOn || this.date || on})}), result=>{
        this.preview.set(result);
        this.mappings=draft ?? Object.fromEntries((result.accounts ?? []).filter(account=>account.after).map(account=>[account.id,account.after]));
      });
  }

  effectiveChanged() { if (this.kind()==='MAP') this.preview.set(null); }

  refreshPreview() {
    const record=this.history().find(item=>item.id===this.previewId);
    this.loadPreview(record);
  }

  linesFor(account:Mapping) {
    return this.preview()?.lines.filter(line=>line.section===account.accountType && line.statement!=='CASH_FLOW') ?? [];
  }

  lineName(id:string) { return this.preview()?.lines.find(line=>line.id===id)?.label ?? 'Sin mapeo'; }
  metricName(metric:string|undefined) { return metric ? indicators[metric as keyof typeof indicators]?.label : ''; }
  canDecide(version:Version) {
    return version.status==='PROPOSED' && version.preparedBy!==this.session.session()?.user.id && this.session.hasPermission('accounting.period.manage')
      && (this.kind()==='GOAL' || (this.previewId===version.id && !!this.preview()));
  }

  signedMoney(cents:string) {
    const value=BigInt(cents);
    const absolute=value<0n ? -value : value;
    return `${value<0n ? '-' : ''}${absolute/100n}.${String(absolute%100n).padStart(2,'0')}`;
  }

  get impact() {
    const preview = this.preview();
    if (!preview) return [];
    const sums=new Map<string,{before:bigint;after:bigint}>();
    const add=(id:string,key:'before'|'after',amount:bigint)=>{
      const item=sums.get(id) ?? {before:0n,after:0n};
      item[key]+=amount;
      sums.set(id,item);
    };
    for (const account of preview.accounts) {
      const current=this.mappings[account.id] ?? '';
      const raw=BigInt(account.debitMinusCredit);
      const amount=['LIABILITY','EQUITY','INCOME'].includes(account.accountType)?-raw:raw;
      add(account.before,'before',amount);
      add(current,'after',amount);
    }
    return [...sums].filter(([,x])=>x.before!==x.after).map(([id,x])=>({id,before:x.before.toString(),after:x.after.toString()}));
  }

  createLine() {
    if (!this.canPropose || !this.newLine.lineKey || !this.newLine.label) return;
    const statement=['INCOME','EXPENSE'].includes(this.newLine.section)?'INCOME_STATEMENT':'BALANCE_SHEET';
    this.run(this.http.post(`${this.base}/accounting/financial-reporting/lines`,{...this.newLine,statement}),()=>{
      this.newLine={section:'ASSET',lineKey:'',label:'',sortOrder:0};
      this.message.set('Línea creada. Actualiza la vista previa para incluirla en una propuesta.');
    });
  }

  submit() {
    if (this.reason.trim().length<10 || !this.date || !this.canPropose) return;
    const payload=this.kind()==='MAP' ? {
      baseVersion:this.preview()?.version ?? null,
      entries:Object.entries(this.mappings).filter(([,lineId])=>lineId).map(([accountId,lineId])=>({accountId,lineId}))
    } : {...this.goal,currency:this.goal.currency.toUpperCase()};
    this.run(this.http.post(`${this.endpoint}/proposals`,{kind:this.kind(),effectiveOn:this.date,reason:this.reason,payload,
      ...(this.kind()==='GOAL'?{branchId:this.branchId}:{})}),()=>{
        this.reason='';
        this.message.set('Propuesta registrada para revisión independiente.');
        this.load(0);
      });
  }

  decide(version:Version,status:'APPROVED'|'REJECTED') {
    const reason=this.reasons[version.id]?.trim();
    if (!this.canDecide(version) || !reason || reason.length<10) return;
    this.run(this.http.post(`${this.endpoint}/${this.kind()}/${version.id}/decision`,{status,reason}),()=>{
      this.message.set(status==='APPROVED'?'Versión aprobada.':'Propuesta rechazada.');
      this.preview.set(null);
      this.load(0);
      this.updated.emit();
    });
  }

  private run<T>(request:Observable<T>,done:(value:T)=>void) {
    if (this.busy()) return;
    this.busy.set(true);
    this.error.set('');
    this.message.set('');
    request.pipe(takeUntilDestroyed(this.destroy),finalize(()=>this.busy.set(false))).subscribe({
      next:done,error:error=>this.error.set(apiErrorMessage(error,'No se pudo completar la operación.'))
    });
  }
}
