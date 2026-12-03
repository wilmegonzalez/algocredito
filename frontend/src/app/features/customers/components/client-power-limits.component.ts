import { CommonModule } from '@angular/common';
import { ChangeDetectorRef, Component, DestroyRef, Input, inject, type OnChanges } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule, NgForm } from '@angular/forms';
import { finalize, forkJoin } from 'rxjs';
import { ToastService } from '../../../core/toast.service';
import { ApiErrorComponent } from '../../../shared/ui/api-error.component';
import { BusinessLendingApiService } from '../data-access/business-lending-api.service';
import { CustomersApiService } from '../data-access/customers-api.service';
import { ACT_LABELS } from '../domain/company-structure.labels';
import type { PowerLimit, PowerLimitsView } from '../models/business-lending.models';
import type { RepresentationAct, RepresentationPower } from '../models/customers.models';

const STATUS: Record<PowerLimit['status'], string> = {
  PENDING_REVIEW: 'Pendiente de revisión', APPROVED: 'Aprobados', REJECTED: 'Rechazados', REVOKED: 'Sin efecto'
};

/**
 * K4-A · límites estructurados de cada poder: actos, moneda, monto máximo y plazo. Los prepara una persona
 * y los aprueba otra. Hoy solo informan las validaciones previas; K4-B los hará cumplir en cada acto.
 */
@Component({
  selector: 'app-client-power-limits',
  standalone: true,
  imports: [CommonModule, FormsModule, ApiErrorComponent],
  template: `
  <section class="surface limits" aria-labelledby="power-limits-title">
    <h3 id="power-limits-title">Límites estructurados de los poderes</h3>
    <p class="muted">Monto máximo por acto, moneda y plazo, aprobados por otra persona. Sin ellos, los límites quedan solo en el texto del poder.</p>
    @if (error) { <p role="alert">{{ error }}</p> }
    @for (power of powers; track power.id) {
      <article class="power">
        <div class="head"><strong>{{ power.representativeName }}</strong>
          <small>{{ power.signatureMode === 'JOINT' ? 'Firma mancomunada · ' + power.requiredSignatures + ' firmas' : 'Firma individual' }}</small>
          @if (view?.canPrepare && !readOnly && power.status === 'APPROVED' && !pendingFor(power.id) && formFor !== power.id) {
            <button type="button" class="button secondary small" (click)="start(power)">Definir límites</button>
          }
        </div>
        @if (power.limits) { <p class="muted">Texto del poder: {{ power.limits }}</p> }
        @for (limit of limitsFor(power.id); track limit.id) {
          <div class="limit">
            <span>v{{ limit.version }} · {{ status[limit.status] }}</span>
            <span>{{ actList(limit.acts) }}</span>
            <span>{{ limit.maxAmount ? (limit.currency + ' ' + limit.maxAmount) : 'Sin monto máximo' }} ·
              {{ limit.maxTermMonths ? limit.maxTermMonths + ' meses' : 'sin plazo máximo' }}</span>
            @if (limit.status === 'PENDING_REVIEW' && view?.canReview && limit.preparedById !== view.actorId && !readOnly) {
              <span class="actions">
                <button type="button" class="button primary small" [disabled]="busy" (click)="review(limit, 'APPROVE')">Aprobar</button>
                <button type="button" class="button ghost small" [disabled]="busy" (click)="ask(limit, 'REJECT')">Rechazar</button>
              </span>
            } @else if (limit.status === 'PENDING_REVIEW') { <small class="muted">La revisa una persona distinta de quien la preparó.</small> }
            @if (limit.status === 'APPROVED' && view?.canPrepare && !readOnly) {
              <button type="button" class="button ghost small" [disabled]="busy" (click)="ask(limit, 'REVOKE')">Dejar sin efecto</button>
            }
            @if (asking?.id === limit.id) {
              <form class="actions full" (ngSubmit)="confirm()" aria-label="Motivo">
                <label>Motivo * <input name="reason" [(ngModel)]="reasonText" required minlength="3" maxlength="1000"></label>
                <button type="submit" class="button primary small" [disabled]="busy || reasonText.trim().length < 3">Confirmar</button>
                <button type="button" class="button ghost small" (click)="asking = null">Cancelar</button>
              </form>
            }
          </div>
        }
        @if (formFor === power.id) {
          <form #limitForm="ngForm" class="form-grid" (ngSubmit)="submit(limitForm, power)" aria-label="Límites del poder">
            <fieldset class="full"><legend>Actos</legend>
              @for (act of power.acts; track act) {
                <label class="checkbox"><input type="checkbox" [name]="'act-' + act" [checked]="draft.acts.includes(act)" (change)="toggle(act)"> {{ actLabels[act] }}</label>
              }
            </fieldset>
            <label>Moneda * <input name="currency" [(ngModel)]="draft.currency" required maxlength="3" pattern="[A-Za-z]{3}"></label>
            <label>Monto máximo por acto <input name="maxAmount" [(ngModel)]="draft.maxAmount" inputmode="decimal"></label>
            <label>Plazo máximo (meses) <input name="maxTerm" type="number" min="1" max="600" [(ngModel)]="draft.maxTermMonths"></label>
            <label class="full">Notas <input name="notes" [(ngModel)]="draft.notes" maxlength="1000"></label>
            @if (saveError) { <app-api-error class="full" [error]="saveError" /> }
            <div class="actions full">
              <button type="button" class="button secondary small" (click)="formFor = null">Cancelar</button>
              <button type="submit" class="button primary small" [disabled]="busy || !draft.acts.length">Enviar a revisión</button>
            </div>
          </form>
        }
      </article>
    } @empty { <p class="muted">No hay poderes aprobados.</p> }
  </section>`,
  styles: [`.limits { display: grid; gap: .75rem; padding: clamp(.75rem, 2.5vw, 1.25rem); } h3, p { margin: 0; }
    .power { display: grid; gap: .5rem; border-block-start: 1px solid var(--line); padding-block-start: .6rem; }
    .head, .limit, .actions { display: flex; flex-wrap: wrap; gap: .5rem; align-items: baseline; }
    .limit { justify-content: space-between; } .muted { opacity: .75; }
    .form-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(11rem, 1fr)); gap: .6rem; } .full { grid-column: 1 / -1; }
    fieldset { border: 1px solid var(--line); border-radius: .5rem; padding: .5rem .75rem; display: flex; flex-wrap: wrap; gap: .5rem 1rem; }
    label { display: grid; gap: .3rem; } label.checkbox { display: flex; gap: .35rem; align-items: center; }`]
})
export class ClientPowerLimitsComponent implements OnChanges {
  @Input({ required: true }) clientId = '';
  @Input() readOnly = false;
  private readonly api = inject(BusinessLendingApiService);
  private readonly customers = inject(CustomersApiService);
  private readonly toast = inject(ToastService);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly destroyRef = inject(DestroyRef);
  readonly status = STATUS;
  readonly actLabels = ACT_LABELS;
  powers: RepresentationPower[] = [];
  view: PowerLimitsView | null = null;
  error = '';
  busy = false;
  saveError: unknown = null;
  formFor: string | null = null;
  draft = { acts: [] as RepresentationAct[], currency: 'DOP', maxAmount: '', maxTermMonths: null as number | null, notes: '' };
  private key = '';

  ngOnChanges(): void { if (this.clientId) this.load(); }
  load(): void {
    forkJoin({ powers: this.customers.representationPowers(this.clientId), limits: this.api.powerLimits(this.clientId) })
      .pipe(takeUntilDestroyed(this.destroyRef), finalize(() => this.cdr.markForCheck()))
      .subscribe({
        next: ({ powers, limits }) => { this.powers = powers.items.filter((p) => p.status === 'APPROVED'); this.view = limits; },
        error: () => { this.error = 'No pudimos consultar los límites de los poderes.'; }
      });
  }
  limitsFor(powerId: string) { return this.view?.items.filter((l) => l.powerId === powerId) ?? []; }
  pendingFor(powerId: string) { return this.limitsFor(powerId).some((l) => l.status === 'PENDING_REVIEW'); }
  actList(acts: RepresentationAct[]) { return acts.map((a) => this.actLabels[a]).join(', '); }
  toggle(act: RepresentationAct) {
    this.draft.acts = this.draft.acts.includes(act) ? this.draft.acts.filter((a) => a !== act) : [...this.draft.acts, act];
  }
  start(power: RepresentationPower) {
    this.draft = { acts: [...power.acts], currency: 'DOP', maxAmount: '', maxTermMonths: null, notes: '' };
    this.key = crypto.randomUUID();
    this.saveError = null;
    this.formFor = power.id;
  }
  submit(form: NgForm, power: RepresentationPower) {
    if (form.invalid || this.busy) { form.control.markAllAsTouched(); return; }
    this.busy = true;
    this.api.preparePowerLimit(this.clientId, power.id, { acts: this.draft.acts, currency: this.draft.currency.trim().toUpperCase(),
      maxAmount: this.draft.maxAmount.trim().replace(/,/g, '') || null, maxTermMonths: this.draft.maxTermMonths || null,
      notes: this.draft.notes.trim() || null, idempotencyKey: this.key })
      .pipe(finalize(() => { this.busy = false; this.cdr.markForCheck(); }))
      .subscribe({ next: () => { this.formFor = null; this.toast.success('Límites enviados a revisión.'); this.load(); },
        error: (error) => { this.saveError = error; } });
  }
  asking: { id: string; mode: 'REJECT' | 'REVOKE'; limit: PowerLimit } | null = null;
  reasonText = '';
  ask(limit: PowerLimit, mode: 'REJECT' | 'REVOKE') { this.asking = { id: limit.id, mode, limit }; this.reasonText = ''; }
  confirm() {
    const target = this.asking;
    if (!target || this.reasonText.trim().length < 3) return;
    this.asking = null;
    if (target.mode === 'REJECT') this.review(target.limit, 'REJECT', this.reasonText.trim());
    else this.revoke(target.limit, this.reasonText.trim());
  }
  review(limit: PowerLimit, action: 'APPROVE' | 'REJECT', notes: string | null = null) {
    this.busy = true;
    this.api.reviewPowerLimit(this.clientId, limit.id, action, notes).pipe(finalize(() => { this.busy = false; this.cdr.markForCheck(); }))
      .subscribe({ next: () => { this.toast.success(action === 'APPROVE' ? 'Límites aprobados.' : 'Límites rechazados.'); this.load(); },
        error: () => { this.error = 'No pudimos registrar la revisión.'; } });
  }
  revoke(limit: PowerLimit, reason: string) {
    this.busy = true;
    this.api.revokePowerLimit(this.clientId, limit.id, reason).pipe(finalize(() => { this.busy = false; this.cdr.markForCheck(); }))
      .subscribe({ next: () => { this.toast.success('Límites sin efecto.'); this.load(); }, error: () => { this.error = 'No pudimos dejar los límites sin efecto.'; } });
  }
}
