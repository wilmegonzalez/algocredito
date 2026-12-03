import { Component, DestroyRef, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { RouterLink } from '@angular/router';
import { type Observable } from 'rxjs';
import { SessionService } from '../../../core/session.service';
import { apiErrorMessage } from '../../../shared/utils/ui-error';
import { ReportsApiService } from '../data-access/reports-api.service';
import type { CollectionMethodology, CollectionRevision } from '../models/reports.models';

@Component({
  selector: 'app-collection-methodology',
  standalone: true,
  imports: [FormsModule, RouterLink],
  templateUrl: './collection-methodology.component.html',
  styles: [`:host { display:block; margin-block:1rem } section { padding:1rem } nav, .actions { display:flex; gap:.5rem; flex-wrap:wrap }
    form { display:grid; gap:.75rem; margin-block:.75rem } details { margin-block:.75rem } label { display:grid; gap:.25rem }`]
})
export class CollectionMethodologyComponent {
  private readonly api = inject(ReportsApiService);
  private readonly destroy = inject(DestroyRef);
  private readonly session = inject(SessionService);
  readonly opened = signal(false);
  readonly available = signal(false);
  readonly busy = signal(false);
  readonly error = signal('');
  readonly notice = signal('');
  readonly items = signal<CollectionMethodology[]>([]);
  readonly labels = { PROPOSED: 'Pendiente de revisión', APPROVED: 'Aprobada', REJECTED: 'Rechazada' };
  readonly reasons: Record<number, string> = {};
  nextBefore: number | null = null;
  effectiveOn = '';
  basis = '';

  readonly revisions = signal<CollectionRevision[]>([]);
  readonly revisionsOpen = signal(false);
  readonly revisionsAvailable = signal(false);
  readonly revisionReasons: Record<string,string> = {};
  revisionOffset: number | null = null;
  revisionStart = '';
  revisionEnd = '';
  revisionReason = '';

  toggleRevisions() {
    this.revisionsOpen.update(value => !value);
    if (this.revisionsOpen()) this.loadRevisions();
  }

  loadRevisions(offset = 0) {
    this.run(this.api.collectionRevisions(offset), result => {
      this.revisionsAvailable.set(result.available);
      this.revisions.set(offset ? [...this.revisions(),...result.items] : result.items);
      this.revisionOffset = result.nextOffset;
    });
  }

  proposeRevision() {
    this.run(this.api.proposeCollectionRevision({
      opensOn:this.revisionStart,closesOn:this.revisionEnd,reason:this.revisionReason
    }), () => {
      this.revisionReason='';
      this.notice.set('Recálculo guardado para revisión independiente.');
      this.loadRevisions();
    });
  }

  canDecideRevision(item: CollectionRevision) {
    return item.status==='PROPOSED' && item.proposedBy!==this.session.session()?.user.id
      && this.session.hasPermission('accounting.period.manage');
  }

  decideRevision(item: CollectionRevision,status: 'APPROVED'|'REJECTED') {
    this.run(this.api.decideCollectionRevision(item.id,status,this.revisionReasons[item.id] ?? ''),() => {
      this.notice.set(status==='APPROVED' ? 'Recálculo aprobado.' : 'Recálculo rechazado.');
      this.loadRevisions();
    });
  }

  get canPropose() { return this.session.hasPermission('collection-goals.manage'); }
  get canSeeCrossLoanRecovery() {
    return ['reports.view','loans.view','collections.view','payments.view'].every(permission => this.session.hasPermission(permission));
  }
  get canSeeChargeOffs() { return this.session.hasPermission('accounting.view'); }
  get canSeeGoals() { return this.session.hasPermission('collection-goals.view'); }

  canDecide(item: CollectionMethodology) {
    return item.status === 'PROPOSED' && item.preparedBy !== this.session.session()?.user.id
      && this.session.hasPermission('accounting.period.manage');
  }

  toggle() {
    this.opened.update(value => !value);
    if (this.opened()) this.load();
  }

  load(before?: number) {
    this.run(this.api.collectionMethodologies(before), result => {
      this.available.set(result.available);
      this.items.set(before ? [...this.items(), ...result.items] : result.items);
      this.nextBefore = result.nextBefore;
    });
  }

  propose() {
    this.run(this.api.proposeCollectionMethodology({ effectiveOn: this.effectiveOn, basis: this.basis }), () => {
      this.basis = '';
      this.effectiveOn = '';
      this.notice.set('Propuesta registrada para revisión independiente.');
      this.load();
    });
  }

  decide(version: number, status: 'APPROVED' | 'REJECTED') {
    this.run(this.api.decideCollectionMethodology(version, status, this.reasons[version] ?? ''), () => {
      this.notice.set(status === 'APPROVED' ? 'Metodología aprobada.' : 'Metodología rechazada.');
      this.load();
    });
  }

  private run<T>(request: Observable<T>, done: (value: T) => void) {
    if (this.busy()) return;
    this.busy.set(true);
    this.error.set('');
    request.pipe(takeUntilDestroyed(this.destroy)).subscribe({
      next: value => {
        this.busy.set(false);
        done(value);
      },
      error: error => {
        this.busy.set(false);
        this.error.set(apiErrorMessage(error, 'No se pudo completar la operación.'));
      }
    });
  }
}
