import { DatePipe } from '@angular/common';
import { ChangeDetectorRef, Component, DestroyRef, EventEmitter, Input, Output, inject, type OnChanges } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule, NgForm } from '@angular/forms';
import { finalize } from 'rxjs';
import { ToastService } from '../../../core/toast.service';
import { ApiErrorComponent } from '../../../shared/ui/api-error.component';
import { LoansApiService } from '../data-access/loans-api.service';
import type { BusinessContractSignatures, LoanContract } from '../models/loans.models';

const METHODS: Record<string, string> = { HANDWRITTEN: 'Manuscrita', NOTARIZED: 'Notarizada', ELECTRONIC_CERTIFICATE: 'Certificado electrónico' };

/**
 * K4-B · firmas de los representantes de una empresa. Cada firma se registra con su evidencia; cuando se
 * reúnen las que exige el modo de firma de los poderes, el contrato queda firmado. Registrar una firma
 * documenta que se presentó: su validez jurídica no la acredita el sistema.
 */
@Component({
  selector: 'app-loan-business-signatures',
  standalone: true,
  imports: [DatePipe, FormsModule, ApiErrorComponent],
  template: `
  <section class="surface signatures" aria-labelledby="business-signatures-title">
    <h3 id="business-signatures-title">Firmas de los representantes</h3>
    @if (!contract) { <p class="muted">Genera el contrato para registrar las firmas de la empresa.</p> }
    @else if (view; as v) {
      <p>Versión {{ v.contractVersion }} ·
        @if (v.requirement.satisfied) { <strong>Firmado según el modo de firma.</strong> }
        @else { {{ v.requirement.signers }} de {{ v.requirement.required }} firma(s) requerida(s). }
      </p>
      <ul class="reps" aria-label="Representantes con poder para firmar">
        @for (rep of v.representatives; track rep.powerId) {
          <li><strong>{{ rep.name }}</strong>
            <small>{{ rep.signatureMode === 'JOINT' ? 'Mancomunada · ' + rep.requiredSignatures + ' firmas' : 'Individual' }}</small>
            <span class="pill" [class.ok]="rep.signed">{{ rep.signed ? 'Firmó' : 'Pendiente' }}</span></li>
        } @empty { <li>Ningún representante tiene un poder vigente para firmar contratos.</li> }
      </ul>
      @for (s of v.signatures; track s.id) {
        <p class="muted">{{ s.signerName }} · {{ methods[s.method] ?? s.method }} · {{ s.signedAt | date: 'short' }} · registrada por {{ s.recordedByName }}</p>
      }
      @if (v.canRecord && canManage && pending.length) {
        <form #f="ngForm" class="form-grid" (ngSubmit)="record(f)" aria-label="Registrar firma de representante">
          <label>Representante * <select name="powerId" [(ngModel)]="draft.powerId" required>
            @for (rep of pending; track rep.powerId) { <option [value]="rep.powerId">{{ rep.name }}</option> }
          </select></label>
          <label>Forma de firma * <select name="method" [(ngModel)]="draft.method" required>
            @for (m of methodKeys; track m) { <option [value]="m">{{ methods[m] }}</option> }
          </select></label>
          <label>Fecha y hora de la firma * <input type="datetime-local" name="signedAt" [(ngModel)]="draft.signedAt" required></label>
          <label>Evidencia (PDF o imagen) * <input type="file" accept="application/pdf,image/png,image/jpeg" (change)="pick($event)"></label>
          @if (saveError) { <app-api-error class="full" [error]="saveError" /> }
          <div class="actions full"><button type="submit" class="button primary small" [disabled]="busy || !file">{{ busy ? 'Registrando…' : 'Registrar firma' }}</button></div>
        </form>
      } @else if (!v.canRecord && !v.requirement.satisfied) {
        <p class="muted">Quien aprobó el préstamo no registra las firmas de su contrato, y solo se firma la versión vigente.</p>
      }
      <p class="muted"><small>{{ v.legalValidityNotice }}</small></p>
    }
    @if (error) { <p role="alert">{{ error }}</p> }
  </section>`,
  styles: [`.signatures { display: grid; gap: .6rem; padding: clamp(.75rem, 2.5vw, 1.25rem); } h3, p { margin: 0; }
    .reps { list-style: none; margin: 0; padding: 0; display: grid; gap: .35rem; } .reps li { display: flex; flex-wrap: wrap; gap: .5rem; align-items: baseline; }
    .muted { opacity: .75; } .pill.ok { font-weight: 600; }
    .form-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(12rem, 1fr)); gap: .6rem; } .full { grid-column: 1 / -1; }
    label { display: grid; gap: .3rem; } .actions { display: flex; gap: .5rem; }`]
})
export class LoanBusinessSignaturesComponent implements OnChanges {
  @Input() contract: LoanContract | null = null;
  @Input() canManage = false;
  @Output() readonly signed = new EventEmitter<void>();
  private readonly api = inject(LoansApiService);
  private readonly toast = inject(ToastService);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly destroyRef = inject(DestroyRef);
  readonly methods = METHODS;
  readonly methodKeys = Object.keys(METHODS);
  view: BusinessContractSignatures | null = null;
  error = '';
  busy = false;
  saveError: unknown = null;
  file: File | null = null;
  draft = { powerId: '', method: 'HANDWRITTEN', signedAt: '' };
  private key = crypto.randomUUID();

  get pending() { return this.view?.representatives.filter((r) => !r.signed) ?? []; }
  ngOnChanges(): void { if (this.contract) this.load(); }
  load(): void {
    if (!this.contract) return;
    this.api.businessSignatures(this.contract.id).pipe(takeUntilDestroyed(this.destroyRef), finalize(() => this.cdr.markForCheck()))
      .subscribe({ next: (v) => { this.view = v; this.draft.powerId = this.pending[0]?.powerId ?? ''; },
        error: () => { this.error = 'No pudimos consultar las firmas del contrato.'; } });
  }
  pick(event: Event): void { this.file = (event.target as HTMLInputElement).files?.[0] ?? null; }
  record(form: NgForm): void {
    if (form.invalid || !this.file || !this.contract || this.busy) { form.control.markAllAsTouched(); return; }
    this.busy = true;
    this.saveError = null;
    this.api.recordBusinessSignature(this.contract.id, { powerId: this.draft.powerId, method: this.draft.method,
      signedAt: new Date(this.draft.signedAt).toISOString(), idempotencyKey: this.key }, this.file)
      .pipe(finalize(() => { this.busy = false; this.cdr.markForCheck(); }))
      .subscribe({
        next: (result) => {
          this.key = crypto.randomUUID();
          this.file = null;
          this.toast.success(result.contractSigned ? 'Firmas completas: el contrato quedó firmado.' : 'Firma registrada.');
          if (result.contractSigned) this.signed.emit();
          this.load();
        },
        error: (error) => { this.saveError = error; }
      });
  }
}
