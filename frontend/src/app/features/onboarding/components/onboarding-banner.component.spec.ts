import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { signal } from '@angular/core';
import { of, Subject } from 'rxjs';
import { SessionService } from '../../../core/session.service';
import { OnboardingApiService } from '../data-access/onboarding-api.service';
import { OnboardingBannerComponent } from './onboarding-banner.component';
describe('OnboardingBannerComponent', () => {
  afterEach(() => TestBed.resetTestingModule());
  for(const scenario of ['new', 'completed', 'legacy', 'on-premises', 'unauthorized'] as const)
    it(`muestra aviso únicamente cuando corresponde: ${scenario}`, async () => {
      const status = jasmine.createSpy().and.returnValue(of({ progress: scenario === 'legacy' ? null : { completedAt: scenario === 'completed' ? '2026-10-15T12:00:00Z' : null } }));
      TestBed.configureTestingModule({
        imports: [OnboardingBannerComponent], providers: [provideRouter([]),
        { provide: SessionService, useValue: { session: signal({ deployment: { deploymentMode: scenario === 'on-premises' ? 'ON_PREMISES' : 'CLOUD' } }), hasPermission: () => scenario !== 'unauthorized' } },
        { provide: OnboardingApiService, useValue: { status, changed: new Subject<void>() } }]
      });
      const f = TestBed.createComponent(OnboardingBannerComponent);
      f.detectChanges();
      await f.whenStable();
      f.detectChanges();
      expect(Boolean(f.nativeElement.querySelector('aside'))).toBe(scenario === 'new');
      if(scenario === 'on-premises' || scenario === 'unauthorized')
        expect(status).not.toHaveBeenCalled();
    });
  it('ofrece regreso explícito incluso para una guía ya completada', async () => {
    TestBed.configureTestingModule({ imports: [OnboardingBannerComponent], providers: [provideRouter([]),
      { provide: SessionService, useValue: { session: signal({ deployment: { deploymentMode: 'CLOUD' } }), hasPermission: () => true } },
      { provide: OnboardingApiService, useValue: { status: () => of({ progress: { completedAt: '2026-10-27T12:00:00Z' } }), changed: new Subject<void>() } }
    ] });
    spyOnProperty(TestBed.inject(Router), 'url', 'get').and.returnValue('/perfil?returnTo=%2Fconfiguracion-inicial');
    const f = TestBed.createComponent(OnboardingBannerComponent); f.detectChanges(); await f.whenStable(); f.detectChanges();
    expect(f.nativeElement.textContent).toContain('Volver a primeros pasos');
  });

  for (const scenario of ['completed', 'in-progress'] as const)
    it(`al navegar, ${scenario === 'completed' ? 'una guía finalizada no se vuelve a consultar' : 'una guía en curso se sigue consultando'}`, async () => {
      const changed = new Subject<void>();
      const status = jasmine.createSpy().and.returnValue(of({ progress: { completedAt: scenario === 'completed' ? '2026-10-15T12:00:00Z' : null } }));
      TestBed.configureTestingModule({ imports: [OnboardingBannerComponent], providers: [provideRouter([{ path: '**', children: [] }]),
        { provide: SessionService, useValue: { session: signal({ organization: { id: 't1' }, user: { id: 'u1' }, deployment: { deploymentMode: 'CLOUD' } }), hasPermission: () => true } },
        { provide: OnboardingApiService, useValue: { status, changed } }] });
      const f = TestBed.createComponent(OnboardingBannerComponent); f.detectChanges(); await f.whenStable();
      const router = TestBed.inject(Router);
      await router.navigateByUrl('/clientes'); await router.navigateByUrl('/prestamos');
      expect(status).toHaveBeenCalledTimes(scenario === 'completed' ? 1 : 3);
      changed.next();
      expect(status).toHaveBeenCalledTimes(scenario === 'completed' ? 2 : 4);
    });
});
