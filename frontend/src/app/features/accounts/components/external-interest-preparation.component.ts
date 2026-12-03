import { InterestBankComponent } from './interest-bank.component';
import { Component, DestroyRef, effect, inject, input, signal } from '@angular/core';
import { ExternalCashInterestComponent } from './external-cash-interest.component';
import { FormsModule } from '@angular/forms';
import { ApiClient } from '../../../core/http/api-client';
import { SessionService } from '../../../core/session.service';
import { BrowserFileService } from '../../../shared/services/browser-file.service';
import { apiErrorMessage } from '../../../shared/utils/ui-error';

type Kind = 'policy' | 'product' | 'request';
interface Preparation {
  id: string;
  enabled: boolean | null;
  mode: string | null;
  startsOn: string | null;
  endsOn: string | null;
  amount: string | null;
  currency: string | null;
  status: string;
  reason: string;
  preparedBy: string;
  evidenceReference: string | null;
  accountingReference: string | null;
  fiscalReference: string | null;
  observedPending: boolean;
  reservationStatus: string | null;
  decisionReason: string | null;
}
interface Workspace {
  available: boolean;
  rows: Preparation[];
  selected: Pick<Preparation, 'id' | 'enabled' | 'mode'> | null;
  actor: string;
  canPrepare: boolean;
  canDecide: boolean;
}

@Component({
  selector: 'app-external-interest-preparation',
  standalone: true,
  imports: [FormsModule, ExternalCashInterestComponent, InterestBankComponent],
  templateUrl: './external-interest-preparation.component.html'
})
export class ExternalInterestPreparationComponent extends ApiClient {
  readonly kind = input.required<Kind>();
  readonly subject = input('');
  readonly session = inject(SessionService);
  private readonly files = inject(BrowserFileService);
  readonly state = signal<Workspace | null>(null);
  readonly error = signal('');
  readonly busy = signal(false);
  readonly modes: Record<string, string> = {
    DISABLED: 'Deshabilitado', CAPITALIZATION: 'Capitalización', CASH: 'Efectivo', BANK_TRANSFER: 'Transferencia bancaria'
  };
  readonly statuses: Record<string, string> = { PROPOSED: 'Por decidir', APPROVED: 'Preparación aprobada', REJECTED: 'Rechazada' };
  enabled = false;
  mode = 'DISABLED';
  startsOn = '';
  endsOn = '';
  reason = '';
  accountingReference = '';
  fiscalReference = '';
  evidenceReference = '';
  decisionReason = '';
  private generation = 0;
  private key = '';

  constructor() {
    super();
    inject(DestroyRef).onDestroy(() => this.generation++);
    effect(onCleanup => {
      const path = this.path;
      const session = this.session.session();
      const allowed = this.session.hasPermission('accounts.interest.manage') || this.session.hasPermission('accounts.interest.approve');
      const generation = ++this.generation;
      this.state.set(null);
      this.error.set('');
      this.busy.set(false);
      this.reset();
      if (allowed && session) {
        const read = this.read(path, generation);
        onCleanup(() => read.unsubscribe());
      }
    });
  }

  private get path() {
    const root = `${this.base}/accounts`;
    if (this.kind() === 'policy') return root + '/interest-external-policy';
    const id = encodeURIComponent(this.subject());
    return this.kind() === 'product' ? `${root}/products/${id}/interest-external` : `${root}/${id}/interest/external-preparations`;
  }

  get canSubmit() {
    const selected = this.state()?.selected;
    if (this.kind() === 'policy') return true;
    if (this.kind() === 'product') return Boolean(selected && (selected.enabled || this.mode === 'DISABLED' || this.mode === 'CAPITALIZATION'));
    return selected?.mode === 'CASH' || selected?.mode === 'BANK_TRANSFER';
  }

  private read(path: string, generation: number) {
    return this.http.get<Workspace>(path).subscribe({
      next: state => { if (generation === this.generation) this.state.set(state); },
      error: error => { if (generation === this.generation) this.error.set(apiErrorMessage(error, 'No se pudo consultar la preparación.')); }
    });
  }

  private reset() {
    this.key = '';
    this.enabled = false;
    this.mode = 'DISABLED';
    this.startsOn = '';
    this.endsOn = '';
    this.reason = '';
    this.accountingReference = '';
    this.fiscalReference = '';
    this.evidenceReference = '';
    this.decisionReason = '';
  }

  propose() {
    if (!this.canSubmit) return;
    const base = { id: this.key ||= crypto.randomUUID(), reason: this.reason.trim() };
    const parentId = this.state()?.selected?.id;
    if (this.kind() === 'policy') return this.send(this.path, { ...base, enabled: this.enabled });
    if (this.kind() === 'product') return this.send(this.path, { ...base, parentId, mode: this.mode,
      accountingReference: this.accountingReference.trim() || undefined, fiscalReference: this.fiscalReference.trim() || undefined });
    this.send(this.path, { ...base, parentId, startsOn: this.startsOn, endsOn: this.endsOn,
      evidenceReference: this.evidenceReference.trim() });
  }

  decide(id: string, status: 'APPROVED' | 'REJECTED') {
    this.send(`${this.path}/${encodeURIComponent(id)}/decision`, { status, reason: this.decisionReason.trim() });
  }

  receipt(id: string) {
    if (this.busy()) return;
    const generation = this.generation;
    this.busy.set(true);
    this.http.get(`${this.path}/${encodeURIComponent(id)}/receipt`, { responseType: 'blob' }).subscribe({
      next: file => {
        if (generation !== this.generation) return;
        this.busy.set(false);
        this.files.download(file, `preparacion-intereses-${id}.pdf`);
      },
      error: error => {
        if (generation !== this.generation) return;
        this.busy.set(false);
        this.error.set(apiErrorMessage(error, 'No se pudo descargar la constancia.'));
      }
    });
  }

  private send(path: string, body: object) {
    if (this.busy()) return;
    const generation = this.generation;
    this.busy.set(true);
    this.error.set('');
    this.http.post(path, body).subscribe({
      next: () => {
        if (generation !== this.generation) return;
        this.reset();
        this.busy.set(false);
        this.read(this.path, generation);
      },
      error: error => {
        if (generation !== this.generation) return;
        this.busy.set(false);
        this.error.set(apiErrorMessage(error, 'No se pudo registrar la preparación.'));
      }
    });
  }
}
