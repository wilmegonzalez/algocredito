import { DatePipe } from '@angular/common';
import { Component, DestroyRef, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { clientDisplayName, ClientNamePipe } from '../../../shared/format/client-name';
import { PageHeaderComponent } from '../../../shared/ui/page-header.component';
import { apiErrorMessage } from '../../../shared/utils/ui-error';
import { EconomicGroupLinkComponent } from '../../../shared/components/economic-group-link.component';
import { CustomersApiService } from '../data-access/customers-api.service';
import {
  EconomicGroupsApiService, RELATIONSHIPS, type GroupEvidence, type GroupMember, type GroupProposal,
  type GroupVersion, type GroupRelationship, type RelationshipKind
} from '../data-access/economic-groups-api.service';
import type { Client, CompanyDocument } from '../models/customers.models';

@Component({
  imports: [DatePipe, FormsModule, RouterLink, PageHeaderComponent, ClientNamePipe, EconomicGroupLinkComponent],
  templateUrl: './economic-groups.page.html',
  styleUrl: './economic-groups.page.scss'
})
export class EconomicGroupsPage {
  private readonly api = inject(EconomicGroupsApiService);
  private readonly customers = inject(CustomersApiService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly destroy = inject(DestroyRef);
  private loadSequence = 0;
  readonly labels = RELATIONSHIPS;
  readonly kinds = Object.keys(RELATIONSHIPS) as RelationshipKind[];
  readonly loading = signal(true);
  readonly busy = signal(false);
  readonly error = signal('');
  readonly notice = signal('');
  readonly versions = signal<GroupVersion[]>([]);
  readonly evidence = signal<GroupEvidence[]>([]);
  readonly canPropose = signal(false);
  readonly canReview = signal(false);
  readonly draft = signal<(Omit<GroupProposal, 'members'> & { members: GroupMember[] }) | null>(null);
  readonly decision = signal<{ version: GroupVersion; type: 'APPROVE' | 'REJECT'; reason: string } | null>(null);
  readonly kyb = signal<Record<string, CompanyDocument[]>>({});
  readonly matches = signal<Client[]>([]);
  readonly searched = signal(false);
  groupId = '';
  clientId = '';
  page = 1;
  hasMore = false;
  search = '';
  groupSearch = '';
  evidenceTitle = '';
  file: File | null = null;

  constructor() {
    this.route.queryParamMap.pipe(takeUntilDestroyed(this.destroy)).subscribe(params => {
      this.groupId = params.get('grupo') ?? '';
      this.clientId = params.get('cliente') ?? '';
      this.page = 1;
      this.groupSearch = '';
      this.draft.set(null);
      this.decision.set(null);
      void this.load();
    });
  }

  async load() {
    const sequence = ++this.loadSequence;
    this.error.set('');
    this.loading.set(true);
    try {
      const result = await firstValueFrom(this.api.list({
        page: this.page, ...(this.groupSearch.trim() && { search: this.groupSearch.trim() }), ...(this.groupId && { groupId: this.groupId }), ...(this.clientId && { clientId: this.clientId })
      }));
      if (sequence !== this.loadSequence) return;
      this.versions.set(result.items);
      this.hasMore = result.hasMore;
      this.canPropose.set(result.canPropose);
      this.canReview.set(result.canReview);
      const items = await firstValueFrom(this.api.evidence());
      if (sequence === this.loadSequence) this.evidence.set(items.items);
    } catch (error) {
      if (sequence === this.loadSequence) this.error.set(apiErrorMessage(error, 'No pudimos consultar los grupos.'));
    } finally {
      if (sequence === this.loadSequence) this.loading.set(false);
    }
  }

  async edit(version?: GroupVersion) {
    this.error.set('');
    this.searched.set(false);
    this.matches.set([]);
    this.search = '';
    this.draft.set({
      groupId: version?.groupId, expectedVersion: this.versions()[0]?.groupId === version?.groupId
        ? this.versions()[0]?.version ?? 0 : 0,
      name: version?.name ?? '', validFrom: '', validUntil: null, basis: '',
      members: (version?.members ?? []).map(member => ({ ...member })),
      relationships: (version?.relationships ?? []).map(link => ({ ...link }))
    });
    await this.loadKyb(version?.members ?? []);
  }

  private async loadKyb(members: GroupMember[]) {
    try {
      const pairs = await Promise.all(members.filter(member => member.partyType === 'COMPANY').map(async member => [
        member.clientId, (await firstValueFrom(this.customers.companyDocuments(member.clientId))).items
      ] as const));
      this.kyb.update(items => ({ ...items, ...Object.fromEntries(pairs) }));
    } catch (error) {
      this.error.set(apiErrorMessage(error, 'No pudimos consultar las evidencias KYB.'));
    }
  }

  async findClients() {
    if (this.search.trim().length < 2) return;
    this.error.set('');
    this.searched.set(false);
    this.matches.set([]);
    const query = this.search.trim();
    try {
      const { items } = await firstValueFrom(this.customers.clients(query));
      if (this.search.trim() !== query) return;
      this.matches.set(items.filter(item => !item.isArchived && !item.isAnonymized));
      this.searched.set(true);
    } catch (error) {
      this.error.set(apiErrorMessage(error, 'No pudimos buscar clientes.'));
    }
  }

  async addMember(client: Client) {
    const draft = this.draft();
    if (!draft || draft.members.length >= 100 || draft.members.some(member => member.clientId === client.id)) return;
    const member = { clientId: client.id, name: clientDisplayName(client), partyType: client.partyType ?? 'PERSON', sector: null };
    draft.members.push(member);
    this.matches.update(items => items.filter(item => item.id !== client.id));
    await this.loadKyb([member]);
  }

  removeMember(clientId: string) {
    const draft = this.draft();
    if (!draft) return;
    draft.members = draft.members.filter(member => member.clientId !== clientId);
    draft.relationships = draft.relationships.filter(link => link.fromId !== clientId && link.toId !== clientId);
  }

  addLink() {
    const draft = this.draft();
    if (draft && draft.relationships.length < 300) draft.relationships.push({
      fromId: '', toId: '', kind: 'LINK', note: '', ownership: null, evidenceSource: 'GROUP', evidenceId: ''
    });
  }

  evidenceOptions(link: GroupRelationship) {
    const ids = [...new Set([link.fromId, link.toId])];
    return link.evidenceSource === 'GROUP' ? this.evidence() : ids.flatMap(id => this.kyb()[id] ?? []);
  }

  async upload() {
    const file = this.file;
    if (!file || this.evidenceTitle.trim().length < 3) return;
    await this.save(async () => {
      const evidence = await firstValueFrom(this.api.upload(file, this.evidenceTitle));
      if (!this.evidence().some(item => item.id === evidence.id)) {
        this.evidence.set((await firstValueFrom(this.api.evidence())).items);
      }
      this.evidenceTitle = '';
      this.file = null;
      this.notice.set('Evidencia registrada.');
    });
  }

  async download(link: GroupRelationship, version: GroupVersion) {
    await this.save(async () => {
      if (link.evidenceSource === 'KYB') await this.loadKyb(version.members);
      const owner = version.members.find(member => this.kyb()[member.clientId]?.some(doc => doc.id === link.evidenceId));
      if (link.evidenceSource === 'KYB' && !owner) {
        this.error.set('El documento KYB ya no está disponible en los expedientes vinculados.');
        return;
      }
      const blob = await firstValueFrom(owner && link.evidenceSource === 'KYB'
        ? this.customers.companyDocumentContent(owner.clientId, link.evidenceId, true) : this.api.download(link.evidenceId));
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `evidencia.${blob.type === 'application/pdf' ? 'pdf' : blob.type === 'image/png' ? 'png' : 'jpg'}`;
      anchor.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    });
  }

  async submit() {
    const draft = this.draft();
    if (!draft) return;
    await this.save(async () => {
      const result = await firstValueFrom(this.api.propose({ ...draft, validUntil: draft.validUntil || null,
        members: draft.members.map(({ clientId, sector }) => ({ clientId, sector: sector?.trim() || null })),
        relationships: draft.relationships.map(link => ({ ...link, ownership: link.kind === 'OWNERSHIP' ? link.ownership : null }))
      }));
      this.draft.set(null);
      this.notice.set('Propuesta enviada a revisión independiente.');
      if (this.groupId === result.groupId) await this.load();
      else await this.router.navigate([], { relativeTo: this.route, queryParams: { grupo: result.groupId } });
    });
  }

  async decide() {
    const decision = this.decision();
    if (!decision) return;
    await this.save(async () => {
      await firstValueFrom(this.api.review(decision.version.id, decision.type, decision.reason));
      this.decision.set(null);
      this.notice.set(decision.type === 'APPROVE' ? 'Versión aprobada.' : 'Propuesta rechazada.');
      await this.load();
    });
  }

  private async save(work: () => Promise<void>) {
    if (this.busy()) return;
    this.busy.set(true);
    this.error.set('');
    this.notice.set('');
    try { await work(); }
    catch (error) { this.error.set(apiErrorMessage(error, 'No pudimos completar la operación.')); }
    finally { this.busy.set(false); }
  }

  memberName(version: GroupVersion, id: string) {
    return version.members.find(member => member.clientId === id)?.name ?? 'Cliente no disponible';
  }
}
