import { clientScopeIsAssigned } from '../../../shared/utils/client-access';
import { DatePipe } from '@angular/common';
import { Component, DestroyRef, inject, input, output, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { finalize, of, switchMap } from 'rxjs';
import { BranchSelectionService } from '../../../core/branch-selection.service';
import { SessionService } from '../../../core/session.service';
import { BrowserFileService } from '../../../shared/services/browser-file.service';
import { apiErrorMessage } from '../../../shared/utils/ui-error';
import { ReportsApiService } from '../data-access/reports-api.service';
import type { RiskEvidence, RiskEvidenceKind, RiskOption } from '../models/report-risk.models';
import { ReportRiskSelectorComponent } from './report-risk-selector.component';

const proposer: Record<RiskEvidenceKind,string> = {
  OWNERSHIP:'accounts.manage',COVERAGE:'accounting.settings.manage',RECOVERY:'collection-goals.manage',REVERSAL:'collection-goals.manage'
};

@Component({
  selector:'app-report-risk-evidence',
  standalone:true,
  imports:[DatePipe,FormsModule,ReportRiskSelectorComponent],
  templateUrl:'./report-risk-evidence.component.html',
  styles:[`
    :host { display:block; margin-block:1rem }
    section, article { padding:1rem }
    form, .fields { display:grid; gap:.75rem }
    .fields { grid-template-columns:repeat(auto-fit,minmax(min(100%,17rem),1fr)) }
    label { display:grid; gap:.25rem }
    .actions { display:flex; flex-wrap:wrap; gap:.5rem; margin-block:.75rem }
    summary { cursor:pointer }
    article { border-block-start:1px solid var(--border,#d5dae2) }
    small { overflow-wrap:anywhere }
  `]
})
export class ReportRiskEvidenceComponent {
  private readonly session = inject(SessionService);
  private readonly branch = inject(BranchSelectionService);
  private readonly destroy = inject(DestroyRef);
  private readonly files = inject(BrowserFileService);
  private readonly api = inject(ReportsApiService);
  readonly section = input.required<'OWNERSHIP'|'COVERAGE'|'RECOVERY'>();
  readonly updated = output<void>();
  readonly opened = signal(false);
  readonly available = signal(false);
  readonly busy = signal(false);
  readonly records = signal<RiskEvidence[]>([]);
  readonly error = signal('');
  readonly notice = signal('');
  readonly titles = { OWNERSHIP:'Titularidad y participaciones', COVERAGE:'Políticas internas de cobertura', RECOVERY:'Imputaciones entre préstamos', REVERSAL:'Reversos de imputación' };
  readonly statuses = { PROPOSED:'Pendiente de revisión',APPROVED:'Aprobada',REJECTED:'Rechazada' };
  reversal = false;
  offset = 0;
  hasMore = false;
  currency = '';
  effectiveOn = '';
  expiresOn = '';
  amount = '';
  bps: number | null = null;
  reason = '';
  selectedAccount: RiskOption | null = null;
  receipt: RiskOption | null = null;
  obligation: RiskOption | null = null;
  workout: RiskOption | null = null;
  allocation: RiskOption | null = null;
  product: RiskOption | null = null;
  participant: RiskOption | null = null;
  participantBps: number | null = null;
  participants: { option: RiskOption; bps: number }[] = [];
  exclusions: RiskOption[] = [];
  relation: 'WORKOUT'|'CHARGE_OFF'|'SUBSTITUTION' = 'WORKOUT';
  reasons: Record<string,string> = {};
  private evidence: File | null = null;
  private uploaded: string | null = null;

  get kind(): RiskEvidenceKind { return this.section()==='RECOVERY' && this.reversal ? 'REVERSAL' : this.section(); }
  get institutional() {
    return this.branch.selected()==='ALL' && this.session.hasPermission('branches.view-all')
      && !clientScopeIsAssigned(this.session.session()?.permissions);
  }

  get canPropose() { return this.session.hasPermission(proposer[this.kind]); }
  get canRead() {
    const scopes = this.kind==='OWNERSHIP' ? ['accounts.view','clients.view'] : this.kind==='COVERAGE'
      ? ['accounts.view','accounting.view','clients.view'] : ['collections.view','payments.view','loans.view'];
    return this.institutional && scopes.every(scope => this.session.hasPermission(scope));
  }

  get totalBps() { return this.participants.reduce((total,item) => total+item.bps,0); }
  get canSubmit() {
    if (!this.effectiveOn || this.currency.length!==3 || this.reason.trim().length<10 || !this.evidence) return false;
    switch (this.kind) {
      case 'OWNERSHIP': return !!this.selectedAccount && this.totalBps===10000;
      case 'COVERAGE': return this.validAmount && this.bps!==null && Number.isInteger(this.bps) && this.bps>=0 && this.bps<=10000;
      case 'RECOVERY': return !!this.receipt && !!this.obligation && (this.relation!=='WORKOUT' || !!this.workout) && this.validAmount;
      case 'REVERSAL': return !!this.allocation;
    }
  }

  private get validAmount() { return /^(0|[1-9][0-9]{0,15})(\.[0-9]{1,2})?$/.test(this.amount) && Number(this.amount)>0; }

  setFile(event: Event) {
    this.evidence = (event.target as HTMLInputElement).files?.item(0) ?? null;
    this.uploaded = null;
  }

  setCurrency(value: RiskOption | null) { if (value?.currency) this.currency = value.currency; }
  setReceipt(value: RiskOption | null) {
    this.receipt = value;
    this.obligation = null;
    this.workout = null;
    this.setCurrency(value);
  }

  addParticipant() {
    if (!this.participant || this.participantBps===null || !Number.isInteger(this.participantBps)
      || this.participantBps<1 || this.totalBps+this.participantBps>10000
      || this.participants.some(item=>item.option.id===this.participant?.id)) return;
    this.participants = [...this.participants,{option:this.participant,bps:this.participantBps}];
    this.participant = null;
    this.participantBps = null;
  }

  removeParticipant(id: string) { this.participants = this.participants.filter(item=>item.option.id!==id); }
  removeExclusion(id: string) { this.exclusions = this.exclusions.filter(item=>item.id!==id); }

  addExclusion() {
    if (this.product && !this.exclusions.some(item=>item.id===this.product?.id)) this.exclusions = [...this.exclusions,this.product];
    this.product = null;
  }

  toggle(event: Event) {
    this.opened.set((event.target as HTMLDetailsElement).open);
    if (this.opened()) this.load(0);
  }

  changeKind(value: boolean) {
    this.reversal = value;
    this.uploaded = null;
    this.notice.set('');
    this.load(0);
  }

  load(offset: number) {
    if (!this.canRead || this.busy()) return;
    this.busy.set(true);
    this.error.set('');
    this.api.riskEvidence(this.kind,offset).pipe(takeUntilDestroyed(this.destroy),finalize(()=>this.busy.set(false))).subscribe({
      next: result => {
        this.available.set(result.available);
        this.records.set(result.items);
        this.hasMore = result.hasMore;
        this.offset = offset;
      },
      error: error => { this.records.set([]); this.error.set(apiErrorMessage(error,'No se pudo consultar la evidencia.')); }
    });
  }

  decisionLength(id: string) { return (this.reasons[id] ?? '').trim().length; }

  canDecide(item: RiskEvidence) {
    return item.status==='PROPOSED' && item.preparedBy!==this.session.session()?.user.id && this.session.hasPermission('accounting.period.manage');
  }

  submit() {
    if (!this.canRead || !this.canPropose || !this.canSubmit || !this.evidence || this.busy()) return;
    const kind = this.kind;
    const common = { kind,currency:this.currency.toUpperCase(),effectiveOn:this.effectiveOn,reason:this.reason.trim() };
    const expiresOn = this.expiresOn || undefined;
    const details = kind==='OWNERSHIP' ? { expiresOn,accountId:this.selectedAccount?.id,
      participants:this.participants.map(item=>({clientId:item.option.id,bps:item.bps})) }
      : kind==='COVERAGE' ? { expiresOn,amount:this.amount,bps:this.bps,excludedProducts:this.exclusions.map(item=>item.id) }
      : kind==='RECOVERY' ? { amount:this.amount,paymentId:this.receipt?.id,originInstallmentId:this.obligation?.id,
        relation:this.relation,workoutId:this.relation==='WORKOUT' ? this.workout?.id : undefined }
        : { reversesId:this.allocation?.id };
    const upload = this.uploaded ? of({id:this.uploaded}) : this.api.riskUpload(kind,this.evidence);
    this.mutate(upload.pipe(switchMap(file => {
      this.uploaded = file.id;
      return this.api.riskPropose({...common,...details,evidenceFileId:file.id});
    })),'Propuesta registrada para revisión independiente.',true);
  }

  decide(item: RiskEvidence,status:'APPROVED'|'REJECTED') {
    const reason = this.reasons[item.id]?.trim() ?? '';
    if (this.canDecide(item) && reason.length>=10) {
      this.mutate(this.api.riskDecision(item,status,reason),status==='APPROVED' ? 'Propuesta aprobada.' : 'Propuesta rechazada.');
    }
  }

  private mutate(request: ReturnType<ReportsApiService['riskPropose']>, message: string, clearEvidence = false) {
    this.busy.set(true);
    this.notice.set('');
    this.error.set('');
    request.pipe(takeUntilDestroyed(this.destroy),finalize(()=>this.busy.set(false))).subscribe({
      next: () => {
        if (clearEvidence) {
          this.reason = '';
          this.evidence = null;
          this.uploaded = null;
        }
        this.notice.set(message);
        this.busy.set(false);
        this.load(0);
        this.updated.emit();
      },
      error: error => this.error.set(apiErrorMessage(error,'No se pudo registrar el cambio.'))
    });
  }

  download(item: RiskEvidence) {
    this.api.riskFile(item).pipe(takeUntilDestroyed(this.destroy)).subscribe({
      next: blob => {
        const extension = blob.type==='application/pdf' ? 'pdf' : blob.type==='image/png' ? 'png' : 'jpg';
        this.files.download(blob,`evidencia-${item.id}.${extension}`);
      },
      error: error => this.error.set(apiErrorMessage(error,'No se pudo descargar la evidencia.'))
    });
  }
}
