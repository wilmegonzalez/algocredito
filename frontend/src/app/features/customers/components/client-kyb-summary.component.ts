import { ChangeDetectionStrategy, Component, DestroyRef, Input, inject, signal, type OnChanges } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { RouterLink } from '@angular/router';
import { ApiClient } from '../../../core/http/api-client';
import { SessionService } from '../../../core/session.service';
import { KYB_ATTENTION, KYB_FLAG_LABELS, type KybDossier, type KybFlag } from '../../compliance/domain/kyb.models';

/**
 * K3: resumen KYB de la empresa en Cliente 360°. El expediente completo vive en Cumplimiento; aquí solo los
 * avisos autorizados y el enlace. Sin `clients.compliance.view` no se muestra nada.
 */
@Component({
  selector: 'app-client-kyb-summary',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink],
  template: `
    @if (allowed) {
      <section class="surface kyb-summary" aria-labelledby="kyb-summary-title">
        <h3 id="kyb-summary-title">KYB y cumplimiento</h3>
        @if (failed()) { <p role="alert">No pudimos consultar el estado KYB.</p> }
        @if (summary(); as d) {
          @if (flags().length) {
            <ul class="flags" aria-label="Seguimiento KYB">
              @for (flag of flags(); track flag) { <li [class.attention]="attention(flag)">{{ labels[flag] }}</li> }
            </ul>
          } @else { <p>Expediente KYB al día.</p> }
        }
        <a class="button secondary small" [routerLink]="['/cumplimiento/kyb']" [queryParams]="{ cliente: clientId }">Abrir expediente KYB</a>
      </section>
    }`,
  styles: [`.kyb-summary { display: grid; gap: .5rem; padding: 1rem; margin-block-end: 1rem; }
    h3, p { margin: 0; } .flags { display: flex; flex-wrap: wrap; gap: .4rem; margin: 0; padding: 0; list-style: none; }
    .flags li { border: 1px solid var(--line); border-radius: 999px; padding: .1rem .6rem; font-size: .875rem; }
    .flags li.attention { font-weight: 650; } a { width: fit-content; }`]
})
export class ClientKybSummaryComponent extends ApiClient implements OnChanges {
  @Input({ required: true }) clientId = '';
  private readonly destroy = inject(DestroyRef);
  readonly allowed = inject(SessionService).hasPermission('clients.compliance.view');
  readonly labels = KYB_FLAG_LABELS;
  readonly summary = signal<KybDossier | null>(null);
  readonly failed = signal(false);
  readonly flags = signal<KybFlag[]>([]);
  attention(flag: KybFlag) { return KYB_ATTENTION.has(flag); }

  ngOnChanges(): void {
    if (!this.allowed || !this.clientId) return;
    this.failed.set(false);
    this.http.get<KybDossier>(`${this.base}/compliance/kyb/${this.clientId}`).pipe(takeUntilDestroyed(this.destroy)).subscribe({
      next: data => {
        this.summary.set(data);
        this.flags.set([...data.flags].sort((a, b) => Number(KYB_ATTENTION.has(b)) - Number(KYB_ATTENTION.has(a))));
      },
      error: () => this.failed.set(true)
    });
  }
}
