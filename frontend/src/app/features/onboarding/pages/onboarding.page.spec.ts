import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { of, throwError, Subject } from 'rxjs';
import { OnboardingPage } from './onboarding.page';
import { OnboardingApiService } from '../data-access/onboarding-api.service';
import { SessionService } from '../../../core/session.service';
import type { OnboardingStatus } from '../models/onboarding.models';
const initial = (): OnboardingStatus => ({
  progress: { version: 1, revision: 0, step: 'WELCOME', reviewed: [], skipped: [], completedAt: null },
  facts: { name: 'Empresa de prueba', legalName: 'Empresa SRL', address: 'Calle 1', contactEmail: 'owner@example.test', contactPhone: '8095550100', taxId: '130862346', mainBranchName: 'Sucursal principal', activeBranches: 1, activeMembers: 1, activeOwners: 1, roles: 4 }, requirements: { company: true, branches: true, team: true }
});
describe('OnboardingPage', () => {
  let api: jasmine.SpyObj<OnboardingApiService>;
  beforeEach(() => {
    api = jasmine.createSpyObj<OnboardingApiService>('OnboardingApi', ['status', 'update']);
    api.status.and.returnValue(of(initial()));
    TestBed.configureTestingModule({
      imports: [OnboardingPage], providers: [provideRouter([]), { provide: OnboardingApiService, useValue: api },
      { provide: SessionService, useValue: { session: () => ({ subscription: { entitlements: { limits: { branches: 1 } } } }), hasPermission: () => true } }]
    });
  });
  afterEach(() => TestBed.resetTestingModule());
  function mount() { const fixture = TestBed.createComponent(OnboardingPage); fixture.detectChanges(); return fixture; }
  it('primera entrada muestra bienvenida y avanzar guarda en backend', () => {
    const state = initial();
    state.progress = { ...state.progress!, step: 'COMPANY', revision: 1, reviewed: ['WELCOME'] };
    api.update.and.returnValue(of(state));
    const f = mount();
    expect(f.nativeElement.textContent).toContain('Empresa de prueba');
    f.componentInstance.act('NEXT', 'WELCOME');
    f.detectChanges();
    expect(api.update).toHaveBeenCalledWith({ action: 'NEXT', step: 'WELCOME', revision: 0 });
    expect(f.nativeElement.textContent).toContain('Completa únicamente lo que falta');
    expect(f.componentInstance.percent).toBe(20);
  });
  it('reanuda lo guardado en otra sesión y no pide volver a crear sucursal', () => {
    const state = initial();
    state.progress!.step = 'BRANCHES';
    state.progress!.reviewed = ['WELCOME', 'COMPANY'];
    api.status.and.returnValue(of(state));
    const f = mount();
    expect(f.nativeElement.textContent).toContain('Sucursal principal');
    expect(f.nativeElement.textContent).toContain('ya se creó');
    expect(api.update).not.toHaveBeenCalled();
    expect(f.componentInstance.branchLimit).toBe(1);
  });
  it('empresa existente solo inicia si la persona lo solicita', () => {
    api.status.and.returnValue(of({ ...initial(), progress: null }));
    const f = mount();
    expect(api.update).not.toHaveBeenCalled();
    expect(f.nativeElement.textContent).toContain('Comenzar la guía');
  });
  it('empresa completada muestra resumen sin otra finalización', () => {
    const state = initial();
    state.progress = { ...state.progress!, step: 'SUMMARY', completedAt: '2026-10-15T12:00:00Z' };
    api.status.and.returnValue(of(state));
    const f = mount();
    expect(f.nativeElement.textContent).toContain('Tu guía está completada');
    expect(f.nativeElement.textContent).not.toContain('Finalizar guía');
  });
  it('datos faltantes bloquean continuar pero permiten salir al panel', () => {
    const state = initial();
    state.progress!.step = 'COMPANY';
    state.requirements.company = false;
    state.facts.address = null;
    api.status.and.returnValue(of(state));
    const f = mount();
    const buttons = Array.from(f.nativeElement.querySelectorAll('button')) as HTMLButtonElement[];
    expect(buttons.find(button => button.textContent?.includes('Guardar y continuar'))?.disabled).toBeTrue();
    expect(f.nativeElement.querySelector('a[href="/inicio"]')).not.toBeNull();
  });
  it('solo los pasos opcionales muestran la omisión y se guarda sin alterar usuarios', () => {
    const state = initial();
    state.progress!.step = 'TEAM';
    api.status.and.returnValue(of(state));
    api.update.and.returnValue(of({ ...state, progress: { ...state.progress!, step: 'SETTINGS', revision: 1, skipped: ['TEAM'] } }));
    const f = mount();
    expect(f.nativeElement.textContent).toContain('Hacerlo después');
    f.componentInstance.act('SKIP', 'TEAM');
    expect(api.update).toHaveBeenCalledWith({ action: 'SKIP', step: 'TEAM', revision: 0 });
  });
  it('no permite doble envío ni oculta errores de concurrencia', () => {
    const pending = new Subject<OnboardingStatus>();
    api.update.and.returnValue(pending);
    const f = mount();
    f.componentInstance.act('NEXT', 'WELCOME');
    f.componentInstance.act('NEXT', 'WELCOME');
    expect(api.update).toHaveBeenCalledTimes(1);
    pending.error({ error: { message: 'La configuración se actualizó en otra ventana.' } });
    f.detectChanges();
    expect(f.nativeElement.textContent).toContain('otra ventana');
    expect(f.componentInstance.busy).toBeFalse();
  });
  it('un fallo de lectura deja reintentar sin fingir que no hay progreso', () => {
    api.status.and.returnValue(throwError(() => new Error('offline')));
    const f = mount();
    expect(f.nativeElement.querySelector('[role="alert"]')).not.toBeNull();
    expect(api.update).not.toHaveBeenCalled();
  });
});
