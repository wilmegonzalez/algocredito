import { ChangeDetectorRef, Component, DestroyRef, Input, inject, type OnChanges } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule, NgForm } from '@angular/forms';
import { finalize } from 'rxjs';
import { ToastService } from '../../../core/toast.service';
import { ApiErrorComponent } from '../../../shared/ui/api-error.component';
import { LoansApiService } from '../data-access/loans-api.service';
import type { LoanProductEligibility } from '../models/loans.models';

/**
 * K4-A · tipos de cliente que admite un producto. Por omisión, solo personas naturales. Admitir empresas
 * prepara el producto; el préstamo a empresas sigue bloqueado y la tarjeta lo dice.
 */
@Component({
  selector: 'app-product-party-eligibility',
  standalone: true,
  imports: [FormsModule, ApiErrorComponent],
  template: `
  <div class="eligibility">
    <span><small>TIPO DE CLIENTE</small>
      <strong>{{ view ? label(view.current.partyTypes) : '…' }}</strong></span>
    @if (view?.current?.partyTypes?.includes('COMPANY')) { <small class="muted">Empresas: preparado, aún no habilitado.</small> }
    @if (canManage && view && !editing) {
      <button type="button" class="button ghost small" (click)="start()">Cambiar</button>
    }
    @if (editing) {
      <form #f="ngForm" class="edit" (ngSubmit)="save(f)" [attr.aria-label]="'Tipo de cliente de ' + productName">
        <label class="checkbox"><input type="checkbox" name="person" [(ngModel)]="person"> Personas naturales</label>
        <label class="checkbox"><input type="checkbox" name="company" [(ngModel)]="company"> Empresas</label>
        <label>Motivo * <input name="reason" [(ngModel)]="reason" required minlength="10" maxlength="1000"></label>
        @if (saveError) { <app-api-error [error]="saveError" /> }
        <span class="actions">
          <button type="submit" class="button primary small" [disabled]="busy || (!person && !company)">Guardar</button>
          <button type="button" class="button ghost small" (click)="editing = false">Cancelar</button>
        </span>
      </form>
    }
  </div>`,
  styles: [`.eligibility { display: grid; gap: .35rem; } .eligibility > span { display: grid; } .muted { opacity: .75; }
    .edit { display: grid; gap: .4rem; } .checkbox { display: flex; gap: .35rem; align-items: center; } label { display: grid; gap: .25rem; }
    .actions { display: flex; gap: .4rem; flex-wrap: wrap; }`]
})
export class ProductPartyEligibilityComponent implements OnChanges {
  @Input({ required: true }) productId = '';
  @Input() productName = '';
  @Input() canManage = false;
  private readonly api = inject(LoansApiService);
  private readonly toast = inject(ToastService);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly destroyRef = inject(DestroyRef);
  view: LoanProductEligibility | null = null;
  editing = false;
  busy = false;
  saveError: unknown = null;
  person = true;
  company = false;
  reason = '';

  ngOnChanges(): void { if (this.productId) this.load(); }
  load(): void {
    this.api.loanProductEligibility(this.productId).pipe(takeUntilDestroyed(this.destroyRef), finalize(() => this.cdr.markForCheck()))
      .subscribe({ next: (v) => { this.view = v; } });
  }
  label(types: string[]): string {
    return types.includes('COMPANY') && types.includes('PERSON') ? 'Personas y empresas' : types.includes('COMPANY') ? 'Empresas' : 'Personas naturales';
  }
  start(): void {
    const types = this.view?.current.partyTypes ?? ['PERSON'];
    this.person = types.includes('PERSON');
    this.company = types.includes('COMPANY');
    this.reason = '';
    this.saveError = null;
    this.editing = true;
  }
  save(form: NgForm): void {
    if (form.invalid || this.busy || !this.view) return;
    const types: ('PERSON' | 'COMPANY')[] = [...(this.person ? ['PERSON' as const] : []), ...(this.company ? ['COMPANY' as const] : [])];
    this.busy = true;
    this.api.setLoanProductEligibility(this.productId, types, this.view.current.revision, this.reason.trim())
      .pipe(finalize(() => { this.busy = false; this.cdr.markForCheck(); }))
      .subscribe({ next: () => { this.editing = false; this.toast.success('Tipo de cliente actualizado.'); this.load(); },
        error: (error) => { this.saveError = error; } });
  }
}
