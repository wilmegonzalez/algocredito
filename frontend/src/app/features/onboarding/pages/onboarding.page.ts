import { Component, ChangeDetectorRef, DestroyRef, ElementRef, OnInit, ViewChild, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { finalize } from 'rxjs';
import { SessionService } from '../../../core/session.service';
import { PageHeaderComponent } from '../../../shared/ui/page-header.component';
import { apiErrorMessage } from '../../../shared/utils/ui-error';
import { OnboardingApiService } from '../data-access/onboarding-api.service';
import { ONBOARDING_STEPS, type OnboardingStep, type OnboardingCommand, type OnboardingStatus } from '../models/onboarding.models';
@Component({ standalone: true, imports: [RouterLink, PageHeaderComponent], templateUrl: './onboarding.page.html', styleUrl: './onboarding.page.scss' })
export class OnboardingPage implements OnInit {
  private readonly api = inject(OnboardingApiService);
  private readonly session = inject(SessionService);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly destroy = inject(DestroyRef);
  @ViewChild('stepTitle')
  private title?: ElementRef<HTMLElement>;
  readonly steps = ONBOARDING_STEPS;
  readonly labels: Record<OnboardingStep, string> = { WELCOME: 'Bienvenida', COMPANY: 'Tu empresa', BRANCHES: 'Sucursales', TEAM: 'Tu equipo', SETTINGS: 'Preferencias iniciales', SUMMARY: 'Todo a tu alcance' };
  data: OnboardingStatus | null = null;
  loading = true;
  busy = false;
  error = '';
  get step(): OnboardingStep { return this.data?.progress?.step ?? 'WELCOME'; }
  get index() { return this.steps.indexOf(this.step); }
  get completed() { return Boolean(this.data?.progress?.completedAt); }
  get percent() { return this.completed ? 100 : Math.round(new Set([...(this.data?.progress?.reviewed ?? []), ...(this.data?.progress?.skipped ?? [])]).size / 5 * 100); }
  get canContinue() { return this.step === 'COMPANY' ? this.data?.requirements.company : this.step === 'BRANCHES' ? this.data?.requirements.branches : true; }
  get optional() { return this.step === 'TEAM' || this.step === 'SETTINGS'; }
  get branchLimit() { return this.session.session()?.subscription?.entitlements?.limits.branches; }
  has(permission: string) { return this.session.hasPermission(permission); }
  reviewed(step: OnboardingStep) { return this.data?.progress?.reviewed.includes(step) || this.data?.progress?.skipped.some(item => item === step); }
  skipped(step: OnboardingStep) { return this.data?.progress?.skipped.some(item => item === step); }
  ngOnInit() { this.load(); }
  load() {
    this.loading = true;
    this.error = '';
    this.api.status().pipe(finalize(() => { this.loading = false; this.cdr.markForCheck(); }), takeUntilDestroyed(this.destroy))
      .subscribe({ next: data => { this.data = data; }, error: err => { this.error = apiErrorMessage(err, 'No pudimos consultar tu configuración.'); } });
  }
  act(action: OnboardingCommand['action'], step?: OnboardingStep) {
    if(this.busy)
      return;
    this.busy = true;
    this.error = '';
    this.api.update({ action, step, revision: this.data?.progress?.revision ?? 0 })
      .pipe(finalize(() => { this.busy = false; this.cdr.markForCheck(); }), takeUntilDestroyed(this.destroy))
      .subscribe({
        next: data => { this.data = data; this.cdr.detectChanges(); this.title?.nativeElement.focus(); }, error: err => {
          this.error = apiErrorMessage(err, 'No pudimos guardar el avance. Vuelve a consultar antes de continuar.');
        }
      });
  }
}
