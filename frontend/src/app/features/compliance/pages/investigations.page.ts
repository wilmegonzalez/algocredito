import { ComplianceReportDownloadComponent } from '../components/compliance-report-download.component';
import { StatusBadgeComponent } from '../../../shared/ui/status-badge.component';
import { EmptyStateComponent } from '../../../shared/ui/empty-state.component';
import { ComplianceTabsComponent } from '../components/compliance-tabs.component';
import { DatePipe, JsonPipe } from '@angular/common';
import { Component, DestroyRef, computed, effect, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { EMPTY, Subject, catchError, finalize, forkJoin, switchMap } from 'rxjs';
import { BranchSelectionService } from '../../../core/branch-selection.service';
import { ApiClient } from '../../../core/http/api-client';
import { SessionService } from '../../../core/session.service';
import { PageHeaderComponent } from '../../../shared/ui/page-header.component';
import { apiErrorMessage } from '../../../shared/utils/ui-error';
import { ComplianceEvidenceComponent } from '../components/compliance-evidence.component';

interface Source { source: 'SCREENING' | 'AML'; sourceId: string; candidate: number }
interface Alert extends Source {
  detectedAt: string; label: string; subjectName: string | null; sourceDecision: string | null;
  severity: string | null; severityLabel: string | null; assigneeId: string | null; assigneeName: string | null; investigationId: string | null; revision: number;
}
interface Investigation {
  id: string; title: string; subjectName: string | null; status: string; dueOn: string | null;
  assigneeId: string | null; assigneeName: string | null; revision: number;
  pendingId: string | null; pendingDecision: string | null; pendingReason: string | null; proposerId: string | null;
}
interface Timeline { id: string; action: string; actorName: string; reason: string; createdAt: string; policyVersionId: string | null }
interface Page<T> { items: T[]; next: string | null }
interface Overview {
  actorId: string; officers: { id: string; name: string }[]; canManage: boolean; canDecide: boolean;
  policy: { id: string; actions: string[]; severities: Record<string,string>; allowDeadline: boolean } | null;
}
interface SourceDetail {
  coverage?: unknown; candidate?: unknown; policyVersionId?: string; incomplete?: boolean;
  operationalDate?: string; code?: string; version?: number; currency?: string; measurements?: unknown; total?: number;
  operations?: { key?: string; kind?: string; id?: string; amount?: string; day?: string; branchId?: string }[];
}

@Component({
  standalone: true,
  imports: [ComplianceReportDownloadComponent, EmptyStateComponent, StatusBadgeComponent, DatePipe, JsonPipe, FormsModule, PageHeaderComponent, ComplianceTabsComponent, ComplianceEvidenceComponent],
  templateUrl: './investigations.page.html',
  styleUrls: ['./compliance-workspace.scss', './investigations.page.scss']
})
export class InvestigationsPage extends ApiClient {
  private readonly life = inject(DestroyRef);
  private readonly session = inject(SessionService);
  private readonly branch = inject(BranchSelectionService);
  private readonly identity = computed(() => {
    const session = this.session.session();
    return [session?.organization.id,session?.membershipId,session?.currentSessionId,this.branch.selected()].join(':');
  });
  private readonly endpoint = `${this.base}/compliance/investigations`;
  private readonly listing = new Subject<void>();
  private readonly contextual = new Subject<void>();
  private readonly evidenceSource = new Subject<{ ref: Source; offset: number } | null>();
  private readonly eligible = new Subject<Alert | null>();
  private generation = 0;

  readonly overview = signal<Overview | null>(null);
  readonly queue = signal<Page<Alert> | null>(null);
  readonly cases = signal<Page<Investigation> | null>(null);
  readonly detail = signal<Investigation | null>(null);
  readonly history = signal<Page<Timeline> | null>(null);
  readonly linked = signal<Page<Alert> | null>(null);
  readonly sourceInfo = signal<SourceDetail | null>(null);
  readonly related = signal<Investigation[]>([]);
  readonly loading = signal(false);
  readonly detailLoading = signal(false);
  readonly sourceLoading = signal(false);
  readonly busy = signal(false);
  readonly error = signal('');
  readonly success = signal('');
  readonly labels: Record<string,string> = {
    INVESTIGATING:'En investigación', ESCALATED:'Escalado', DISMISSED:'Descartado', CLOSED:'Cerrado',
    PENDING:'Pendiente', REFERRED:'Referido en el origen', LINKED:'En expediente', FALSE_POSITIVE:'Falso positivo en el origen',
    SCREENING:'Screening', AML:'Monitoreo AML',
    OPEN:'Apertura', NOTE:'Nota', ASSIGN:'Asignación', DEADLINE:'Plazo', TRIAGE:'Gestión de alerta',
    PROPOSE:'Decisión propuesta', CONFIRM:'Decisión confirmada', DECLINE:'Propuesta rechazada', WITHDRAW:'Propuesta retirada',
    EVIDENCE:'Evidencia adjuntada', EVIDENCE_READ:'Acceso a evidencia',
    ESCALATE:'Escalar', DISMISS:'Descartar', CLOSE:'Cerrar', REOPEN:'Reabrir'
  };

  tab: 'alerts' | 'cases' = 'alerts';
  filters = { source:'', state:'', severity:'', status:'', assigneeId:'' };
  selectedId: string | null = null;
  sourceRef: Source | null = null;
  sourceOffset = 0;
  historyBefore: string | null = null;
  linkedBefore: string | null = null;
  editing: Alert | null = null;
  editMode = 'triage';
  form = { reason:'', severity:'', assigneeId:'', investigationId:'', title:'', internalUserId:'' };
  action = '';
  eventForm = { reason:'', assigneeId:'', dueOn:'', decision:'' };
  private before: string | null = null;
  queueFileScope: Record<string, unknown> = {};
  private readonly stack: (string | null)[] = [];
  private requestId = crypto.randomUUID();
  private caseRequestId = crypto.randomUUID();

  constructor() {
    super();
    this.listing.pipe(switchMap(() => {
      this.loading.set(true);
      const filters = this.tab === 'alerts'
        ? { source:this.filters.source,state:this.filters.state,severity:this.filters.severity }
        : { status:this.filters.status };
      const params = this.optionalParams({ ...filters,assigneeId:this.filters.assigneeId,before:this.before });
      this.queueFileScope = { section: this.tab, ...Object.fromEntries(params.keys().map(key => [key, params.get(key)])) };
      const request = this.tab === 'alerts'
        ? this.http.get<Page<Alert>>(`${this.endpoint}/alerts`,{params})
        : this.http.get<Page<Investigation>>(`${this.endpoint}/cases`,{params});
      return forkJoin({ overview:this.http.get<Overview>(this.endpoint), page:request }).pipe(
        catchError(error => this.failed(error,'No pudimos cargar alertas e investigaciones.')),
        finalize(() => this.loading.set(false))
      );
    }), takeUntilDestroyed(this.life)).subscribe(result => {
      this.overview.set(result.overview);
      if (this.tab === 'alerts') this.queue.set(result.page as Page<Alert>);
      else this.cases.set(result.page as Page<Investigation>);
    });

    this.contextual.pipe(switchMap(() => {
      if (!this.selectedId) return EMPTY;
      this.detailLoading.set(true);
      const id = this.selectedId;
      return forkJoin({
        detail:this.http.get<Investigation>(`${this.endpoint}/cases/${id}`),
        history:this.http.get<Page<Timeline>>(`${this.endpoint}/cases/${id}/history`,{ params:this.optionalParams({before:this.historyBefore}) }),
        linked:this.http.get<Page<Alert>>(`${this.endpoint}/alerts`,{ params:this.optionalParams({investigationId:id,before:this.linkedBefore}) })
      }).pipe(catchError(error => this.failed(error,'No pudimos consultar el expediente.')),finalize(() => this.detailLoading.set(false)));
    }), takeUntilDestroyed(this.life)).subscribe(result => {
      this.detail.set(result.detail);
      this.history.set(result.history);
      this.linked.set(result.linked);
    });

    this.evidenceSource.pipe(switchMap(request => {
      if (!request) return EMPTY;
      const {ref,offset} = request;
      this.sourceLoading.set(true);
      return this.http.get<SourceDetail>(`${this.endpoint}/sources/${ref.source}/${ref.sourceId}/${ref.candidate}`,{params:{offset}}).pipe(
        catchError(error => this.failed(error,'No pudimos consultar el hallazgo original.')),finalize(() => this.sourceLoading.set(false)));
    }), takeUntilDestroyed(this.life)).subscribe(result => { if (this.sourceRef) this.sourceInfo.set(result); });

    this.eligible.pipe(switchMap(alert => {
      if (!alert) return EMPTY;
      const params = this.optionalParams({source:alert.source,sourceId:alert.sourceId,candidate:alert.candidate,status:'INVESTIGATING'});
      return this.http.get<Page<Investigation>>(`${this.endpoint}/cases`,{params}).pipe(
        catchError(error => this.failed(error,'No pudimos consultar expedientes relacionados.')));
    }), takeUntilDestroyed(this.life)).subscribe(result => this.related.set(result.items));
    effect(() => {
      // The session signal also changes the active tenant and branch context.
      this.identity();
      this.generation++;
      this.overview.set(null);
      this.closeCase();
      this.closeSource();
      this.cancelTriage();
      this.error.set('');
      this.success.set('');
      this.filters = { source:'', state:'', severity:'', status:'', assigneeId:'' };
      this.applyFilters();
    });
  }

  severityLabel(code: string | null): string {
    return code ? this.overview()?.policy?.severities[code] ?? code : 'Sin clasificar';
  }
  severityCodes(): string[] { return Object.keys(this.overview()?.policy?.severities ?? {}); }
  canGoBack(): boolean { return this.stack.length > 0; }
  availableDecisions(current: Investigation): string[] {
    return (this.overview()?.policy?.actions ?? []).filter(action => {
      if (current.status === 'CLOSED' || current.status === 'DISMISSED') return action === 'REOPEN';
      if (current.status === 'ESCALATED') return action === 'CLOSE' || action === 'DISMISS';
      return action !== 'REOPEN';
    });
  }
  alertState(alert: Alert): string {
    if (alert.sourceDecision === 'FALSE_POSITIVE') return 'FALSE_POSITIVE';
    if (alert.investigationId) return 'LINKED';
    return alert.sourceDecision ? 'REFERRED' : 'PENDING';
  }
  selectTab(tab: 'alerts' | 'cases'): void {
    if (this.busy() || this.editing) return;
    this.tab = tab;
    this.closeCase();
    this.applyFilters();
  }
  applyFilters(): void {
    this.before = null;
    this.stack.length = 0;
    this.refresh();
  }
  movePage(next: string | null, backwards = false): void {
    if (backwards) this.before = this.stack.pop() ?? null;
    else if (next) { this.stack.push(this.before); this.before = next; }
    this.refresh();
  }
  refresh(): void {
    this.queue.set(null);
    this.cases.set(null);
    this.error.set('');
    this.listing.next();
  }
  showCase(id: string): void {
    this.selectedId = id;
    this.detail.set(null);
    this.eventForm = { reason:'',assigneeId:'',dueOn:'',decision:'' };
    this.action = '';
    this.historyBefore = null;
    this.linkedBefore = null;
    this.closeSource();
    this.contextual.next();
  }
  closeCase(): void {
    this.selectedId = null;
    this.detail.set(null);
    this.history.set(null);
    this.linked.set(null);
    this.contextual.next();
  }
  investigationFileScope(investigationId: string) {
    return { investigationId, before: this.historyBefore ?? undefined, alertBefore: this.linkedBefore ?? undefined };
  }

  pageDetail(field: 'historyBefore' | 'linkedBefore', before: string | null): void {
    this[field] = before;
    this.contextual.next();
  }
  showSource(ref: Source, offset = 0): void {
    this.sourceRef = ref;
    this.sourceOffset = offset;
    this.sourceInfo.set(null);
    this.evidenceSource.next({ref,offset});
  }
  closeSource(): void {
    this.sourceRef = null;
    this.sourceInfo.set(null);
    this.evidenceSource.next(null);
  }
  startTriage(alert: Alert): void {
    this.editing = alert;
    this.editMode = 'triage';
    this.requestId = crypto.randomUUID();
    this.form = {
      reason:'',title:'',internalUserId:'',severity:alert.severity??'',assigneeId:alert.assigneeId??'',investigationId:alert.investigationId??''
    };
    this.related.set([]);
    if (!alert.investigationId) this.eligible.next(alert);
  }
  cancelTriage(): void {
    this.editing = null;
    this.related.set([]);
    this.eligible.next(null);
  }
  saveTriage(): void {
    const alert = this.editing;
    if (!alert) return;
    const common = {
      id:this.requestId,source:alert.source,sourceId:alert.sourceId,candidate:alert.candidate,revision:alert.revision,
      assigneeId:this.form.assigneeId||null,severity:this.form.severity||null,reason:this.form.reason
    };
    if (this.editMode === 'new') {
      this.save<{ id:string }>('cases',{...common,title:this.form.title,internalUserId:this.form.internalUserId||null}, result => {
        this.cancelTriage();
        this.showCase(result.id);
      });
    } else {
      this.save('alerts',{...common,investigationId:this.form.investigationId||null},() => this.cancelTriage());
    }
  }
  saveEvent(current: Investigation): void {
    const proposalId = current.pendingId;
    const action = this.action;
    const payload = action === 'ASSIGN' ? { assigneeId:this.eventForm.assigneeId||null }
      : action === 'DEADLINE' ? { dueOn:this.eventForm.dueOn||null }
      : action === 'PROPOSE' ? { decision:this.eventForm.decision }
      : action === 'NOTE' ? {} : { proposalId };
    this.save(`cases/${current.id}/history`,{
      ...payload,id:this.caseRequestId,revision:current.revision,action,reason:this.eventForm.reason
    },() => {
      this.caseRequestId = crypto.randomUUID();
      this.showCase(current.id);
    });
  }

  private save<T>(path: string, body: unknown, after: (value: T) => void): void {
    if (this.busy()) return;
    const generation = this.generation;
    this.busy.set(true);
    this.error.set('');
    this.success.set('');
    this.http.post<T>(`${this.endpoint}/${path}`,body).pipe(
      takeUntilDestroyed(this.life), finalize(() => this.busy.set(false))
    ).subscribe({
      next: result => {
        if (generation !== this.generation) return;
        this.success.set('Cambios guardados.');
        after(result);
        this.refresh();
      },
      error: error => { if (generation === this.generation) this.failed(error,'No pudimos guardar el cambio.'); }
    });
  }
  private failed(error: unknown, fallback: string) {
    this.error.set(apiErrorMessage(error,fallback));
    return EMPTY;
  }
}
