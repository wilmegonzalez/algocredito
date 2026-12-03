import { EmptyStateComponent } from '../../../shared/ui/empty-state.component';
import { ChangeDetectionStrategy, Component, DestroyRef, OnInit, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { RouterLink } from '@angular/router';
import { ComplianceApiService } from '../data-access/compliance-api.service';
import type { RiskFollowUp } from '../domain/risk.models';

@Component({
  selector: 'app-risk-follow-up',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, EmptyStateComponent],
  template: `
    <section class="surface follow-up" aria-labelledby="risk-follow-up-title">
      <h2 id="risk-follow-up-title">Seguimiento de debida diligencia</h2>
      @if (loading()) { <p class="compliance-loading" role="status">Consultando pendientes…</p> }
      @if (error()) {
        <p class="notice error" role="alert">No se pudo consultar el seguimiento.</p>
        <button type="button" class="button secondary" (click)="load(page())">Reintentar</button>
      } @else if (!loading()) {
        <ul class="follow-up-list" role="list">
          @for (item of items(); track item.clientId) {
            <li>
              @if (item.partyType === 'COMPANY') {
                <a class="button ghost small" routerLink="/cumplimiento/kyb" [queryParams]="{ cliente: item.clientId }">{{ item.clientName }}</a>
              } @else {
                <a class="button ghost small" [routerLink]="['/cumplimiento/expedientes', item.clientId]">{{ item.clientName }}</a>
              }
              <ul class="signals" role="list">
                @if (item.kycPendingReview) { <li>Perfil pendiente de revisión</li> }
                @if (item.pendingReview) { <li>Evaluación pendiente de revisión</li> }
                @if (item.riskReviewDue) { <li>Revisión de riesgos requerida · {{ item.nextRiskReviewOn }}</li> }
                @if (item.kycReviewDue) { <li>Revisión KYC requerida · {{ item.nextKycReviewOn }}</li> }
                @if (item.returned) { <li>Evaluación devuelta para actualizar</li> }
                @if (item.matrixChanged) { <li>La matriz de la evaluación dejó de estar vigente</li> }
                @if (item.profileChanged) { <li>El perfil KYC cambió desde la última evaluación</li> }
                @if (item.documentExpired) { <li>Documento por renovar</li> }
              </ul>
            </li>
          } @empty { <li class="empty"><app-empty-state compact title="Sin pendientes de actualización" tone="POSITIVE" /></li> }
        </ul>
        @if (page() > 1 || hasMore()) {
          <nav aria-label="Páginas de seguimiento">
            <button type="button" class="button secondary small" (click)="load(page() - 1)" [disabled]="page() === 1">Anterior</button>
            <span>Página {{ page() }}</span>
            <button type="button" class="button secondary small" (click)="load(page() + 1)" [disabled]="!hasMore()">Siguiente</button>
          </nav>
        }
      }
    </section>
  `,
  styles: [`
    .follow-up { display: grid; gap: .75rem; padding: clamp(.8rem,2vw,1.25rem); min-width: 0; }
    .follow-up-list, .signals { list-style: none; padding: 0; margin: 0; }
    .follow-up-list > li:not(.empty) { padding: .6rem 0; border-block-start: 1px solid var(--border); }
    .signals { display: grid; gap: .25rem; padding-inline-start: .55rem; color: var(--text-neutral-muted); font-size: .875rem; }
    .follow-up .button { max-width: 100%; white-space: normal; }
    .follow-up h2, .follow-up p { margin: 0; }
    .follow-up > ul > li { overflow-wrap: anywhere; }
    nav { display: flex; flex-wrap: wrap; align-items: center; gap: .65rem; }
  `]
})
export class RiskFollowUpComponent implements OnInit {
  private readonly api = inject(ComplianceApiService);
  private readonly destroy = inject(DestroyRef);
  readonly items = signal<RiskFollowUp[]>([]);
  readonly page = signal(1);
  readonly hasMore = signal(false);
  readonly loading = signal(false);
  readonly error = signal(false);

  ngOnInit() { this.load(1); }

  load(page: number) {
    if (this.loading()) return;
    this.loading.set(true);
    this.error.set(false);
    this.api.riskFollowUp(page).pipe(takeUntilDestroyed(this.destroy)).subscribe({
      next: data => { this.items.set(data.items); this.hasMore.set(data.hasMore); this.page.set(page); this.loading.set(false); },
      error: () => { this.error.set(true); this.loading.set(false); }
    });
  }
}
