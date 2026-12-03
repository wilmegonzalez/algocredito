import { EconomicGroupLinkComponent } from '../../../shared/components/economic-group-link.component';
import { ComplianceReportDownloadComponent } from '../components/compliance-report-download.component';
import { StatusBadgeComponent } from '../../../shared/ui/status-badge.component';
import { EmptyStateComponent } from '../../../shared/ui/empty-state.component';
import { DatePipe } from '@angular/common';
import { Component, DestroyRef, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { EMPTY, Subject, Subscription, catchError, debounceTime, distinctUntilChanged, finalize } from 'rxjs';
import { ApiClient } from '../../../core/http/api-client';
import { SessionService } from '../../../core/session.service';
import { PageHeaderComponent } from '../../../shared/ui/page-header.component';
import { apiErrorMessage } from '../../../shared/utils/ui-error';
import {
  KYB_ATTENTION, KYB_FLAG_LABELS, KYB_KIND_LABELS, KYB_PEP_LABELS, KYB_RELATIONSHIP_LABELS,
  type KybCounterpart, type KybDossier, type KybFlag, type KybListItem
} from '../domain/kyb.models';

interface ProfileForm {
  nationality: string; residenceCountry: string; pepStatus: string; economicActivity: string; sourceOfFunds: string;
  sourceOfFundsDetail: string; expectedMonthlyBand: string; riskRating: string; dueDiligenceLevel: string;
  relationshipPurpose: string; economicProfile: string; expectedActivity: string; notes: string; nextReviewOn: string;
}

/**
 * K3 · KYB de clientes empresa. Bandeja de seguimiento y expediente que reúne el perfil de debida diligencia,
 * la estructura y los beneficiarios, los poderes, el riesgo y el screening de la empresa y sus contrapartes.
 * Todo se decide en el servidor; esta pantalla no habilita operaciones financieras.
 */
@Component({
  standalone: true,
  imports: [EconomicGroupLinkComponent, ComplianceReportDownloadComponent, EmptyStateComponent, StatusBadgeComponent, DatePipe, FormsModule, RouterLink, PageHeaderComponent],
  templateUrl: './kyb.page.html',
  styleUrls: ['./compliance-workspace.scss', './kyb.page.scss']
})
export class KybPage extends ApiClient {
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly session = inject(SessionService);
  private readonly destroy = inject(DestroyRef);
  private readonly url = `${this.base}/compliance/kyb`;
  private readonly searches = new Subject<string>();
  private readRequest?: Subscription;
  readonly flagLabels = KYB_FLAG_LABELS;
  readonly relationshipLabels = KYB_RELATIONSHIP_LABELS;
  readonly pepLabels = KYB_PEP_LABELS;
  readonly kindLabels = KYB_KIND_LABELS;
  readonly items = signal<KybListItem[]>([]);
  readonly hasMore = signal(false);
  readonly dossier = signal<KybDossier | null>(null);
  readonly loading = signal(true);
  readonly busy = signal(false);
  readonly error = signal('');
  readonly notice = signal('');
  readonly selected = signal<Set<string>>(new Set());
  readonly orderedFlags = computed(() => {
    const flags = this.dossier()?.flags ?? [];
    return [...flags].sort((a, b) => Number(KYB_ATTENTION.has(b)) - Number(KYB_ATTENTION.has(a)));
  });
  page = 1;
  search = '';
  clientId = '';
  profileOpen = false;
  profile: ProfileForm = this.emptyProfile();
  pepFor: KybCounterpart | null = null;
  pep = { observation: 'UNKNOWN', source: '', reason: '' };
  private screeningKey: { payload: string; id: string } | undefined;
  private pepKey: { payload: string; id: string } | undefined;
  private profileKey: string | undefined;

  readonly canEditProfile = this.session.hasPermission('clients.compliance.edit');
  readonly canReviewProfile = this.session.hasPermission('clients.compliance.review');

  constructor() {
    super();
    this.searches.pipe(debounceTime(300), distinctUntilChanged(), takeUntilDestroyed(this.destroy))
      .subscribe(() => { this.page = 1; this.loadList(); });
    this.route.queryParamMap.pipe(takeUntilDestroyed(this.destroy)).subscribe(params => {
      this.clientId = params.get('cliente') ?? '';
      this.dossier.set(null);
      this.selected.set(new Set());
      this.profileOpen = false;
      this.pepFor = null;
      this.notice.set('');
      this.error.set('');
      if (this.clientId) this.loadDossier(); else { this.dossier.set(null); this.loadList(); }
    });
  }

  isAttention(flag: KybFlag) { return KYB_ATTENTION.has(flag); }
  relationshipsOf(item: KybCounterpart) { return item.relationships.map(r => this.relationshipLabels[r] ?? r).join(', '); }
  ownerNames(d: KybDossier) { return d.beneficialOwners.owners.map(o => o.name).join(', '); }
  onSearch(value: string) { this.searches.next(value.trim()); }
  open(clientId: string) { void this.router.navigate([], { queryParams: { cliente: clientId || null } }); }
  more(delta: number) { this.page = Math.max(1, this.page + delta); this.loadList(); }

  loadList() {
    if (this.clientId) return;
    this.readRequest?.unsubscribe();
    this.loading.set(true);
    this.readRequest = this.http.get<{ items: KybListItem[]; hasMore: boolean }>(this.url, { params: { page: this.page, ...(this.search.trim() && { search: this.search.trim() }) } })
      .pipe(catchError((error: unknown) => { this.error.set(apiErrorMessage(error, 'No pudimos consultar los expedientes KYB.')); return EMPTY; }),
        finalize(() => this.loading.set(false)), takeUntilDestroyed(this.destroy))
      .subscribe(result => { this.items.set(result.items); this.hasMore.set(result.hasMore); });
  }

  loadDossier() {
    if (!this.clientId) return;
    this.readRequest?.unsubscribe();
    this.loading.set(true);
    this.readRequest = this.http.get<KybDossier>(`${this.url}/${this.clientId}`)
      .pipe(catchError((error: unknown) => { this.error.set(apiErrorMessage(error, 'No pudimos abrir el expediente KYB.')); return EMPTY; }),
        finalize(() => this.loading.set(false)), takeUntilDestroyed(this.destroy))
      .subscribe(result => { this.dossier.set(result); this.selected.set(new Set()); });
  }

  toggle(key: string) {
    const next = new Set(this.selected());
    if (next.has(key)) next.delete(key); else if (next.size < 25) next.add(key);
    this.selected.set(next);
  }
  selectUnverified() {
    const data = this.dossier();
    if (!data) return;
    const keys = [...(!data.screening ? [`COMPANY:${data.clientId}`] : []),
      ...data.counterparts.filter(c => c.visible && !c.screening).map(c => `${c.kind}:${c.id}`)].slice(0, 25);
    this.selected.set(new Set(keys));
  }

  /** Una referencia por lote: repetir el mismo envío devuelve el resultado anterior. */
  screen() {
    const data = this.dossier();
    if (!data || !this.selected().size || this.busy()) return;
    const subjects = [...this.selected()].map(key => { const [kind, id] = key.split(':'); return { kind, id }; });
    const payload = JSON.stringify(subjects.map(s => `${s.kind}:${s.id}`).sort());
    if (this.screeningKey?.payload !== payload) this.screeningKey = { payload, id: crypto.randomUUID() };
    this.busy.set(true);
    this.http.post<{ ids: string[] }>(`${this.url}/${data.clientId}/screening`, { requestId: this.screeningKey.id, subjects })
      .pipe(finalize(() => this.busy.set(false)), takeUntilDestroyed(this.destroy))
      .subscribe({
        next: result => { this.screeningKey = undefined; this.notice.set(`Verificación registrada para ${result.ids.length} sujeto(s).`); this.loadDossier(); },
        error: (error: unknown) => this.error.set(apiErrorMessage(error, 'No pudimos registrar la verificación.'))
      });
  }

  startPep(item: KybCounterpart) { this.pepFor = item; this.pep = { observation: 'UNKNOWN', source: '', reason: '' }; }
  savePep() {
    const data = this.dossier();
    const target = this.pepFor;
    if (!data || !target || this.busy()) return;
    const body = target.kind === 'CLIENT' ? { clientId: target.id } : { clientId: data.clientId, relatedPersonId: target.id };
    const payload = JSON.stringify({ ...body, ...this.pep });
    if (this.pepKey?.payload !== payload) this.pepKey = { payload, id: crypto.randomUUID() };
    this.busy.set(true);
    this.http.post(`${this.base}/compliance/screening/pep`, { ...body, requestId: this.pepKey.id, observation: this.pep.observation,
      source: this.pep.source.trim(), reason: this.pep.reason.trim() })
      .pipe(finalize(() => this.busy.set(false)), takeUntilDestroyed(this.destroy))
      .subscribe({
        next: () => { this.pepKey = undefined; this.pepFor = null; this.notice.set('Verificación PEP registrada.'); this.loadDossier(); },
        error: (error: unknown) => this.error.set(apiErrorMessage(error, 'No pudimos registrar la verificación PEP.'))
      });
  }

  openProfile() {
    const current = this.dossier()?.kybProfile;
    this.profile = this.emptyProfile();
    if (current) Object.assign(this.profile, { pepStatus: current.pepStatus, riskRating: current.riskRating,
      dueDiligenceLevel: current.dueDiligenceLevel, sourceOfFunds: current.sourceOfFunds, expectedMonthlyBand: current.expectedMonthlyBand });
    this.profile.economicActivity = this.dossier()?.company.economicActivity ?? '';
    this.profile.relationshipPurpose = this.dossier()?.company.relationshipPurpose ?? '';
    this.profileOpen = true;
  }
  saveProfile() {
    const data = this.dossier();
    if (!data || this.busy()) return;
    const text = (value: string) => value.trim() || null;
    const body = { ...this.profile, sourceOfFundsDetail: text(this.profile.sourceOfFundsDetail), relationshipPurpose: text(this.profile.relationshipPurpose),
      economicProfile: text(this.profile.economicProfile), expectedActivity: text(this.profile.expectedActivity), notes: text(this.profile.notes) };
    this.busy.set(true);
    this.http.post(`${this.url}/${data.clientId}/profile`, body)
      .pipe(finalize(() => this.busy.set(false)), takeUntilDestroyed(this.destroy))
      .subscribe({
        next: () => { this.profileOpen = false; this.notice.set('Perfil KYB preparado. Otra persona debe revisarlo.'); this.loadDossier(); },
        error: (error: unknown) => this.error.set(apiErrorMessage(error, 'No pudimos guardar el perfil KYB.'))
      });
  }
  reviewProfile(decision: 'APPROVED' | 'RETURNED', reason: string) {
    const data = this.dossier();
    if (!data?.kybProfile || this.busy() || reason.trim().length < 3) return;
    if (this.profileKey === `${data.kybProfile.id}:${decision}`) return;
    this.profileKey = `${data.kybProfile.id}:${decision}`;
    this.busy.set(true);
    this.http.post(`${this.url}/${data.clientId}/profile/${data.kybProfile.id}/review`, { decision, reason: reason.trim() })
      .pipe(finalize(() => { this.busy.set(false); this.profileKey = undefined; }), takeUntilDestroyed(this.destroy))
      .subscribe({
        next: () => { this.notice.set(decision === 'APPROVED' ? 'Perfil KYB aprobado.' : 'Perfil KYB devuelto.'); this.loadDossier(); },
        error: (error: unknown) => this.error.set(apiErrorMessage(error, 'No pudimos registrar la revisión.'))
      });
  }

  private emptyProfile(): ProfileForm {
    return { nationality: 'DO', residenceCountry: 'DO', pepStatus: 'UNKNOWN', economicActivity: '', sourceOfFunds: 'BUSINESS',
      sourceOfFundsDetail: '', expectedMonthlyBand: 'UP_TO_100K', riskRating: 'MEDIUM', dueDiligenceLevel: 'STANDARD',
      relationshipPurpose: '', economicProfile: '', expectedActivity: '', notes: '', nextReviewOn: '' };
  }
}
