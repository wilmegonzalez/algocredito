import { Component, DestroyRef, OnChanges, OnInit, inject, input, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { finalize, type Observable, type Subscription } from 'rxjs';
import { ApiClient } from '../../../core/http/api-client';
import { SessionService } from '../../../core/session.service';
import { apiErrorMessage } from '../../../shared/utils/ui-error';

type Kind = 'CONTRACT' | 'SIGNER' | 'MANDATE';
type Decision = 'APPROVED' | 'REJECTED' | 'REVOKED';

interface Product {
  id: string; name: string; version: number; currency: string; partyTypes: string[]; revision: number;
}
interface Instrument {
  id: string; seriesId: string; revision: number; productVersionId: string; kind: Kind; title: string;
  evidenceId: string; validFrom: string; validUntil: string | null; acts: string[]; maxAmount: string | null;
  currency: string; loanId: string | null; powerId: string | null; status: 'DRAFT' | Decision; preparedByMe: boolean;
  suspended: boolean; authorityCurrent: boolean; signatures: { id: string; powerId: string; evidenceId: string }[];
}
interface Dossier {
  checks: { code: string; ok: boolean; label: string }[];
  powers: { id: string; name: string; signatureMode: string; requiredSignatures: number }[];
  documents: { id: string; title: string }[];
  loans: { id: string; number: string; currency: string }[];
  items: Instrument[]; hasMore: boolean; canPrepare: boolean; canReview: boolean;
}
const newDraft = () => ({
  requestId: crypto.randomUUID(), kind: 'CONTRACT' as Kind, title: '', evidenceId: '', powerId: '', loanId: '',
  validFrom: '', validUntil: '', acts: [] as string[], maxAmount: '', prior: null as Instrument | null,
});

@Component({
  selector: 'app-business-savings',
  imports: [FormsModule, RouterLink],
  templateUrl: './business-savings.component.html',
  styles: [`
    :host { display: block; min-width: 0; }
    .workspace { display: grid; gap: 1rem; padding: clamp(.9rem,2vw,1.4rem); }
    .heading, .actions { display: flex; flex-wrap: wrap; align-items: center; gap: .65rem; }
    .heading { justify-content: space-between; }
    .heading h2, p { margin: 0; }
    .fields { display: grid; gap: .75rem; grid-template-columns: repeat(auto-fit,minmax(min(100%,13rem),1fr)); }
    .fields > label { display: grid; gap: .3rem; min-width: 0; align-content: start; }
    .record { display: grid; gap: .65rem; padding: .8rem 0; border-block-start: 1px solid var(--border); overflow-wrap: anywhere; }
    .checks { padding-inline-start: 1.2rem; display: grid; gap: .35rem; }
    fieldset { min-width: 0; }
    label.choice { display: flex; align-items: start; gap: .45rem; }
  `]
})
export class BusinessSavingsComponent extends ApiClient implements OnChanges, OnInit {
  private readonly destroy = inject(DestroyRef);
  private readonly session = inject(SessionService);
  readonly clientId = input('');
  readonly readOnly = input(false);
  readonly products = signal<Product[]>([]);
  readonly dossier = signal<Dossier | null>(null);
  readonly busy = signal(false);
  readonly loading = signal(false);
  readonly error = signal('');
  readonly notice = signal('');
  readonly kinds: Record<Kind, string> = { CONTRACT: 'Contrato', SIGNER: 'Firmante autorizado', MANDATE: 'Mandato de débito' };
  readonly acts = [
    { code: 'ACCOUNT_OPEN', label: 'Apertura' }, { code: 'ACCOUNT_WITHDRAW', label: 'Retiro' },
    { code: 'ACCOUNT_TRANSFER', label: 'Transferencia interna' }, { code: 'AUTODEBIT_AUTHORIZE', label: 'Mandato de débito' },
    { code: 'ACCOUNT_CLOSE', label: 'Cierre y devolución de fondos' }
  ];
  readonly statuses = { DRAFT: 'Borrador', APPROVED: 'Revisado', REJECTED: 'Devuelto', REVOKED: 'Revocado' };
  productVersionId = '';
  eligibility = { person: true, company: false, reason: '' };
  draft = newDraft();
  edit = false;
  capture: { item: Instrument; powerId: string; evidenceId: string } | null = null;
  review: { item: Instrument; action: Decision; reason: string } | null = null;
  page = 1;
  private loadRequest?: Subscription;
  private productRequest?: Subscription;

  get root() { return `${this.base}/clients/${this.clientId()}/business-savings`; }
  get productApi() { return `${this.base}/accounts/business-savings/products`; }
  get selected() { return this.products().find(item => item.id === this.productVersionId); }
  get canConfigure() { return this.session.hasPermission('accounts.products.manage'); }

  ngOnInit() { this.fetchProducts(); }

  ngOnChanges() {
    this.loadRequest?.unsubscribe();
    this.dossier.set(null);
    this.changeProduct();
  }

  private fetchProducts() {
    this.productRequest?.unsubscribe();
    this.productRequest = this.http.get<{ items: Product[] }>(this.productApi).pipe(takeUntilDestroyed(this.destroy)).subscribe({
      next: result => { this.products.set(result.items); this.syncEligibility(); },
      error: err => this.error.set(apiErrorMessage(err, 'No pudimos consultar los productos.'))
    });
  }

  changeProduct() {
    this.syncEligibility();
    this.page = 1;
    this.edit = false;
    this.capture = null;
    this.review = null;
    this.load();
  }

  load() {
    if (!this.clientId()) return;
    this.loadRequest?.unsubscribe();
    this.loading.set(true);
    this.loadRequest = this.http.get<Dossier>(this.root, {
      params: { page: this.page, ...(this.productVersionId ? { productVersionId: this.productVersionId } : {}) }
    }).pipe(takeUntilDestroyed(this.destroy), finalize(() => this.loading.set(false))).subscribe({
      next: result => this.dossier.set(result),
      error: err => { this.dossier.set(null); this.error.set(apiErrorMessage(err, 'No pudimos consultar el expediente.')); }
    });
  }

  documentTitle(dossier: Dossier, id: string) {
    return dossier.documents.find(document => document.id === id)?.title;
  }

  actLabels(codes: string[]) {
    return this.acts.filter(act => codes.includes(act.code)).map(act => act.label).join(', ');
  }

  signatureMode(dossier: Dossier, id: string | null) {
    const power = dossier.powers.find(item => item.id === id);
    if (!power) return 'Poder sin vigencia comprobada';
    return power.signatureMode === 'JOINT' ? `Mancomunada · ${power.requiredSignatures} firmas` : 'Firma individual';
  }

  private syncEligibility() {
    this.eligibility = { person: this.selected?.partyTypes.includes('PERSON') ?? true,
      company: this.selected?.partyTypes.includes('COMPANY') ?? false, reason: '' };
  }

  saveEligibility() {
    const product = this.selected;
    if (!product) return;
    const partyTypes = [...(this.eligibility.person ? ['PERSON'] : []), ...(this.eligibility.company ? ['COMPANY'] : [])];
    this.save(this.http.put(this.productApi + '/' + product.id, {
      partyTypes, reason: this.eligibility.reason, expectedRevision: product.revision
    }), 'Elegibilidad guardada para esta versión.', () => this.fetchProducts());
  }

  start(prior?: Instrument) {
    this.draft = prior ? { ...newDraft(), ...prior, validUntil: prior.validUntil ?? '', maxAmount: prior.maxAmount ?? '',
      powerId: prior.powerId ?? '', loanId: prior.loanId ?? '', prior } : newDraft();
    this.edit = true;
  }

  toggleAct(code: string, checked: boolean) {
    this.draft.acts = checked ? [...this.draft.acts, code] : this.draft.acts.filter(act => act !== code);
  }

  saveDraft() {
    const d = this.draft;
    const id = d.requestId;
    this.save(this.http.post(this.root + '/instruments', {
      id, seriesId: d.prior?.seriesId ?? id, expectedRevision: d.prior?.revision ?? 0,
      productVersionId: d.prior?.productVersionId ?? this.productVersionId, kind: d.kind,
      title: d.title, evidenceId: d.evidenceId, validFrom: d.validFrom, validUntil: d.validUntil || null,
      powerId: d.kind === 'SIGNER' ? d.powerId || null : null, loanId: d.kind === 'MANDATE' ? d.loanId || null : null,
      acts: d.kind === 'SIGNER' ? d.acts : d.kind === 'MANDATE' ? ['AUTODEBIT_AUTHORIZE'] : [],
      maxAmount: d.kind === 'CONTRACT' ? null : d.maxAmount || null
    }), 'Versión de expediente guardada.', () => { this.edit = false; this.page = 1; this.load(); });
  }

  saveSignature() {
    const capture = this.capture;
    if (!capture) return;
    this.save(this.http.post(this.root + '/instruments/' + capture.item.id + '/signatures', {
      powerId: capture.powerId, evidenceId: capture.evidenceId
    }), 'Evidencia de firma registrada.', () => { this.capture = null; this.load(); });
  }

  saveReview() {
    const review = this.review;
    if (!review) return;
    this.save(this.http.post(this.root + '/instruments/' + review.item.id + '/review', {
      action: review.action, reason: review.reason
    }), 'Decisión registrada en el expediente.', () => { this.review = null; this.load(); });
  }

  private save(request: Observable<unknown>, message: string, done: () => void) {
    if (this.busy() || this.readOnly()) return;
    const clientId = this.clientId();
    this.busy.set(true);
    this.error.set('');
    this.notice.set('');
    request.pipe(takeUntilDestroyed(this.destroy), finalize(() => this.busy.set(false))).subscribe({
      next: () => { if (clientId === this.clientId()) { this.notice.set(message); done(); } },
      error: err => { if (clientId === this.clientId()) this.error.set(apiErrorMessage(err, 'No pudimos guardar el cambio.')); }
    });
  }
}
