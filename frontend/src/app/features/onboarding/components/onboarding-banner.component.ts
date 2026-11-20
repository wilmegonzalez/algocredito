import { Component, ChangeDetectorRef, DestroyRef, inject } from '@angular/core';
import { toObservable, takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Router, RouterLink, NavigationEnd } from '@angular/router';
import { catchError, filter, map, merge, of, switchMap } from 'rxjs';
import { SessionService } from '../../../core/session.service';
import { OnboardingApiService } from '../data-access/onboarding-api.service';
import type { OnboardingStatus } from '../models/onboarding.models';
@Component({
  selector: 'app-onboarding-banner', standalone: true, imports: [RouterLink],
  template: `@if (returning && !inWizard) {<p><a class="button secondary small" routerLink="/configuracion-inicial">Volver a primeros pasos</a></p>}
 @else if (status?.progress && !status.progress.completedAt && !inWizard) {
  <aside class="onboarding-banner" aria-label="Configuración inicial pendiente">
   <div><strong>Prepara tu empresa a tu ritmo</strong><p>Tus avances están guardados. Continúa cuando quieras.</p></div>
   <a class="button secondary small" routerLink="/configuracion-inicial">Continuar configuración</a>
  </aside>
 }`,
  styles: [`:host {display:block}.onboarding-banner {display:flex;align-items:center;justify-content:space-between;gap:12px;padding:14px 18px;margin-bottom:18px;border:1px solid var(--border-accent-soft);border-radius:14px;background:var(--bg-accent-subtle)}strong{color:var(--text-accent-strong);font-size:14px}p{margin:3px 0 0;color:var(--text-neutral-muted);font-size:12px}@media(max-width:620px){.onboarding-banner{align-items:flex-start;flex-direction:column}}`]
})
export class OnboardingBannerComponent {
  private readonly session = inject(SessionService);
  private readonly router = inject(Router);
  private readonly api = inject(OnboardingApiService);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly destroy = inject(DestroyRef);
  status: OnboardingStatus | null = null;
  get returning() { return this.router.parseUrl(this.router.url).queryParams['returnTo'] === '/configuracion-inicial'; }
  get inWizard() { return this.router.url.split('?')[0] === '/configuracion-inicial'; }
  constructor() {
    // Una guía finalizada (o nunca iniciada) no cambia al navegar: se deja de
    // consultar en cada pantalla y solo se vuelve a mirar al cambiar de sesión
    // o cuando la propia guía guarda un avance.
    let settledFor = '';
    const identity = () => { const current = this.session.session(); return current ? `${current.organization?.id}:${current.user?.id}` : ''; };
    merge(toObservable(this.session.session), this.api.changed.pipe(map(() => 'changed' as const)),
      this.router.events.pipe(filter(event => event instanceof NavigationEnd), filter(() => settledFor !== identity())))
      .pipe(switchMap(trigger => {
        if (trigger === 'changed') settledFor = '';
        return this.session.session()?.deployment?.deploymentMode === 'CLOUD' && this.session.hasPermission('organization.manage')
          ? this.api.status().pipe(catchError(() => of(null))) : of(null);
      }), takeUntilDestroyed(this.destroy))
      .subscribe(status => {
        this.status = status;
        settledFor = status && (!status.progress || status.progress.completedAt) ? identity() : '';
        this.cdr.markForCheck();
      });
  }
}
