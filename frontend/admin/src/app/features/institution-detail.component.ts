import { FriendlyPipe } from '../shared/labels';
import { ChangeDetectionStrategy, Component, OnInit, inject, input, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ApiService } from '../core/api.service';
import { DialogService } from '../core/dialog.service';
import { SessionStore } from '../core/session.store';
import { formatDate, formatDateTime } from '../shared/format';
import { StatusBadgeComponent } from '../shared/ui';

interface Link { id: string; legalName: string; taxId: string; representativeRole: string; status: string; version: number; representationValidUntil: string | null;
  documents: Array<{ id: string; kind?: string; reference?: string; sha256?:string; createdAt?:string; mimeType?:string; byteSize?:number; registered?:boolean }> | null; requestedByName: string; requestedAt: string; reviewedAt: string | null;
  reviewReason: string | null; endedAt: string | null; endReason: string | null; termsVersion: string }
interface View { documentReviewAvailable:boolean; tenantId: string; notice: string; subscriber: { name: string; legalName: string | null; taxId: string | null; entityType: string | null };
  financialOperator: { legalName: string; taxId: string | null; source: string; version: number } | null; items: Link[] }

@Component({
  selector: 'adm-institution-detail',
  imports: [FriendlyPipe, StatusBadgeComponent, FormsModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (error()) { <p class="notice notice-danger" role="alert">{{ error() }}</p> }
    @if (view(); as v) {
      <header class="page-header"><div><h1>{{ v.subscriber.name }}</h1><p>{{ v.notice }}</p></div></header>
      <section class="grid grid-2">
        <div class="card"><h2>Titular de la suscripción</h2><dl class="kv"><dt>Razón social</dt><dd>{{ v.subscriber.legalName ?? '—' }}</dd>
          <dt>Identificación</dt><dd>{{ v.subscriber.taxId ?? '—' }}</dd><dt>Tipo</dt><dd>{{ v.subscriber.entityType | friendly }}</dd></dl></div>
        <div class="card"><h2>Operadora jurídica fijada</h2>
          @if (v.financialOperator; as op) { <dl class="kv"><dt>Entidad</dt><dd>{{ op.legalName }} {{ op.taxId ? '· ' + op.taxId : '' }}</dd><dt>Origen</dt><dd>{{ op.source | friendly }} · v{{ op.version }}</dd></dl>
            <p class="notice notice-warning">Una operadora con historia no se sustituye. Los acreedores históricos no cambian.</p> }
          @else { <p class="muted">Aún no fijada.</p> }</div>
      </section>
      @if(!v.documentReviewAvailable){<p class="notice notice-warning" role="status">El custodio documental no está disponible o es incompatible. La aprobación permanece bloqueada.</p>}
      @for (l of v.items; track l.id) {
        <section class="card"><h2>{{ l.legalName }} · RNC {{ l.taxId }} <adm-status [status]="l.status" /></h2>
          <dl class="kv"><dt>Representante</dt><dd>{{ l.requestedByName }} · {{ l.representativeRole }}</dd><dt>Solicitada</dt><dd>{{ fmt(l.requestedAt) }}</dd>
            <dt>Vigencia de representación</dt><dd>{{ l.representationValidUntil ? date(l.representationValidUntil) : 'Sin vencimiento declarado' }}</dd>
            <dt>Alcance</dt><dd>Términos {{ l.termsVersion }}</dd>
            <dt>Revisión</dt><dd>{{ l.reviewedAt ? fmt(l.reviewedAt) + ' — ' + l.reviewReason : '—' }}</dd>
            @if (l.endedAt) { <dt>Fin</dt><dd>{{ fmt(l.endedAt) }} — {{ l.endReason }}</dd> }
            <dt>Evidencia</dt><dd class="row">@for (d of l.documents ?? []; track d.id) {
              <div class="stack evidence-item"><strong>{{d.kind ? (d.kind | friendly) : 'Documento'}}</strong><span>{{d.reference}}</span><small class="muted">{{d.createdAt ? fmt(d.createdAt) : 'Fecha no disponible'}} · {{d.byteSize ?? '—'}} bytes · {{d.mimeType ?? 'Tipo no disponible'}}</small>
              <small>{{!d.registered ? 'Evidencia no disponible' : failed()[l.id + ':' + d.id] ? 'Evidencia ausente, alterada o no verificable' : downloaded()[l.id + ':' + d.id] ? 'Integridad verificada en la descarga' : 'Pendiente de comprobación'}}</small>
              @if(v.documentReviewAvailable && l.status==='PENDING_REVIEW' && d.registered){<button type="button" class="btn btn-sm" [disabled]="busy()" (click)="download(v.tenantId,l,d.id)">Descargar evidencia</button>}</div> } @empty { — }</dd></dl>
          @if(canDecide && v.documentReviewAvailable && l.status==='PENDING_REVIEW'){
            <form class="stack review-form" (submit)="review($event,v.tenantId,l)">
              <p class="notice">Examina jurídicamente cada documento. La huella comprueba integridad; no demuestra autenticidad ni licencia financiera.</p>
              <label class="field">Observaciones de revisión<textarea [name]="'observations-'+l.id" [(ngModel)]="notes[l.id]" minlength="10" maxlength="500" required></textarea></label>
              <label class="check-field"><input type="checkbox" [name]="'confirmation-'+l.id" [(ngModel)]="confirmed[l.id]">He examinado las evidencias y confirmo mi revisión jurídica.</label>
              <button type="submit" class="btn" [disabled]="busy() || !allDownloaded(l) || !confirmed[l.id] || (notes[l.id]??'').trim().length<10">Registrar revisión documental</button>
              @if(reviews()[l.id]){<p class="notice" role="status">Constancia registrada para esta sesión y versión. La evidencia se comprobará nuevamente al aprobar.</p>}
            </form>
          }
          @if (canDecide) {
            <div class="row" style="margin-top:12px">
              @if (l.status === 'PENDING_REVIEW') {
                @if(v.documentReviewAvailable && reviews()[l.id]){<button type="button" class="btn btn-primary" [disabled]="busy()" (click)="decide(v.tenantId,l,'APPROVE')">Aprobar representación</button>}

                <button type="button" class="btn btn-danger" (click)="decide(v.tenantId, l, 'REJECT')">Rechazar</button>
              }
              @if (l.status === 'APPROVED') { <button type="button" class="btn btn-danger" (click)="decide(v.tenantId, l, 'REVOKE')">Revocar</button> }
            </div>
          }
        </section>
      } @empty { <p class="muted card">La empresa no tiene vinculaciones.</p> }
    } @else if (!error()) { <p class="muted">Cargando…</p> }`,
  styles:[`.evidence-item{min-width:0;padding:12px;border:1px solid var(--border);border-radius:10px;gap:6px;flex:1}.review-form{margin-top:18px}.check-field{white-space:normal}`]
})
export class InstitutionDetailComponent implements OnInit {
  readonly tenantId = input.required<string>();
  private readonly api = inject(ApiService);
  private readonly dialogs = inject(DialogService);
  protected readonly canDecide = inject(SessionStore).can('institutions.decide');
  protected readonly view = signal<View | null>(null);
  protected readonly error = signal<string | null>(null);
  protected readonly fmt = formatDateTime;
  protected readonly date = formatDate;
  protected readonly busy=signal(false);
  protected readonly failed=signal<Record<string,boolean>>({});
  protected readonly downloaded=signal<Record<string,boolean>>({});
  protected readonly reviews=signal<Record<string,string>>({});
  protected notes:Record<string,string>={};
  protected confirmed:Record<string,boolean>={};
  allDownloaded(link:Link){return !!link.documents?.length && link.documents.every(d=>this.downloaded()[link.id+':'+d.id]);}
  async download(tenantId:string,link:Link,documentId:string){
    this.busy.set(true);
    try{const blob=await this.api.postDownload(`/institutions/${tenantId}/links/${link.id}/documents/${documentId}/download`,{expectedVersion:link.version});
      const url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download='evidencia-juridica.'+(blob.type==='application/pdf'?'pdf':blob.type==='image/png'?'png':'jpg');a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
      this.downloaded.update(v=>({...v,[link.id+':'+documentId]:true}));this.failed.update(v=>({...v,[link.id+':'+documentId]:false}));
    }catch(e){this.failed.update(v=>({...v,[link.id+':'+documentId]:true}));this.reviews.update(v=>{const next={...v};delete next[link.id];return next;});this.downloaded.update(v=>({...v,[link.id+':'+documentId]:false}));this.dialogs.notify('error','No se pudo verificar o descargar la evidencia. Actualiza la solicitud y comprueba el servicio.');}finally{this.busy.set(false);}
  }
  async review(event:Event,tenantId:string,link:Link){event.preventDefault();this.busy.set(true);
    try{const result=await this.api.post<{reviewId:string}>(`/institutions/${tenantId}/links/${link.id}/review`,{expectedVersion:link.version,observations:this.notes[link.id].trim(),outcome:'ACCEPTED'});this.reviews.update(v=>({...v,[link.id]:result.reviewId}));}
    catch(e){this.reviews.update(v=>{const next={...v};delete next[link.id];return next;});this.dialogs.notify('error',(e as Error).message);}finally{this.busy.set(false);}
  }
  ngOnInit(): void { void this.load(); }
  async load(): Promise<void> {
    try { this.view.set(await this.api.get<View>(`/institutions/${this.tenantId()}`)); } catch (error) { this.error.set((error as Error).message); }
  }
  async decide(tenantId: string, link: Link, decision: 'APPROVE' | 'REJECT' | 'REVOKE'): Promise<void> {
    const titles = { APPROVE: 'Aprobar representación', REJECT: 'Rechazar representación', REVOKE: 'Revocar representación' };
    const reason = await this.dialogs.askReason({ title: titles[decision], confirmLabel: titles[decision], danger: true,
      message: 'Revisa la evidencia íntegra. Aprobar no habilita Ahorro ni amplía facultades de aprobaciones anteriores; revocar conserva identidad y obligaciones.' });
    if (!reason) return;
    try { await this.api.post(`/institutions/${tenantId}/links/${link.id}/decision`, { decision, expectedVersion: link.version, reason, ...(decision==='APPROVE'?{reviewId:this.reviews()[link.id]}:{}) });
      this.dialogs.notify('success', 'Decisión registrada.'); await this.load(); }
    catch (error) { this.dialogs.notify('error', (error as Error).message); }
  }
}
