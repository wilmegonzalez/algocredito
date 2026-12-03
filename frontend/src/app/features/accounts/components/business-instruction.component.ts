import { ChangeDetectionStrategy, ChangeDetectorRef, Component, DestroyRef, EventEmitter, inject, Input, OnChanges, Output } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { apiErrorMessage } from '../../../shared/utils/ui-error';
import { AccountsApi } from '../accounts-api.service';
import { formatMoneyText } from '../accounts.labels';
import type { BusinessAct, BusinessAuthorities, BusinessInstruction } from '../accounts.models';

export interface BusinessInstructionState { company: boolean; instruction: BusinessInstruction | null }

/**
 * K5-B: elige los firmantes autorizados de la empresa titular y la evidencia de su instrucción. Solo ayuda a
 * preparar el comando: el servidor y la base revalidan poderes, actos, límites, vigencia y firmas
 * mancomunadas al ejecutar. Registrar firmantes no acredita su validez jurídica.
 */
@Component({
  selector: 'app-business-instruction',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormsModule],
  template: `
    @if (error) { <p class="form-error" role="alert">{{ error }}</p> }
    @if (authorities?.company) {
      <fieldset class="business-instruction">
        <legend>Firmantes de la empresa</legend>
        @if (!authorities!.operationsEnabled && act !== 'ACCOUNT_WITHDRAW' && act !== 'ACCOUNT_CLOSE') {
          <p class="muted">La política institucional no habilita esta operación para empresas.</p>
        }
        @if (!available.length) {
          <p class="muted">No hay firmantes vigentes con facultad para esta operación, o no tienes acceso al expediente de la empresa.</p>
        }
        @for (signer of available; track signer.id) {
          <label class="choice">
            <input type="checkbox" [checked]="selected.has(signer.id)" (change)="toggle(signer.id)" [disabled]="disabled">
            <span>{{ signer.name }} · {{ signer.signatureMode === 'JOINT' ? 'mancomunada (' + signer.requiredSignatures + ' firmas)' : 'individual' }}
              @if (signer.maxAmount) { · hasta {{ money(signer.maxAmount) }} {{ signer.currency }} }</span>
          </label>
        }
        <label>Evidencia de la instrucción
          <select [(ngModel)]="evidenceId" (ngModelChange)="emit()" [disabled]="disabled" name="businessEvidence">
            <option value="">Selecciona un documento del expediente</option>
            @for (doc of authorities!.documents; track doc.id) { <option [value]="doc.id">{{ doc.title }}</option> }
          </select>
        </label>
        <p class="muted">La base revalida los firmantes al ejecutar; una firma registrada no acredita su validez jurídica.</p>
      </fieldset>
    }
  `,
  styles: [`
    .business-instruction { display: grid; gap: .5rem; min-width: 0; }
    label { display: grid; gap: .3rem; } label.choice { display: flex; gap: .45rem; align-items: start; }
  `]
})
export class BusinessInstructionComponent implements OnChanges {
  private readonly api = inject(AccountsApi);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly destroy = inject(DestroyRef);
  @Input({ required: true }) accountId!: string;
  @Input({ required: true }) act!: BusinessAct;
  @Input() disabled = false;
  @Output() readonly stateChange = new EventEmitter<BusinessInstructionState>();
  readonly money = formatMoneyText;
  authorities: BusinessAuthorities | null = null;
  selected = new Set<string>();
  evidenceId = '';
  error = '';
  private loadedFor = '';

  ngOnChanges() {
    if (this.loadedFor === this.accountId) return;
    this.loadedFor = this.accountId;
    this.api.businessAuthorities(this.accountId).pipe(takeUntilDestroyed(this.destroy)).subscribe({
      next: value => { this.authorities = value; this.emit(); this.cdr.markForCheck(); },
      error: e => { this.error = apiErrorMessage(e, 'No pudimos cargar los firmantes de la empresa.'); this.cdr.markForCheck(); }
    });
  }
  get available() { return (this.authorities?.signers ?? []).filter(signer => signer.acts.includes(this.act)); }
  toggle(id: string) { this.selected.has(id) ? this.selected.delete(id) : this.selected.add(id); this.emit(); }
  emit() {
    const company = !!this.authorities?.company;
    const ids = this.available.map(signer => signer.id).filter(id => this.selected.has(id));
    this.stateChange.emit({ company, instruction: company && ids.length && this.evidenceId
      ? { signerInstrumentIds: ids, evidenceId: this.evidenceId } : null });
  }
}
