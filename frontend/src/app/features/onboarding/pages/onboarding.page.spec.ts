import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { map, of, throwError, Subject } from 'rxjs';
import { AccountsApi } from '../../accounts/accounts-api.service';
import { OrganizationApiService } from '../../organization/data-access/organization-api.service';
import { ReadinessApiService } from '../../readiness/data-access/readiness-api.service';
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
      imports: [OnboardingPage], providers: [provideRouter([]),
      { provide: AccountsApi, useValue: { availability: () => of({ commercial: { available: false } }) } },
      { provide: OrganizationApiService, useValue: { organizationSettings: () => of({ entityType: 'PERSON', identityLocked: true }) } },
      { provide: ReadinessApiService, useValue: { setupStatus: () => of({ cashModuleEnabled: false, items: [
        { key: 'loans.products', group: 'Préstamos', label: 'Productos', detail: 'Condiciones', severity: 'REQUIRED', status: 'PENDING', action: '/productos-prestamo' },
        { key: 'branch.main', group: 'Sucursales', label: 'Principal', severity: 'REQUIRED', status: 'OK' },
        { key: 'cash.registers', group: 'Caja', label: 'Caja', severity: 'REQUIRED', status: 'NOT_APPLICABLE', action: '/caja' },
        { key: 'company.taxId', group: 'Empresa', label: 'Documento', severity: 'RECOMMENDED', status: 'PENDING' }
      ] }) } }, { provide: OnboardingApiService, useValue: api },
      { provide: SessionService, useValue: { session: () => ({ subscription: { entitlements: { limits: { branches: 1 } } } }), moduleExcludedByPlan: () => false, hasPermission: () => true } }]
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
    expect(f.componentInstance.percent).toBe(50);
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
  it('finalizar u omitir pantallas no acredita requisitos operativos pendientes', () => {
    const state = initial();
    state.progress = { ...state.progress!, step: 'SUMMARY', reviewed: ['WELCOME','COMPANY','BRANCHES'], skipped: ['TEAM','SETTINGS'], completedAt: '2026-10-27T12:00:00Z' };
    api.status.and.returnValue(of(state));
    const f = mount();
    expect(f.componentInstance.percent).toBe(50);
    expect(f.componentInstance.stepStatus('TEAM')).toContain('Opcional');
    expect(f.componentInstance.canOpen('/caja')).toBeFalse();
  });
  it('persona física con identidad protegida no recibe instrucciones para convertirla en empresa', () => {
    const state = initial(); state.progress!.step = 'COMPANY'; api.status.and.returnValue(of(state));
    const f = mount();
    expect(f.nativeElement.textContent).toContain('Suscriptor: persona física');
    expect(f.nativeElement.textContent).toContain('identidad de facturación está protegida');
    expect(f.nativeElement.textContent).toContain('El ahorro sigue siendo opcional y requiere su propia habilitación');
    expect(f.nativeElement.querySelector('a[href^="/configuracion/empresa"]')?.getAttribute('href')).toContain('returnTo=');
  });
  it('empresa jurídica conserva la identidad directa sin solicitar otra institución', () => {
    const state = initial(); state.progress!.step = 'COMPANY'; api.status.and.returnValue(of(state));
    const organization = TestBed.inject(OrganizationApiService);
    const company = organization.organizationSettings().pipe(map(data => ({ ...data, entityType: 'COMPANY' as const })));
    spyOn(organization, 'organizationSettings').and.returnValue(company);
    const f = mount();
    expect(f.nativeElement.textContent).toContain('Suscriptor: empresa');
    expect(f.nativeElement.textContent).toContain('opera directamente');
  });
  it('volver a consultar reconoce datos persistidos sin escribir ni reiniciar la guía', () => {
    const f = mount(); const state = initial(); state.requirements.company = false;
    api.status.and.returnValue(of(state)); f.componentInstance.refreshOnReturn();
    expect(f.componentInstance.data?.requirements.company).toBeFalse();
    expect(api.update).not.toHaveBeenCalled();
  });
  it('sin permisos no ofrece acciones de módulos aunque el requisito esté pendiente', () => {
    const f = mount(); spyOn(f.componentInstance, 'has').and.returnValue(false);
    expect(f.componentInstance.canOpen('/productos-prestamo')).toBeFalse();
    expect(f.componentInstance.canOpen('/ruta-desconocida')).toBeFalse();
  });
  it('fallo de verificación operativa no se muestra como configuración completada', () => {
    spyOn(TestBed.inject(ReadinessApiService), 'setupStatus').and.returnValue(throwError(() => new Error('offline')));
    const f = mount();
    expect(f.nativeElement.textContent).toContain('Sin verificar');
    expect(f.nativeElement.querySelector('[role="progressbar"]')).toBeNull();
  });

  it('disponibilidad comercial de Cuentas no se infiere de los permisos', () => {
    const state = initial(); state.progress!.step = 'SETTINGS'; api.status.and.returnValue(of(state));
    const f = mount();
    expect(f.nativeElement.querySelector('a[href^="/configuracion/cuentas"]')).toBeNull();
    const accounts = TestBed.inject(AccountsApi);
    const available = accounts.availability().pipe(map(data => ({ ...data, commercial: { ...data.commercial, available: true } })));
    spyOn(accounts, 'availability').and.returnValue(available);
    f.componentInstance.load(); f.detectChanges();
    expect(f.nativeElement.querySelector('a[href^="/configuracion/cuentas"]')).not.toBeNull();
    expect(f.nativeElement.textContent).toContain('opcional');
  });
  it('una lectura fallida descarta el estado anterior en lugar de permitir avanzar con datos viejos', () => {
    const f = mount(); api.status.and.returnValue(throwError(() => new Error('offline')));
    f.componentInstance.load(); f.detectChanges();
    expect(f.componentInstance.data).toBeNull();
    expect(f.nativeElement.querySelector('.step-card')).toBeNull();
  });

  it('operadora pendiente reduce progreso y conserva la sección de regreso',()=>{
    const f=mount();const page=f.componentInstance;
    const item={key:'company.operator',group:'Empresa',label:'Institución operadora',detail:'Requiere revisión',severity:'REQUIRED' as const,status:'PENDING' as const,action:'/configuracion/cuentas'};
    page.readiness!.items.push(item);
    expect(page.percent).toBe(33);
    expect(page.canOpenItem(item)).toBeTrue();
    expect(page.itemParams(item)).toEqual({returnTo:'/configuracion-inicial',seccion:'habilitacion'});
    page.data!.facts.operatorSetupReady=false;
    expect(page.stepStatus('COMPANY')).toContain('institución operadora');
  });

  it('desde el resumen no ofrece finalizar si quedan pasos sin revisar y lleva a cada uno', () => {
    const state = initial();
    state.progress = { ...state.progress!, step: 'SUMMARY', revision: 3, reviewed: ['WELCOME', 'COMPANY'] };
    api.status.and.returnValue(of(state));
    const f = mount();
    const finish = Array.from(f.nativeElement.querySelectorAll('button') as NodeListOf<HTMLButtonElement>).find(b => b.textContent?.includes('Finalizar guía'))!;
    expect(finish.disabled).toBeTrue();
    const pending = f.nativeElement.querySelector('.pending-steps') as HTMLElement;
    expect(pending.textContent).toContain('Sucursales');
    expect(pending.textContent).toContain('Tu equipo');
    expect(pending.textContent).toContain('Preferencias iniciales');
    api.update.and.returnValue(of(state));
    (Array.from(pending.querySelectorAll('button')) as HTMLButtonElement[]).find(b => b.textContent?.includes('Sucursales'))!.click();
    expect(api.update).toHaveBeenCalledWith({ action: 'GO', step: 'BRANCHES', revision: 3 });
    // Con los obligatorios revisados y los opcionales omitidos sí se puede finalizar.
    const done = initial(); done.progress = { ...state.progress!, reviewed: ['WELCOME', 'COMPANY', 'BRANCHES'], skipped: ['TEAM', 'SETTINGS'] };
    api.status.and.returnValue(of(done));
    f.componentInstance.load(); f.detectChanges();
    expect(finish.disabled).toBeFalse();
    expect(f.nativeElement.querySelector('.pending-steps')).toBeNull();
  });
  it('volver a la pestaña actualiza sin vaciar la guía', () => {
    const f = mount();
    const late = new Subject<OnboardingStatus>();
    api.status.and.returnValue(late);
    f.componentInstance.refreshOnReturn(); f.detectChanges();
    expect(f.nativeElement.querySelector('.step-card')).not.toBeNull();
    expect(f.nativeElement.textContent).not.toContain('Consultando la configuración guardada');
    expect(f.nativeElement.querySelector('.step-card').getAttribute('aria-busy')).toBe('true');
    late.next(initial()); late.complete(); f.detectChanges();
    expect(f.nativeElement.querySelector('.step-card').getAttribute('aria-busy')).toBe('false');
  });
  it('si otra ventana avanzó la guía, trae lo guardado en lugar de pedir otra consulta manual', () => {
    const f = mount();
    const saved = initial(); saved.progress = { ...saved.progress!, step: 'BRANCHES', revision: 2, reviewed: ['WELCOME', 'COMPANY'] };
    api.update.and.returnValue(throwError(() => ({ status: 409, error: { code: 'ONBOARDING_CONFLICT', message: 'x' } })));
    api.status.and.returnValue(of(saved));
    f.componentInstance.act('NEXT', 'WELCOME'); f.detectChanges();
    expect(api.status).toHaveBeenCalledTimes(2);
    expect(f.componentInstance.step).toBe('BRANCHES');
    expect(f.nativeElement.textContent).toContain('se actualizó en otra ventana');
  });
});
