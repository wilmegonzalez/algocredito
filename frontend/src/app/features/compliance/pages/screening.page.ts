import { ComplianceReportDownloadComponent } from '../components/compliance-report-download.component';
import { StatusBadgeComponent } from '../../../shared/ui/status-badge.component';
import { EmptyStateComponent } from '../../../shared/ui/empty-state.component';
import { ComplianceTabsComponent } from '../components/compliance-tabs.component';
import { DatePipe } from '@angular/common';
import { Component, DestroyRef, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { EMPTY, Subject, catchError, debounceTime, distinctUntilChanged, finalize, switchMap } from 'rxjs';
import { ApiClient } from '../../../core/http/api-client';
import { SessionService } from '../../../core/session.service';
import { ClientNamePipe } from '../../../shared/format/client-name';
import { BrowserFileService } from '../../../shared/services/browser-file.service';
import { PageHeaderComponent } from '../../../shared/ui/page-header.component';
import { apiErrorMessage } from '../../../shared/utils/ui-error';

interface Client { id:string; firstName:string; lastName:string }
interface Coverage {source:string; status:string; version:string|null; checkedAt:string|null}
interface Review {index:number; decision:string; reason:string}
interface Check {
  id:string; clientId:string; name:string; subjectKind?:'CLIENT'|'RELATED_PERSON'|'RELATED_ENTITY'; anchorName?:string|null; actorId:string; createdAt:string; incomplete:boolean; coverage:Coverage[];
  candidates:{source:string; name:string; reference:string; signals:string[]}[]; reviews:Review[];
}
interface Dashboard {
  coverage:Coverage[]; items:Check[]; next:string|null; actorId:string; canReviewPep:boolean; pepStatus:string|null; nextPep:string|null;
  pep:{id:string; observation:string; source:string; reason:string; createdAt:string; documentId:string|null; actorId:string; decision:string|null; reviewReason:string|null}[];
}

@Component({
  standalone: true,
  imports: [ComplianceReportDownloadComponent, StatusBadgeComponent, EmptyStateComponent, DatePipe, FormsModule, RouterLink, PageHeaderComponent, ComplianceTabsComponent, ClientNamePipe],
  templateUrl: './screening.page.html',
  styleUrls: ['./compliance-workspace.scss', './screening.page.scss']
})
export class ScreeningPage extends ApiClient {
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly files = inject(BrowserFileService);
  private readonly session = inject(SessionService);
  private readonly destroy = inject(DestroyRef);
  private readonly url = `${this.base}/compliance/screening`;
  private readonly query = new Subject<string>();
  private readonly requests = new Subject<{before?:string; pepBefore?:string}>();
  readonly dashboard = signal<Dashboard | null>(null);
  readonly searchResults = signal<Client[]>([]);
  readonly selected = signal<Client[]>([]);
  readonly loading = signal(true);
  readonly searching = signal(false);
  readonly documents = signal<{id:string; documentType:string; side:string; version:number}[]>([]);
  readonly busy = signal(false);
  readonly error = signal('');
  readonly searchError = signal('');
  readonly notice = signal('');
  readonly sourceLabels: Record<string,string> = {
    READY:'Actualizada', STALE:'Desactualizada', UNAVAILABLE:'No disponible', DISABLED:'Sin configurar', LICENSE_PENDING:'Licencia pendiente'
  };
  readonly signalLabels:Record<string,string> = {
    EXACT_NAME:'Nombre exacto', TRANSLITERATION:'Transliteración', SIMILAR_NAME:'Nombre similar',
    DOCUMENT:'Documento coincidente', NATIONALITY:'Nacionalidad coincidente', DOB:'Fecha de nacimiento coincidente'
  };
  readonly pepLabels: Record<string,string> = { PEP:'PEP', PEP_RELATED:'Vinculado a PEP', NOT_PEP:'Sin indicios PEP', UNKNOWN:'Sin confirmar' };
  tab: 'history' | 'pending' | 'pep' | 'sources' = 'history';
  clientId = '';
  search = '';
  historyPage = false;
  pepHistoryPage = false;
  birthDate = '';
  decision: {check:Check; index:number; value:'FALSE_POSITIVE'|'REFER_FOR_INVESTIGATION'; reason:string} | null = null;
  pepReview: {id:string; decision:'APPROVED'|'RETURNED'; reason:string} | null = null;
  pep = {observation:'UNKNOWN', source:'', reason:'', documentId:''};
  private repeatCheck: {payload:string; id:string} | undefined;
  private repeatPep: {payload:string; id:string} | undefined;

  get canExportCoverage(): boolean {
    return this.session.hasRolePermission('reports.export');
  }

  downloadCoverage(format: 'pdf' | 'xlsx' | 'csv'): void {
    if (!this.canExportCoverage || !this.dashboard() || this.loading()) return;
    const sessionId = this.session.session()?.currentSessionId;
    this.http.get(`${this.url}/coverage/export`, { params: { format }, responseType: 'blob' })
      .pipe(takeUntilDestroyed(this.destroy)).subscribe({
        next: blob => {
          if (sessionId === this.session.session()?.currentSessionId) this.files.download(blob, `cobertura-screening.${format}`);
        },
        error: (error: unknown) => this.error.set(apiErrorMessage(error, 'No se pudo exportar la cobertura.'))
      });
  }

  constructor() {
    super();
    this.requests.pipe(switchMap(({before,pepBefore}) => {
      this.loading.set(true);
      const params = { ...(this.clientId && {clientId:this.clientId}), ...(before && {before}), ...(pepBefore && {pepBefore}),
        ...(this.tab === 'pending' && {pending:'true'}) };
      return this.http.get<Dashboard>(this.url,{params}).pipe(catchError((error: unknown) => {
        this.error.set(apiErrorMessage(error,'No pudimos consultar el historial de verificaciones.'));
        return EMPTY;
      }), finalize(() => this.loading.set(false)));
    }), takeUntilDestroyed(this.destroy)).subscribe(result => this.dashboard.set(result));
    this.route.queryParamMap.pipe(switchMap(params => {
      const id = params.get('clientId');
      this.documents.set([]);
      if (!id || !this.session.hasPermission('clients.documents.view')) return EMPTY;
      return this.http.get<{id:string; documentType:string; side:string; version:number}[]>(`${this.base}/clients/${encodeURIComponent(id)}/documents`,
        {params:{includeHistory:false}}).pipe(catchError(() => EMPTY));
    }),takeUntilDestroyed(this.destroy)).subscribe(items => this.documents.set(items));
    this.route.queryParamMap.pipe(takeUntilDestroyed(this.destroy)).subscribe(params => {
      this.clientId = params.get('clientId') ?? '';
      this.selected.set([]);
      this.birthDate = '';
      this.decision = null;
      this.pepReview = null;
      this.pep = {observation:'UNKNOWN',source:'',reason:'',documentId:''};
      this.load();
    });
    this.query.pipe(debounceTime(250),distinctUntilChanged(),switchMap(value => {
      this.searchError.set('');
      this.searchResults.set([]);
      if (value.length<2) return EMPTY;
      this.searching.set(true);
      return this.http.get<{items:Client[]}>(`${this.base}/clients`, {params:{search:value, includeArchived:false, page:1, limit:12}}).pipe(catchError((error: unknown) => {
        this.searchError.set(apiErrorMessage(error,'No pudimos buscar clientes.'));
        return EMPTY;
      }),finalize(() => this.searching.set(false)));
    }),takeUntilDestroyed(this.destroy)).subscribe(page => this.searchResults.set(page.items));
  }

  get canRun() {return this.session.hasPermission('compliance.screening.run');}
  get canReview() {return this.session.hasPermission('compliance.screening.review');}
  get canPep() {return this.session.hasPermission('compliance.pep.manage');}

  screeningFileScope: Record<string, unknown> = {};

  load(before?:string, pepBefore?:string) {
    this.historyPage = Boolean(before);
    this.pepHistoryPage = Boolean(pepBefore);
    this.error.set('');
    this.dashboard.set(null);
    this.screeningFileScope = { clientId: this.clientId, before, pepBefore, pending: this.tab === 'pending' ? 'true' : undefined };
    this.requests.next({before,pepBefore});
  }
  switchTab(tab: typeof this.tab) {
    this.tab=tab;
    this.decision=null;
    this.pepReview=null;
    this.load();
  }
  searchClients(value:string) {this.query.next(value.trim());}
  add(client:Client) {
    if (this.selected().length<25 && !this.selected().some(item=>item.id===client.id)) this.selected.update(items=>[...items,client]);
  }
  isSelected(id:string) { return this.selected().some(item=>item.id===id); }
  remove(id:string) {this.selected.update(items=>items.filter(item=>item.id!==id));}
  showClient(id:string) {void this.router.navigate([], {relativeTo:this.route,queryParams:{clientId:id||null}});}
  reviewOf(check:Check,index:number) {return check.reviews.find(item=>item.index===index);}
  startReview(check:Check,index:number) {this.decision={check,index,value:'FALSE_POSITIVE',reason:''};}

  run() {
    const ids=this.clientId ? [this.clientId] : this.selected().map(item=>item.id);
    if (!ids.length || this.busy()) return;
    const body={clientIds:ids, ...(ids.length===1 && this.birthDate && {birthDate:this.birthDate})};
    const payload=JSON.stringify(body);
    if(this.repeatCheck?.payload!==payload) this.repeatCheck={payload,id:crypto.randomUUID()};
    this.write('/checks',{...body,requestId:this.repeatCheck.id},'Verificación registrada. Consulta el resultado en el historial.',()=>{
      this.repeatCheck=undefined;
      this.selected.set([]);
      this.birthDate='';
      this.tab='history';
    });
  }
  saveReview() {
    const decision=this.decision;
    if (!decision || decision.reason.trim().length<10) return;
    this.write(`/checks/${decision.check.id}/review`,{index:decision.index,decision:decision.value,reason:decision.reason},
      'Revisión registrada.',()=>this.decision=null);
  }
  savePep() {
    if (!this.clientId || this.pep.reason.trim().length<10 || this.pep.source.trim().length<3) return;
    const body={clientId:this.clientId, observation:this.pep.observation,source:this.pep.source,reason:this.pep.reason,
      ...(this.pep.documentId.trim() && {documentId:this.pep.documentId.trim()})};
    const payload=JSON.stringify(body);
    if (this.repeatPep?.payload!==payload) this.repeatPep={payload,id:crypto.randomUUID()};
    this.write('/pep',{...body,requestId:this.repeatPep.id},'Verificación PEP registrada.',()=>{
      this.repeatPep=undefined; this.pep={observation:'UNKNOWN',source:'',reason:'',documentId:''};
    });
  }

  reviewPep() {
    const item=this.pepReview;
    if(!item || item.reason.trim().length<10) return;
    this.write(`/pep/${item.id}/review`,{decision:item.decision,reason:item.reason},'Decisión de alta gerencia registrada.',()=>this.pepReview=null);
  }

  private write(path:string,body:object,message:string,done:()=>void) {
    if (this.busy()) return;
    this.busy.set(true);
    this.error.set('');
    this.notice.set('');
    this.http.post(this.url+path,body).pipe(finalize(()=>this.busy.set(false)),takeUntilDestroyed(this.destroy)).subscribe({
      next:()=>{done(); this.notice.set(message); this.load();},
      error:(error:unknown)=>this.error.set(apiErrorMessage(error,'No pudimos guardar la operación.'))
    });
  }
}
