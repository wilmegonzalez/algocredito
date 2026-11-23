import { HttpClientTestingModule } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { SubscriptionPage } from './subscription.page';
import { SubscriptionApiService } from '../data-access/subscription-api.service';
import { SessionService } from '../../../core/session.service';
import { ConfirmationService } from '../../../core/confirmation.service';
import { ToastService } from '../../../core/toast.service';
import { AlgoBackPaymentApiService } from '../data-access/algoback-payment-api.service';
import type {
  AlgoBackBillingOverview, BillingOverview, SubscriptionDetails, SubscriptionPlan
} from '../models/subscription.models';
import { of, Subject, throwError } from 'rxjs';

/*
 * Los precios definitivos de la 110: dólares, mensual y anual.
 *
 * El anual se guarda como total del año y el equivalente mensual se divide
 * aquí. Guardar los dos números dejaba que se contradijeran, y la tarjeta
 * mostraría un ahorro que no cuadra con el precio de al lado.
 */
const PLANES: SubscriptionPlan[] = [
  {
    id: '00000000-0000-4000-8000-000000000001',
    code: 'ESSENTIAL', name: 'Esencial', currency: 'USD',
    priceMonthly: 12, priceYearly: 120,
    maxUsers: 2, maxActiveLoans: 500, maxClients: 500, maxLoanProducts: 3,
    maxBranches: 1, includedModules: [], features: []
  },
  {
    id: '00000000-0000-4000-8000-000000000002',
    code: 'PROFESSIONAL', name: 'Profesional', currency: 'USD',
    priceMonthly: 24, priceYearly: 240,
    maxUsers: 8, maxActiveLoans: 5000, maxClients: 5000, maxLoanProducts: 15,
    maxBranches: 5,
    includedModules: ['collections', 'portfolio', 'cash'],
    features: []
  },
  {
    id: '00000000-0000-4000-8000-000000000003',
    code: 'ADVANCED', name: 'Avanzado', currency: 'USD',
    priceMonthly: 39, priceYearly: 390,
    maxUsers: 20, maxActiveLoans: 15000, maxClients: 15000,
    maxLoanProducts: 40, maxBranches: 12,
    includedModules: [
      'collections', 'portfolio', 'cash', 'accounting', 'employees', 'payroll'
    ],
    features: []
  },
  {
    id: '00000000-0000-4000-8000-000000000004',
    code: 'ENTERPRISE', name: 'Empresarial', currency: 'USD',
    priceMonthly: 69, priceYearly: 690,
    maxUsers: null, maxActiveLoans: null, maxClients: null,
    maxLoanProducts: null, maxBranches: null,
    includedModules: [
      'collections', 'portfolio', 'cash', 'accounting', 'employees', 'payroll'
    ],
    features: []
  }
];

function suscripcion(patch: Partial<SubscriptionDetails> = {}): SubscriptionDetails {
  return {
    status: 'ACTIVE',
    trialStartsAt: '2026-09-01T00:00:00Z',
    trialEndsAt: null,
    currentPeriodEndsAt: '2026-10-01T00:00:00Z',
    planCode: 'ESSENTIAL', planName: 'Esencial',
    priceMonthly: 12, priceYearly: 120, currency: 'USD',
    canWrite: true, readOnlyReason: null, daysRemaining: 20,
    trialLoanUsage: { used: 0, limit: 5, remaining: 5 },
    minimumPaidPlan: null,
    maxUsers: 2, maxActiveLoans: 500, maxClients: 500, maxLoanProducts: 3,
    maxBranches: 1, includedModules: [], features: [],
    userCount: 1, activeLoanCount: 40, clientCount: 30, branchCount: 1,
    loanProductCount: 3,
    moduleUpgrades: {
      accounting: { code: 'ADVANCED', name: 'Avanzado' },
      collections: { code: 'PROFESSIONAL', name: 'Profesional' }
    },
    planRestrictions: {
      active: true,
      blockedModules: ['accounting', 'collections'],
      scope: 'PLAN',
      limits: {
        loans: 500, clients: 500, branches: 1, users: 2, loanProducts: 3
      }
    },
    ...patch
  };
}

const FACTURACION: AlgoBackBillingOverview = {
  authority: 'ALGOBACK',
  provisioningStatus: 'READY',
  subscriptionLinked: true,
  state: 'activa',
  plan: 'esencial',
  cycle: 'mensual',
  nextBillingOn: '2026-10-15',
  recurringCard: 'VISA •••• 4242',
  freshness: 'FRESH'
};

describe('suscripción interna real',()=>{
  afterEach(()=>TestBed.resetTestingModule());
  const internalBilling:AlgoBackBillingOverview={...FACTURACION,billingMode:'INTERNAL',
    plan:'internal_full',amount:0,nextBillingOn:null,recurringCard:null};
  const internalDetails=()=>suscripcion({planCode:'INTERNAL_FULL',planName:'Acceso interno',
    priceMonthly:0,priceYearly:0,currentPeriodEndsAt:null,
    maxUsers:null,maxClients:null,maxBranches:null,maxActiveLoans:null,maxLoanProducts:null,
    includedModules:PLANES[3]!.includedModules,
    planRestrictions:{active:true,blockedModules:[],scope:'PLAN',
      limits:{loans:null,clients:null,branches:null,users:null,loanProducts:null}}});
  it('muestra acceso y uso ilimitado sin oferta, selector, tarjetas o renovación',()=>{
    const fixture=montar(internalDetails(),internalBilling);
    const html=fixture.nativeElement as HTMLElement;
    expect(html.textContent).toContain('Acceso interno');
    for (const text of ['Planes disponibles','Elegir plan','Cancelar suscripción','Gratis',
      'Próximo cobro','Pagar ahora','Ciclo']) expect(html.textContent).not.toContain(text);
    expect(html.querySelector('app-algoback-payment-methods')).toBeNull();
    expect(fixture.componentInstance.quotas.every(quota=>quota.limit===null)).toBeTrue();
    expect(fixture.componentInstance.blockedModules).toEqual([]);
  });
  it('no ejecuta acciones comerciales aunque se invoquen métodos directamente',async()=>{
    const fixture=montar(internalDetails(),{...internalBilling,canChargeNow:true});
    const page=fixture.componentInstance;page.paymentMethodAvailability='AVAILABLE';
    const confirm=spyOn(TestBed.inject(ConfirmationService),'ask').and.resolveTo(true);
    expect(page.canSelectPaidPlan).toBeFalse();expect(page.canCancelRenewal).toBeFalse();
    await page.changePlan(PLANES[0]!);await page.cancelPlan();await page.resumePlan();await page.chargeNow();
    expect(confirm).not.toHaveBeenCalled();
    const api=TestBed.inject(SubscriptionApiService);
    spyOn(api,'billing').and.returnValue(of({...FACTURACION,billingMode:'COMMERCIAL'}));
    spyOn(api,'subscription').and.returnValue(of(suscripcion()));
    page.load();page.paymentMethodAvailability='AVAILABLE';fixture.detectChanges();
    expect(page.canSelectPaidPlan).toBeFalse();expect(page.canCancelRenewal).toBeTrue();
    expect(page.planSelectionMessage).toContain('confirmar previamente los importes');
    expect((fixture.nativeElement as HTMLElement).textContent).toContain('Planes disponibles');
  });
  it('revocado conserva modo consulta sin anunciar un plan gratuito o reactivación comercial',()=>{
    const fixture=montar({...internalDetails(),status:'CANCELLED',canWrite:false,
      minimumPaidPlan:{code:'INTERNAL_FULL',name:'Acceso interno',priceMonthly:0}},
      {...internalBilling,state:'cancelada'});
    const text=(fixture.nativeElement as HTMLElement).textContent??'';
    expect(text).toContain('Acceso interno inactivo');
    expect(text).not.toContain('Plan mínimo disponible');expect(text).not.toContain('US$');
    expect(fixture.componentInstance.canResumeSubscription).toBeFalse();
  });
});

describe('estados locales de Suscripción', () => {
  it('abre la sección de tarjetas antes del modal iniciado desde contratación', async () => {
    const fixture=montar(suscripcion({status:'TRIALING',planCode:'TRIAL'}), {
      authority:'ALGOBACK',provisioningStatus:'TENANT_CREATED',subscriptionLinked:false,freshness:'ABSENT'});
    const disclosure=fixture.nativeElement.querySelector('.payment-disclosure') as HTMLDetailsElement;
    expect(disclosure.hidden).toBeTrue();
    await fixture.whenStable();
    await fixture.componentInstance.openPaymentMethods();
    await fixture.whenStable();fixture.detectChanges();
    expect(disclosure.hidden).toBeFalse();
    expect(fixture.nativeElement.querySelector('[role="dialog"]')).not.toBeNull();
    fixture.destroy();
  });
  it('solo errores recuperables AlgoBack ofrecen Reintentar', () => {
    const fixture = montar(suscripcion());
    const api = TestBed.inject(SubscriptionApiService);
    spyOn(api, 'billing').and.returnValue(throwError(() => ({ status:503, error:{code:'ALGOBACK_UNAVAILABLE'} })));
    fixture.componentInstance.load(); fixture.detectChanges();
    expect(fixture.componentInstance.uiState).toBe('REMOTE_ERROR');
    expect(fixture.nativeElement.textContent).toContain('Reintentar');
    (api.billing as jasmine.Spy).and.returnValue(throwError(() => ({ status:401, error:{code:'ALGOBACK_UNAUTHORIZED'} })));
    fixture.componentInstance.load(); fixture.detectChanges();
    expect(fixture.componentInstance.uiState).toBe('CONFIGURATION_ERROR');
    expect(fixture.nativeElement.textContent).not.toContain('Reintentar');
  });
  it('Reintentar vuelve a pedir el catálogo a AlgoBack; la carga normal usa el cacheado', () => {
    const fixture = montar(suscripcion());
    const api = TestBed.inject(SubscriptionApiService);
    const cached = spyOn(api, 'plans').and.returnValue(of(PLANES));
    const refreshed = spyOn(api, 'refreshPlans').and.returnValue(of([{ ...PLANES[0]!, priceMonthly: 10 }]));
    fixture.componentInstance.load();
    expect(cached).toHaveBeenCalledTimes(1);
    expect(refreshed).not.toHaveBeenCalled();
    spyOn(api, 'billing').and.returnValue(throwError(() => ({ status:503, error:{code:'ALGOBACK_UNAVAILABLE'} })));
    fixture.componentInstance.load(); fixture.detectChanges();
    (api.billing as jasmine.Spy).and.returnValue(of(FACTURACION));
    const boton = [...(fixture.nativeElement as HTMLElement).querySelectorAll('button')]
      .find(item => item.textContent?.includes('Reintentar'))!;
    boton.click();
    expect(refreshed).toHaveBeenCalledTimes(1);
    expect(fixture.componentInstance.plans[0]!.priceMonthly).toBe(10);
  });
  it('Reintentar sin AlgoBack no pide refresh del catálogo', () => {
    const fixture = montar(suscripcion(), { authority:'LOCAL', state:'LOCAL_DISABLED', simulation:null });
    const api = TestBed.inject(SubscriptionApiService);
    const refreshed = spyOn(api, 'refreshPlans').and.callThrough();
    fixture.componentInstance.load(true);
    expect(refreshed).not.toHaveBeenCalled();
  });
  it('prueba sin suscripción remota: método de pago disponible y sin exigir identificación fiscal', () => {
    const fixture = montar(suscripcion({ status: 'TRIALING' }), {
      authority: 'ALGOBACK', provisioningStatus: 'TENANT_CREATED',
      subscriptionLinked: false, freshness: 'ABSENT'
    });
    const html = fixture.nativeElement as HTMLElement;
    expect(html.querySelector('app-algoback-payment-methods')).not.toBeNull();
    expect(html.textContent).not.toContain('Completa la identificación del titular');
    expect(html.textContent).not.toContain('persona física pendiente');
  });
  it('LOCAL muestra aviso neutral sin error ni Reintentar', () => {
    const fixture = montar(suscripcion(), { authority:'LOCAL', state:'LOCAL_DISABLED', simulation:null });
    const html = fixture.nativeElement as HTMLElement;
    expect(html.textContent).toContain('La facturación con AlgoBack no está habilitada.');
    expect(html.textContent).not.toContain('Reintentar');
    expect(html.querySelector('.load-error')).toBeNull();
    expect(html.querySelector('app-algoback-payment-methods')).toBeNull();
  });
  it('ON_PREMISES evita consultar suscripción y planes', () => {
    const fixture = montar(suscripcion(), { authority:'LOCAL', state:'ON_PREMISES_DISABLED', simulation:null });
    expect(fixture.componentInstance.subscription).toBeNull();
    expect(fixture.componentInstance.plans).toEqual([]);
    expect(fixture.nativeElement.textContent).toContain('Instalación propia');
    expect(fixture.nativeElement.textContent).not.toContain('Reintentar');
  });
  it('selector DEV aplica los cuatro planes por backend sin payment-session', () => {
    const fixture = montar(suscripcion(), { authority:'LOCAL', state:'LOCAL_DEV_SIMULATION', simulation:null });
    const api = TestBed.inject(SubscriptionApiService);
    const simulate = spyOn(api, 'simulate').and.returnValue(of({}));
    const payment = spyOn(api, 'paymentSession');
    for (const plan of ['ESSENTIAL','PROFESSIONAL','ADVANCED','ENTERPRISE'] as const) {
      fixture.componentInstance.simulation.plan = plan;
      fixture.componentInstance.applySimulation();
      expect(simulate.calls.mostRecent().args[0]).toEqual(jasmine.objectContaining({plan}));
    }
    expect(payment).not.toHaveBeenCalled();
    expect(fixture.nativeElement.querySelector('app-algoback-payment-methods')).toBeNull();
  });
});

function montar(detalle: SubscriptionDetails, billing: BillingOverview = FACTURACION, canManage = true) {
  const remote = jasmine.createSpyObj<AlgoBackPaymentApiService>('AlgoBackPaymentApiService', [
    'setSession', 'clear', 'listPaymentMethods', 'addPaymentMethod', 'threeDsStatus',
    'continueThreeDs', 'makeDefault'
  ]);
  remote.listPaymentMethods.and.resolveTo([{id:31,brand:'Visa',last4:'0747',isDefault:true,isVerified:true}]);
  TestBed.configureTestingModule({
    imports: [SubscriptionPage, HttpClientTestingModule],
    providers: [
      {
        provide: SubscriptionApiService,
        useValue: {
          subscription: () => of(detalle),
          plans: () => of(PLANES),
          refreshPlans: () => of(PLANES),
          billing: () => of(billing.authority==='ALGOBACK'
            ? {...billing,paymentMethodCheck:billing.paymentMethodCheck??{chargeable:true,methodId:31}} : billing),
          previewPlan: (planId:string, cycle:'MONTHLY'|'YEARLY') => {
            const plan=PLANES.find(item=>item.id===planId)!;
            return of({...billing,selectionPreview:{mode:'CREATE',canSubmit:true,blockedReason:null,
              planId,planName:plan.name,cycle,baseAmount:cycle==='YEARLY'?plan.priceYearly:plan.priceMonthly,
              currency:'USD',taxAmount:null,totalAmount:null,firstChargeOn:null,renewalOn:null,
              methodId:7,paymentMethod:'Visa ****0747'}});
          },
          simulate: () => of({}),
          paymentSession: () => of({ token:'test-only', expiresAt:new Date(Date.now() + 60_000).toISOString(), modalBaseUrl:'https://example.test' }),
          algoBackPayments: () => of({ items: [], page: 1, limit: 20, total: 0, stale: false }),
          chargeFirstSubscription: () => of({ outcome: 'APPROVED' }),
          changePlan: () => of(FACTURACION),
          cancelPlan: () => of(FACTURACION),
          reconcileAlgoBackBilling: () => of(FACTURACION),
          resumePlan: () => of(FACTURACION)
        }
      },
      {
        provide: SessionService,
        useValue: { session: () => null, save: () => undefined, hasPermission: () => canManage }
      },
      { provide: AlgoBackPaymentApiService, useValue: remote }
    ]
  });
  const fixture = TestBed.createComponent(SubscriptionPage);
  fixture.detectChanges();
  return fixture;
}

describe('SubscriptionPage', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('a verified chargeable card enables plans automatically while the cards disclosure stays closed', async () => {
    const fixture=montar(suscripcion({status:'TRIALING',planCode:'TRIAL'}),{
      authority:'ALGOBACK',provisioningStatus:'TENANT_CREATED',subscriptionLinked:false,freshness:'ABSENT'});
    expect(fixture.componentInstance.canSelectPaidPlan).toBeFalse();
    await fixture.whenStable();fixture.detectChanges();
    expect(fixture.componentInstance.canSelectPaidPlan).toBeTrue();
    expect((fixture.nativeElement.querySelector('#subscription-panel-methods') as HTMLElement).hidden).toBeTrue();
    expect(fixture.nativeElement.querySelector('[role="dialog"]')).toBeNull();
    expect(fixture.nativeElement.textContent).not.toContain('Revisar método de pago');
    expect(fixture.nativeElement.textContent).not.toContain('Consulta con AlgoBack');
  });

  it('read-only users cannot request payment sessions or select plans', async () => {
    const fixture=montar(suscripcion(),FACTURACION,false);
    const request=spyOn(TestBed.inject(SubscriptionApiService),'paymentSession');
    await fixture.whenStable();fixture.detectChanges();
    fixture.componentInstance.paymentMethodAvailabilityChanged('AVAILABLE');
    expect(fixture.componentInstance.canSelectPaidPlan).toBeFalse();
    expect(fixture.nativeElement.textContent).not.toContain('Administrar tarjetas');
    expect(request).not.toHaveBeenCalled();
  });

  it('muestra los precios en la moneda del plan, no en la de la cartera', () => {
    const page = montar(suscripcion()).componentInstance;
    // Un prestamista dominicano cobra en pesos y paga la suscripción en
    // dólares: mostrar «RD$ 12.00» donde hay doce dólares confunde las dos.
    expect(page.money(12)).toContain('US$');
    expect(page.money(12)).not.toContain('RD$');
  });

  it('muestra ITBIS y habilita pagar ahora solo con tarjeta y estado remoto confirmado', () => {
    const ready={...FACTURACION,canChargeNow:true,
      chargeStatus:{failedAttempts:0,lastError:null,lastPaymentStatus:null}};
    const fixture=montar(suscripcion(),ready);
    expect(fixture.nativeElement.textContent).toContain('ITBIS 18%');
    const chargeButtons=()=>[...(fixture.nativeElement as HTMLElement).querySelectorAll('button')]
      .filter(button=>button.textContent?.trim()==='Pagar ahora');
    expect(chargeButtons().length).toBe(1);
  });

  it('no expone TENANT_CREATED y explica que aún no hay suscripción comercial', () => {
    const fixture = montar(suscripcion({ status: 'TRIALING' }), {
      authority: 'ALGOBACK', provisioningStatus: 'TENANT_CREATED',
      subscriptionLinked: false, freshness: 'ABSENT'
    });
    const text = (fixture.nativeElement as HTMLElement).textContent ?? '';
    expect(text).not.toContain('TENANT_CREATED');
    expect(text).toContain('TU PERÍODO DE PRUEBA');
    expect(text).toContain('Prueba activa');
    expect(text).toContain('Al terminar la prueba');
  });

  it('muestra cancelar renovación para una suscripción activa, lista y confirmada recientemente', () => {
    const fixture = montar(suscripcion(), FACTURACION);
    expect(fixture.nativeElement.textContent).toContain('Cancelar suscripción');
  });

  it('muestra reactivar y la cancelación programada, no cancelar renovación', () => {
    const fixture = montar(suscripcion(), { ...FACTURACION, state: 'cancelada_pendiente' });
    expect(fixture.nativeElement.textContent).not.toContain('Cancelar suscripción');
    expect(fixture.nativeElement.textContent).toContain('Reactivar suscripción');
    expect(fixture.nativeElement.textContent).toContain('Cancelación programada');
  });

  it('permite reactivar una suscripción suspendida, no cancelar renovación', () => {
    const fixture = montar(suscripcion(), { ...FACTURACION, state: 'suspendida' });
    expect(fixture.nativeElement.textContent).not.toContain('Cancelar suscripción');
    expect(fixture.nativeElement.textContent).toContain('Reactivar suscripción');
  });

  it('sin suscripción no muestra cancelar renovación', () => {
    const fixture = montar(suscripcion({ status: 'TRIALING' }), {
      authority: 'ALGOBACK', provisioningStatus: 'TENANT_CREATED',
      subscriptionLinked: false, freshness: 'ABSENT'
    });
    expect(fixture.nativeElement.textContent).not.toContain('Cancelar suscripción');
  });

  it('con lectura obsoleta oculta cancelar renovación', () => {
    const fixture = montar(suscripcion(), { ...FACTURACION, freshness: 'STALE' });
    expect(fixture.nativeElement.textContent).not.toContain('Cancelar suscripción');
  });

  it('suscripción cancelada no muestra acciones de renovación', () => {
    const fixture = montar(suscripcion({ status: 'CANCELED' }), {
      ...FACTURACION, state: 'cancelada'
    });
    expect(fixture.nativeElement.textContent).not.toContain('Cancelar suscripción');
    expect(fixture.nativeElement.textContent).not.toContain('Reactivar suscripción');
  });

  it('sin tarjeta bloquea Elegir plan y ofrece agregar un método', () => {
    const fixture = montar(suscripcion({ status: 'TRIALING', planCode: 'TRIAL' }), {
      authority: 'ALGOBACK', provisioningStatus: 'TENANT_CREATED',
      subscriptionLinked: false, freshness: 'ABSENT'
    });
    fixture.componentInstance.paymentMethodAvailabilityChanged('NONE');
    fixture.detectChanges();
    const buttons = [...(fixture.nativeElement as HTMLElement).querySelectorAll('.plan-card button')]
      .filter(button => button.textContent?.includes('Elegir plan')) as HTMLButtonElement[];
    expect(buttons.length).toBeGreaterThan(0);
    expect(buttons.every(button => button.disabled)).toBeTrue();
    expect(fixture.nativeElement.textContent).toContain('Para contratar un plan, primero debes registrar una tarjeta.');
    expect(fixture.nativeElement.textContent).toContain('Agregar tarjeta');
  });

  it('habilita Elegir plan con método activo aunque no sea el predeterminado', () => {
    const fixture = montar(suscripcion({ status: 'TRIALING', planCode: 'TRIAL' }), {
      authority: 'ALGOBACK', provisioningStatus: 'TENANT_CREATED',
      subscriptionLinked: false, freshness: 'ABSENT'
    });
    fixture.componentInstance.paymentMethodAvailabilityChanged('AVAILABLE');
    fixture.detectChanges();
    const buttons = [...(fixture.nativeElement as HTMLElement).querySelectorAll('.plan-card button')]
      .filter(button => button.textContent?.includes('Elegir plan')) as HTMLButtonElement[];
    expect(buttons.every(button => !button.disabled)).toBeTrue();
  });

  it('refresca #13 justo antes de contratar y deja que backend confirme aptitud con #21', async () => {
    const fixture = montar(suscripcion({ status: 'TRIALING', planCode: 'TRIAL' }), {
      authority: 'ALGOBACK', provisioningStatus: 'TENANT_CREATED',
      subscriptionLinked: false, freshness: 'ABSENT'
    });
    await fixture.whenStable();
    const page = fixture.componentInstance;
    page.paymentMethodAvailabilityChanged('AVAILABLE');
    spyOn(TestBed.inject(ConfirmationService), 'ask').and.resolveTo(true);
    const api = TestBed.inject(SubscriptionApiService);
    spyOn(api,'billing').and.returnValue(of({...FACTURACION,paymentMethodCheck:{chargeable:true,methodId:7}}));
    const paymentSession = spyOn(api, 'paymentSession').and.returnValue(of({
      token: 'sp_ephemeral_unit_test', expiresAt: new Date(Date.now() + 60_000).toISOString(),
      modalBaseUrl: 'https://billing.example.test'
    }));
    const changePlan = spyOn(api, 'changePlan').and.returnValue(of(FACTURACION));
    const remote = TestBed.inject(AlgoBackPaymentApiService) as jasmine.SpyObj<AlgoBackPaymentApiService>;
    remote.listPaymentMethods.and.resolveTo([
      { id: 7, brand: 'Visa', last4: '0747', isDefault: false, isVerified:true }
    ]);

    await page.changePlan(PLANES[1]!);
    expect(paymentSession).toHaveBeenCalledOnceWith('elegir_tarjeta');
    expect(remote.listPaymentMethods).toHaveBeenCalled();
    expect(changePlan).toHaveBeenCalledOnceWith(PLANES[1]!.id, 'MONTHLY',
      {baseAmount:24,firstChargeOn:null,methodId:7});
    expect(remote.clear).toHaveBeenCalled();
  });

  it('no crea una suscripción si la lista fresca de AlgoBack no tiene métodos activos', async () => {
    const fixture = montar(suscripcion({ status: 'TRIALING', planCode: 'TRIAL' }), {
      authority: 'ALGOBACK', provisioningStatus: 'TENANT_CREATED',
      subscriptionLinked: false, freshness: 'ABSENT'
    });
    await fixture.whenStable();
    const page = fixture.componentInstance;
    page.paymentMethodAvailabilityChanged('AVAILABLE');
    spyOn(TestBed.inject(ConfirmationService), 'ask').and.resolveTo(true);
    const api = TestBed.inject(SubscriptionApiService);
    spyOn(api, 'paymentSession').and.returnValue(of({
      token: 'sp_ephemeral_unit_test', expiresAt: new Date(Date.now() + 60_000).toISOString(),
      modalBaseUrl: 'https://billing.example.test'
    }));
    const changePlan = spyOn(api, 'changePlan').and.returnValue(of(FACTURACION));
    const remote = TestBed.inject(AlgoBackPaymentApiService) as jasmine.SpyObj<AlgoBackPaymentApiService>;
    remote.listPaymentMethods.and.resolveTo([]);

    await page.changePlan(PLANES[1]!);
    expect(changePlan).not.toHaveBeenCalled();
    expect(page.paymentMethodAvailability).toBe('NONE');
  });

  it('permite continuar con métodos activos sin predeterminada y deja el vencimiento a la validación S2S #21', async () => {
    const fixture = montar(suscripcion({ status: 'TRIALING', planCode: 'TRIAL' }), {
      authority: 'ALGOBACK', provisioningStatus: 'TENANT_CREATED',
      subscriptionLinked: false, freshness: 'ABSENT'
    });
    await fixture.whenStable();
    const page = fixture.componentInstance;
    page.paymentMethodAvailabilityChanged('AVAILABLE');
    spyOn(TestBed.inject(ConfirmationService), 'ask').and.resolveTo(true);
    const api = TestBed.inject(SubscriptionApiService);
    spyOn(api,'billing').and.returnValue(of({...FACTURACION,paymentMethodCheck:{chargeable:true,methodId:2}}));
    spyOn(api, 'paymentSession').and.returnValue(of({
      token: 'sp_ephemeral_unit_test', expiresAt: new Date(Date.now() + 60_000).toISOString(),
      modalBaseUrl: 'https://billing.example.test'
    }));
    const changePlan = spyOn(api, 'changePlan').and.returnValue(of(FACTURACION));
    const remote = TestBed.inject(AlgoBackPaymentApiService) as jasmine.SpyObj<AlgoBackPaymentApiService>;
    remote.listPaymentMethods.and.resolveTo([
      { id: 1, brand: 'Visa', last4: '1111', isDefault: false, isVerified:true },
      { id: 2, brand: 'Visa', last4: '2222', isDefault: false, isVerified:true }
    ]);

    await page.changePlan(PLANES[1]!);
    expect(changePlan).toHaveBeenCalledOnceWith(PLANES[1]!.id, 'MONTHLY',
      {baseAmount:24,firstChargeOn:null,methodId:7});
  });

  it('muestra el rechazo #21 si la tarjeta activa ya no es apta al crear la suscripción', async () => {
    const fixture = montar(suscripcion({ status: 'TRIALING', planCode: 'TRIAL' }), {
      authority: 'ALGOBACK', provisioningStatus: 'TENANT_CREATED',
      subscriptionLinked: false, freshness: 'ABSENT'
    });
    await fixture.whenStable();
    const page = fixture.componentInstance;
    page.paymentMethodAvailabilityChanged('AVAILABLE');
    spyOn(TestBed.inject(ConfirmationService), 'ask').and.resolveTo(true);
    const api = TestBed.inject(SubscriptionApiService);
    spyOn(api,'billing').and.returnValue(of({...FACTURACION,paymentMethodCheck:{chargeable:true,methodId:7}}));
    spyOn(api, 'paymentSession').and.returnValue(of({
      token: 'sp_ephemeral_unit_test', expiresAt: new Date(Date.now() + 60_000).toISOString(),
      modalBaseUrl: 'https://billing.example.test'
    }));
    const remote = TestBed.inject(AlgoBackPaymentApiService) as jasmine.SpyObj<AlgoBackPaymentApiService>;
    remote.listPaymentMethods.and.resolveTo([
      { id: 7, brand: 'Visa', last4: '0747', isDefault: false, isVerified:true }
    ]);
    const providerMessage = 'Agrega una tarjeta activa y vigente antes de contratar el plan.';
    spyOn(api, 'changePlan').and.returnValue(throwError(() => ({ error: { message: providerMessage } })));
    const toast = TestBed.inject(ToastService);
    const showError = spyOn(toast, 'error');

    await page.changePlan(PLANES[1]!);

    expect(showError).toHaveBeenCalledOnceWith(providerMessage);
  });

  it('reintenta el cobro con la misma operación tras respuesta incierta', async () => {
    const ready={...FACTURACION,canChargeNow:true,
      chargeStatus:{failedAttempts:0,lastError:null,lastPaymentStatus:null}};
    const fixture=montar(suscripcion(),ready);
    const tenantId='00000000-0000-4000-8000-000000000099';
    spyOn(TestBed.inject(SessionService),'session').and.returnValue({organization:{id:tenantId}} as never);
    spyOn(TestBed.inject(ConfirmationService),'ask').and.resolveTo(true);
    const api=TestBed.inject(SubscriptionApiService);
    const charge=spyOn(api,'chargeFirstSubscription').and.returnValue(
      throwError(()=>({status:503,error:{code:'ALGOBACK_UNCERTAIN'}})));
    const key=`algoback:first-charge:${tenantId}`;
    sessionStorage.removeItem(key);
    try {
      await fixture.componentInstance.chargeNow();
      await fixture.componentInstance.chargeNow();
      expect(charge).toHaveBeenCalledTimes(2);
      expect(charge.calls.first().args[0]).toBe(charge.calls.mostRecent().args[0]);
    } finally { sessionStorage.removeItem(key); }
  });

  it('el ciclo anual divide el total del año, no inventa otro precio', () => {
    const page = montar(suscripcion()).componentInstance;
    const profesional = PLANES[1]!;

    expect(page.monthlyEquivalent(profesional)).toBe(24);
    page.billingCycle = 'YEARLY';
    expect(page.monthlyEquivalent(profesional)).toBe(20);
  });

  it('el ahorro anual es la diferencia real, no un porcentaje redondo', () => {
    const page = montar(suscripcion()).componentInstance;
    expect(page.yearlySavings(PLANES[0]!)).toBe(24);   // 12×12 − 120
    expect(page.yearlySavings(PLANES[1]!)).toBe(48);
    expect(page.yearlySavings(PLANES[2]!)).toBe(78);
    expect(page.yearlySavings(PLANES[3]!)).toBe(138);
  });

  it('un plan sin modalidad anual no anuncia ahorro', () => {
    const page = montar(suscripcion()).componentInstance;
    expect(page.yearlySavings({ ...PLANES[0]!, priceYearly: null })).toBe(0);
    expect(page.monthlyEquivalent({ ...PLANES[0]!, priceYearly: null })).toBe(12);
  });

  /*
   * Fuera de la prueba los cupos son los del plan. Antes llegaban en cero y la
   * pantalla no podía distinguir «no cabe ninguno» de «sin tope», así que solo
   * enseñaba usuarios y préstamos: clientes y productos se descubrían al
   * chocar con ellos.
   */
  it('enseña los cupos del plan fuera de la prueba', () => {
    const page = montar(suscripcion()).componentInstance;
    const cupos = page.quotas;
    expect(cupos.map((cupo) => cupo.label)).toEqual([
      'USUARIOS', 'PRÉSTAMOS ACTIVOS', 'CLIENTES', 'SUCURSALES',
      'PRODUCTOS DE PRÉSTAMO'
    ]);
    // Las sucursales salen también fuera de la prueba: desde la 099 los planes
    // de pago tienen su propio techo.
    expect(cupos.find((cupo) => cupo.label === 'SUCURSALES')?.limit).toBe(1);
    expect(cupos.find((cupo) => cupo.label === 'CLIENTES'))
      .toEqual({ label: 'CLIENTES', used: 30, limit: 500 });
  });

  it('durante la prueba enseña los cupos de la prueba y las sucursales', () => {
    const page = montar(suscripcion({
      status: 'TRIALING',
      activeLoanCount: 2, clientCount: 3,
      planRestrictions: {
        active: true,
        blockedModules: ['accounting'],
        scope: 'TRIAL',
        limits: {
          loans: 5, clients: 5, branches: 1, users: 1, loanProducts: 3
        }
      }
    })).componentInstance;
    const cupos = page.quotas;
    expect(cupos.map((cupo) => cupo.label)).toContain('SUCURSALES');
    expect(cupos.find((cupo) => cupo.label === 'CLIENTES')?.limit).toBe(5);
    expect(cupos.find((cupo) => cupo.label.startsWith('PRÉSTAMOS'))?.limit).toBe(5);
  });

  it('sin límite se pinta como sin límite, no como cero', () => {
    const page = montar(suscripcion({
      planCode: 'ENTERPRISE', planName: 'Empresarial',
      planRestrictions: {
        active: true, blockedModules: [], scope: 'PLAN',
        limits: {
          loans: null, clients: null, branches: null, users: null,
          loanProducts: null
        }
      }
    })).componentInstance;
    for (const cupo of page.quotas) {
      expect(cupo.limit).withContext(cupo.label).toBeNull();
    }
    // Una barra sin techo no puede llenarse al 100 %: no hay nada que llenar.
    expect(page.usage(5000, null)).toBeLessThan(100);
  });

  it('cada módulo bloqueado dice qué plan lo activa', () => {
    const page = montar(suscripcion()).componentInstance;
    expect(page.blockedModules).toEqual([
      {
        key: 'accounting', label: 'Contabilidad',
        requiredPlan: { code: 'ADVANCED', name: 'Avanzado' }
      },
      {
        key: 'collections', label: 'Mora y cobranza',
        requiredPlan: { code: 'PROFESSIONAL', name: 'Profesional' }
      }
    ]);
  });

  it('un módulo sin plan que lo incluya no inventa uno', () => {
    const page = montar(suscripcion({ moduleUpgrades: {} })).componentInstance;
    expect(page.blockedModules.every((m) => m.requiredPlan === null)).toBeTrue();
  });

  it('el resumen del plan habla de préstamos activos, no de un total', () => {
    const page = montar(suscripcion()).componentInstance;
    expect(page.planSummary(PLANES[1]!))
      .toBe('8 usuarios · 5000 préstamos activos · 5000 clientes · 5 sucursales');
    // Una sucursal va en singular; el plan sin techo dice que no lo tiene.
    expect(page.planSummary(PLANES[0]!))
      .toBe('2 usuarios · 500 préstamos activos · 500 clientes · 1 sucursal');
    expect(page.planSummary(PLANES[3]!)).toBe(
      'Usuarios ilimitados · Préstamos ilimitados · Clientes ilimitados'
      + ' · Sucursales ilimitadas'
    );
  });

  it('una fecha sin hora no se corre por el huso del navegador', () => {
    const page = montar(suscripcion()).componentInstance;
    expect(page.formatDate('2026-10-03')).toBe('3 de octubre de 2026');
    expect(page.formatDate('2026-01-01')).toBe('1 de enero de 2026');
    expect(page.formatDate(null)).toBe('fecha no disponible');
  });
});

/*
 * La prueba no es Esencial.
 *
 * Antes la suscripción en prueba apuntaba al plan más barato y la pantalla
 * marcaba su tarjeta con «TU PRUEBA»: la misma tarjeta anunciaba 2 usuarios y
 * 100 préstamos mientras el panel de arriba decía 1 y 5.
 */
describe('SubscriptionPage · prueba gratuita', () => {
  afterEach(() => TestBed.resetTestingModule());

  const enPrueba = () => suscripcion({
    status: 'TRIALING',
    planCode: 'TRIAL', planName: 'Prueba gratuita',
    priceMonthly: 0, priceYearly: null,
    trialEndsAt: '2026-09-11T00:00:00Z', currentPeriodEndsAt: null,
    daysRemaining: 7,
    maxUsers: 1, maxActiveLoans: 5, maxClients: 5, maxLoanProducts: 3,
    maxBranches: 1,
    userCount: 1, activeLoanCount: 0, clientCount: 0, branchCount: 1,
    loanProductCount: 1,
    minimumPaidPlan: { code: 'ESSENTIAL', name: 'Esencial', priceMonthly: 12 },
    planRestrictions: {
      active: true,
      blockedModules: ['accounting', 'collections'],
      scope: 'TRIAL',
      limits: { loans: 5, clients: 5, branches: 1, users: 1, loanProducts: 3 }
    }
  });

  it('ninguna tarjeta de plan se marca como la del usuario', () => {
    const fixture = montar(enPrueba());
    const etiquetas = [...(fixture.nativeElement as HTMLElement)
      .querySelectorAll('.plan-title span')]
      .map((nodo) => nodo.textContent?.trim());
    expect(etiquetas).toEqual([]);
    // Y la cabecera habla de prueba, no de plan.
    expect((fixture.nativeElement as HTMLElement)
      .querySelector('.eyebrow.light')?.textContent?.trim())
      .toBe('TU PERÍODO DE PRUEBA');
  });

  it('los cupos que enseña son los de la prueba, no los del plan más barato', () => {
    const page = montar(enPrueba()).componentInstance;
    const cupos = page.quotas;
    expect(cupos.find((c) => c.label === 'USUARIOS')?.limit).toBe(1);
    expect(cupos.find((c) => c.label.startsWith('PRÉSTAMOS'))?.limit).toBe(5);
    expect(cupos.find((c) => c.label === 'CLIENTES')?.limit).toBe(5);
    expect(cupos.find((c) => c.label === 'SUCURSALES')?.limit).toBe(1);
  });

  it('dice qué pasa al terminar y que no se pierde nada', () => {
    const fixture = montar(enPrueba());
    const texto = (fixture.nativeElement as HTMLElement).textContent ?? '';
    expect(texto).toContain('Al terminar la prueba');
    expect(texto).toContain('solo consulta');
    expect(texto).toContain('No se borra nada');
    // Y con qué plan seguir, para no dejar la pregunta a medias.
    expect(texto).toContain('Esencial');
  });

  it('no muestra un precio de cero, que parecería un plan gratuito permanente', () => {
    const fixture = montar(enPrueba());
    const precio = (fixture.nativeElement as HTMLElement)
      .querySelector('.plan-price')?.textContent ?? '';
    expect(precio).toContain('Gratis');
    expect(precio).not.toContain('US$ 0.00');
    expect(precio).not.toContain('Precio final');
  });
});

/*
 * El ahorro anual solo se anuncia con el ciclo anual elegido. En mensual la
 * tarjeta decía «ahorras US$ 24.00» junto a un precio que no ahorra nada.
 */
describe('SubscriptionPage · ciclo de facturación', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('en mensual no dice cuánto ahorras', () => {
    const fixture = montar(suscripcion());
    const texto = (fixture.nativeElement as HTMLElement).textContent ?? '';
    expect(texto).not.toContain('ahorras');
    // Pero el precio anual sí se menciona: es lo que invita a cambiar de ciclo.
    expect(texto).toContain('Pagando el año');
  });

  it('en anual sí, y con la cifra exacta', () => {
    const fixture = montar(suscripcion());
    // Se pulsa el botón, que es lo que hace una persona: así se comprueba
    // también que el conmutador está conectado.
    const anual = [...(fixture.nativeElement as HTMLElement)
      .querySelectorAll('.cycle-switch button')]
      .find((boton) => boton.textContent?.trim() === 'Anual') as HTMLButtonElement;
    expect(anual).withContext('falta el botón Anual').toBeTruthy();
    anual.click();
    fixture.detectChanges();
    const texto = (fixture.nativeElement as HTMLElement).textContent ?? '';
    expect(texto).toContain('Ahorras US$ 24.00');
    expect(texto).toContain('Ahorras US$ 48.00');
    expect(texto).toContain('Ahorras US$ 78.00');
    expect(texto).toContain('Ahorras US$ 138.00');
  });
});


describe('critical billing consent and frozen selection',()=>{
  afterEach(()=>TestBed.resetTestingModule());
  function trial(){return montar(suscripcion({status:'TRIALING',planCode:'TRIAL'}),{
    authority:'ALGOBACK',provisioningStatus:'TENANT_CREATED',subscriptionLinked:false,freshness:'ABSENT'});}
  it('final cancellation and an expired pending cutoff never promise future paid access',async()=>{
    const fixture=montar(suscripcion({status:'CANCELLED',canWrite:false}),{
      ...FACTURACION,state:'cancelada',nextBillingOn:'2000-10-08',billingDateStatus:'OVERDUE',
      paymentMethodActions:{canList:false,canAdd:false,canDelete:false,canMakeDefault:false},initialPayment:'PENDING'});
    await fixture.whenStable();const page=fixture.componentInstance;
    expect(page.subscriptionStatusDisplay).toBe('Cancelada');expect(page.subscriptionCopy).toBe('Tu suscripción fue cancelada.');
    expect(page.billingFacts.some(f=>f.label==='Acceso hasta')).toBeFalse();
    expect(page.canSelectPaidPlan).toBeFalse();expect(page.showPaymentMethodPlanAction).toBeFalse();
    page.billing={...FACTURACION,state:'cancelada_pendiente',billingDateStatus:'OVERDUE',nextBillingOn:'2000-10-08'};
    expect(page.subscriptionCopy).not.toContain('se conserva hasta');
  });
  it('opening a linked subscription only requests authoritative reads, not a card session',async()=>{
    const fixture=montar(suscripcion(),FACTURACION);await fixture.whenStable();
    const session=spyOn(TestBed.inject(SubscriptionApiService),'paymentSession');
    fixture.componentInstance.load();await fixture.whenStable();expect(session).not.toHaveBeenCalled();
  });
  it('HTTP 200 with an unresolved command never reports reconciliation success',async()=>{
    const fixture=montar(suscripcion({status:'EXPIRED',canWrite:false}),{
      ...FACTURACION,state:'expirada',stateConfirmationPending:true,
      pendingOperation:{type:'STATE_CHANGE',status:'RECONCILIATION_REQUIRED'}});
    await fixture.whenStable();
    const api=TestBed.inject(SubscriptionApiService);
    spyOn(api,'reconcileAlgoBackBilling').and.returnValue(of({...FACTURACION,state:'expirada',stateConfirmationPending:true}));
    const toast=TestBed.inject(ToastService),success=spyOn(toast,'success'),info=spyOn(toast,'info');
    fixture.componentInstance.refreshBillingState();await fixture.whenStable();
    expect(success).not.toHaveBeenCalled();expect(info).toHaveBeenCalled();
  });
  it('an evidence-blocked reconciliation explains the limitation and never reports success',async()=>{
    const blocked={...FACTURACION,state:'expirada' as const,stateConfirmationPending:true,
      reconciliation:{status:'BLOCKED' as const,reason:'EVIDENCE_REQUIRED' as const}};
    const fixture=montar(suscripcion({status:'EXPIRED',canWrite:false}),blocked);await fixture.whenStable();
    spyOn(TestBed.inject(SubscriptionApiService),'reconcileAlgoBackBilling').and.returnValue(of(blocked));
    const toast=TestBed.inject(ToastService),success=spyOn(toast,'success'),info=spyOn(toast,'info');
    fixture.componentInstance.refreshBillingState();await fixture.whenStable();fixture.detectChanges();
    expect(success).not.toHaveBeenCalled();expect(info).toHaveBeenCalled();
    expect(fixture.nativeElement.textContent).toContain('Confirmación pendiente de revisión');
    expect(fixture.nativeElement.textContent).toContain('no sustituye la confirmación que falta');
  });
  for(const [missingEvidence,copy] of [
    ['REQUEST_INTENT','No pudimos verificar cuál fue la solicitud original.'],
    ['FINAL_CANCELLATION_CONFIRMATION','No encontramos una confirmación de cancelación posterior a tu solicitud.'],
    ['STATE_CONFIRMATION','No encontramos una confirmación del cambio solicitado.']
  ] as const) it(`recovery explains the exact missing evidence: ${missingEvidence}`,async()=>{
    const fixture=montar(suscripcion({status:'EXPIRED',canWrite:false}),{
      ...FACTURACION,state:'expirada',initialPayment:'PENDING',stateConfirmationPending:true,
      reconciliation:{status:'BLOCKED',reason:'EVIDENCE_REQUIRED',missingEvidence}});
    await fixture.whenStable();fixture.detectChanges();
    expect(fixture.componentInstance.reconciliationMessage).toContain(copy);
    expect(fixture.componentInstance.billingFacts.find(f=>f.label==='Pago inicial')!.value).toBe('Sin pago confirmado');
    expect(fixture.componentInstance.canSelectPaidPlan).toBeFalse();
  });
  it('conserva un precio contractual especial sin sustituirlo por catálogo ni duplicar importes',()=>{
    const fixture=montar(suscripcion(),{...FACTURACION,updatedContractEnabled:true,cycleAmount:3.75,amount:0.31,
      cycle:'anual',state:'cancelada_pendiente'});
    const facts=fixture.componentInstance.billingFacts;
    expect(facts.filter(f=>f.label.startsWith('Precio')).length).toBe(1);
    expect(facts.find(f=>f.label==='Precio del ciclo contratado')!.value).toContain('3.75');
    expect(facts.find(f=>f.label==='Renovación')!.value).toBe('Cancelada al finalizar el período');
    expect(PLANES.find(p=>p.code==='ENTERPRISE')!.priceMonthly).toBe(69);
    expect(fixture.componentInstance.algoBackBilling!.amount).toBe(0.31);
  });
  it('expired contracts are historical and a remote amount does not establish an annual price',async()=>{
    const fixture=montar(suscripcion({status:'EXPIRED',canWrite:false}),{
      ...FACTURACION,state:'expirada',cycle:'anual',amount:0.08});
    await fixture.whenStable();fixture.detectChanges();
    const element=fixture.nativeElement as HTMLElement;
    expect(element.querySelector('.plan-copy')!.textContent).toContain('PLAN ANTERIOR');
    expect(element.querySelector('.plan-copy')!.textContent).not.toContain('necesita reactivación');
    expect(element.textContent).not.toContain('PLAN ACTUAL');
    expect(element.textContent).not.toContain('Cambiar de plan');
    expect(element.querySelector('.plan-price .amount')!.textContent).not.toContain('0.08');
    expect(element.textContent).toContain('Importe informado por facturación');
  });
  it('offers explicit read-only recovery without replaying cancellation or opening a card session',async()=>{
    const fixture=montar(suscripcion(),{...FACTURACION,stateConfirmationPending:true});await fixture.whenStable();
    const api=TestBed.inject(SubscriptionApiService);
    const reconcile=spyOn(api,'reconcileAlgoBackBilling').and.returnValue(of({...FACTURACION,state:'cancelada'}));
    const cancel=spyOn(api,'cancelPlan'),session=spyOn(api,'paymentSession');
    const button=Array.from(fixture.nativeElement.querySelectorAll('button') as NodeListOf<HTMLButtonElement>)
      .find(item=>item.textContent?.includes('Actualizar estado'));
    expect(button).toBeDefined();button!.click();await fixture.whenStable();
    expect(reconcile).toHaveBeenCalledTimes(1);expect(cancel).not.toHaveBeenCalled();expect(session).not.toHaveBeenCalled();
  });
  for(const outcome of ['APPROVED','DECLINED','PENDING'] as const) {
    it(`initial payment ${outcome} is presented from the backend, never inferred from activa`,async()=>{
      const fixture=trial();await fixture.whenStable();const page=fixture.componentInstance;
      page.paymentMethodAvailabilityChanged('AVAILABLE');
      spyOn(TestBed.inject(ConfirmationService),'ask').and.resolveTo(true);
      const api=TestBed.inject(SubscriptionApiService);
      spyOn(api,'billing').and.returnValue(of({...FACTURACION,paymentMethodCheck:{chargeable:true,methodId:7}}));
      const remote=TestBed.inject(AlgoBackPaymentApiService) as jasmine.SpyObj<AlgoBackPaymentApiService>;
      remote.listPaymentMethods.and.resolveTo([{id:7,brand:'Visa',last4:'0747',isDefault:true,isVerified:true}]);
      const command=spyOn(api,'changePlan').and.returnValue(of({...FACTURACION,initialPayment:outcome}));
      const toast=TestBed.inject(ToastService),success=spyOn(toast,'success'),error=spyOn(toast,'error'),info=spyOn(toast,'info');
      await page.changePlan(PLANES[1]!);
      expect(command).toHaveBeenCalledTimes(1);
      if(outcome==='APPROVED')expect(success).toHaveBeenCalledOnceWith('Pago confirmado. Tu suscripción está habilitada.');
      else {expect(success).not.toHaveBeenCalled();if(outcome==='DECLINED')expect(error).toHaveBeenCalled();else expect(info).toHaveBeenCalled();}
    });
  }
  it('shows the full server summary and cancellation sends no commercial command',async()=>{
    const fixture=trial();await fixture.whenStable();const page=fixture.componentInstance;
    page.paymentMethodAvailabilityChanged('AVAILABLE');page.billingCycle='YEARLY';
    const ask=spyOn(TestBed.inject(ConfirmationService),'ask').and.resolveTo(false);
    const command=spyOn(TestBed.inject(SubscriptionApiService),'changePlan');
    await page.changePlan(PLANES[1]!);
    expect(ask.calls.mostRecent().args[0].title).toBe('Confirmar contratación');
    const rows=ask.calls.mostRecent().args[0].summary!;
    expect(rows.map(row=>row.label)).toEqual(['Plan','Modalidad','Precio base del período','Impuestos',
      'Total de facturación','Método de pago','Primer cobro','Renovación']);
    expect(rows.find(row=>row.label==='Precio base del período')!.value).toContain('240');
    expect(command).not.toHaveBeenCalled();expect(page.billingBusy).toBeFalse();
  });
  it('freezes the annual choice during consent and joins duplicate clicks without extra commands',async()=>{
    const fixture=trial();await fixture.whenStable();const page=fixture.componentInstance;
    page.paymentMethodAvailabilityChanged('AVAILABLE');page.billingCycle='YEARLY';
    let accept!:(result:boolean)=>void;
    const ask=spyOn(TestBed.inject(ConfirmationService),'ask').and.returnValue(new Promise(done=>{accept=done;}));
    const command=spyOn(TestBed.inject(SubscriptionApiService),'changePlan').and.returnValue(of(FACTURACION));
    const attempt=page.changePlan(PLANES[1]!);
    await Promise.resolve();await Promise.resolve();
    await page.changePlan(PLANES[2]!);
    expect(ask).toHaveBeenCalledTimes(1);expect(command).not.toHaveBeenCalled();
    page.billingCycle='MONTHLY';accept(true);await attempt;
    expect(command.calls.mostRecent().args[1]).toBe('YEARLY');
    expect(command).toHaveBeenCalledTimes(1);
  });
  it('a linked subscription blocks repricing even when a valid card is available',async()=>{
    const fixture=montar(suscripcion(),FACTURACION);await fixture.whenStable();
    const page=fixture.componentInstance;page.paymentMethodAvailabilityChanged('AVAILABLE');
    const ask=spyOn(TestBed.inject(ConfirmationService),'ask');
    const command=spyOn(TestBed.inject(SubscriptionApiService),'changePlan');
    await page.changePlan(PLANES[1]!);
    expect(page.canSelectPaidPlan).toBeFalse();expect(ask).not.toHaveBeenCalled();expect(command).not.toHaveBeenCalled();
    fixture.detectChanges();expect(fixture.nativeElement.textContent).toContain('Cambiar de plan');
  });
  it('a past provider date is displayed as overdue without rewriting it or assuming payment',()=>{
    const fixture=montar(suscripcion(),{...FACTURACION,billingDateStatus:'OVERDUE',amount:12,
      nextBillingOn:'2000-01-01',chargeStatus:null});
    const facts=fixture.componentInstance.billingFacts;
    expect(facts.find(row=>row.label==='Fecha de cobro vencida')!.value).toBe(fixture.componentInstance.formatDate('2000-01-01'));
    expect(facts.find(row=>row.label==='Pago inicial')!.value).toBe('No confirmado');
    expect(facts.find(row=>row.label==='Importe informado por facturación')!.hint).toContain('No acredita un cargo');
  });
});


describe('Updated API W subscription selection',()=>{
  it('presenta opciones claras de aplicación sin cobrar al cambiar la selección', async () => {
    const fixture = montar(suscripcion(), { ...FACTURACION, updatedContractEnabled: true, subscriptionLinked: true, state: 'activa' });
    await fixture.whenStable(); fixture.detectChanges();
    const group = fixture.nativeElement.querySelector('[aria-labelledby="plan-change-label"]') as HTMLElement;
    expect(group).not.toBeNull();
    const buttons = group?.querySelectorAll('button');
    expect(buttons?.length).toBe(2);
    buttons?.[1]?.click(); fixture.detectChanges();
    expect(fixture.componentInstance.planChangeApply).toBe('inmediato');
    expect(buttons?.[1]?.getAttribute('aria-pressed')).toBe('true');
    expect(fixture.nativeElement.textContent).toContain('Puede generar un cobro proporcional');
    await fixture.whenStable();
    fixture.ngZone!.run(() => { fixture.componentInstance.billingBusy = true; });
    fixture.componentInstance['cdr'].detectChanges();
    const busyButtons = fixture.nativeElement.querySelectorAll('.change-timing button') as NodeListOf<HTMLButtonElement>;
    expect(busyButtons[0]?.disabled).toBeTrue();
    expect(busyButtons[1]?.disabled).toBeTrue();
  });

  it('repite la comprobación de tarjeta si se cerró el modal sin resultado', async () => {
    for (const [billing, availability, pending, expected] of [
      [{...FACTURACION,updatedContractEnabled:true}, 'UNKNOWN', true, true],
      [{...FACTURACION,updatedContractEnabled:true}, 'AVAILABLE', true, false],
      [{...FACTURACION,updatedContractEnabled:true}, 'UNKNOWN', false, false],
      [{...FACTURACION,subscriptionLinked:true,state:'activa'}, 'UNKNOWN', true, false],
    ] as const) {
      TestBed.resetTestingModule();
      const fixture = montar(suscripcion(), billing as typeof FACTURACION);
      await fixture.whenStable(); fixture.detectChanges();
      const page = fixture.componentInstance;
      const precheck = spyOn(page['paymentMethodsComponent']!, 'precheckActivePaymentMethod').and.resolveTo('AVAILABLE');
      page.paymentMethodAvailability = availability;
      page.paymentMethodsClosed(pending);
      expect(precheck.calls.count()).withContext(`${availability}/${pending}`).toBe(expected ? 1 : 0);
    }
  });

  it('presenta el historial fuera del desplegable de tarjetas', async () => {
    const fixture = montar(suscripcion(), FACTURACION);
    await fixture.whenStable(); fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('app-algoback-payment-history')).toBeNull();
    fixture.componentInstance.selectTab('history');fixture.detectChanges();await fixture.whenStable();fixture.detectChanges();
    const history = fixture.nativeElement.querySelector('app-algoback-payment-history') as HTMLElement;
    expect(history).not.toBeNull();
    expect(history.closest('.payment-disclosure')).toBeNull();
    expect(fixture.componentInstance.tab).toBe('history');
    const tab=fixture.nativeElement.querySelector('#subscription-tab-history') as HTMLButtonElement;
    tab.dispatchEvent(new KeyboardEvent('keydown',{key:'Home',bubbles:true}));fixture.detectChanges();
    expect(fixture.componentInstance.tab).toBe('plan');
    expect(history.textContent).toContain('Historial de pagos');
    expect(fixture.nativeElement.querySelector('.payment-disclosure .payment-history')).toBeNull();
  });

  it('no confunde los días de gracia con el número de intentos de cobro', async () => {
    const fixture = montar(suscripcion(), {...FACTURACION, state:'activa',initialPayment:'APPROVED',
      billingDateStatus:'OVERDUE',canChargeNow:false,chargeStatus:{failedAttempts:7,lastError:'declined',lastPaymentStatus:'fallido'}});
    await fixture.whenStable();fixture.detectChanges();
    const text=fixture.nativeElement.textContent as string;
    expect(text).toContain('Tu suscripción sigue activa');
    expect(text).toContain('Intentos fallidos: 7.');
    expect(text).not.toContain('de 5');expect(text).not.toContain('Revisar fecha de facturación');
    expect(text).not.toContain('Pagar ahora');
  });

  it('retira el aviso de reintentos cuando el último pago ya está completado', async () => {
    const fixture=montar(suscripcion(),{...FACTURACION,chargeStatus:{failedAttempts:3,lastError:null,lastPaymentStatus:'completado'}});
    await fixture.whenStable();fixture.detectChanges();
    const text=fixture.nativeElement.textContent as string;
    expect(text).not.toContain('Intentos fallidos');expect(text).not.toContain('El proveedor volverá a intentar');
    expect(text).toContain('Completado');
  });

  it('explica la cancelación sin prometer conservar acceso hasta la renovación', async () => {
    const fixture = montar(suscripcion(), FACTURACION);
    await fixture.whenStable();
    const confirmation = TestBed.inject(ConfirmationService);
    const ask = spyOn(confirmation, 'ask').and.resolveTo(false);
    await fixture.componentInstance.cancelPlan();
    expect(ask).toHaveBeenCalledWith(jasmine.objectContaining({title: 'Cancelar suscripción',
      detail: jasmine.stringMatching('El acceso puede finalizar') }));
  });

  it('uses the backend catalog offer for the recommendation instead of a stale local price',async()=>{
    const fixture=montar(suscripcion({status:'EXPIRED',minimumPaidPlan:{code:'ESSENTIAL',name:'Esencial',priceMonthly:999}}),{...FACTURACION,state:'expirada'});
    await fixture.whenStable();expect(fixture.componentInstance.minimumPaidPlanRecommendation?.priceMonthly).toBe(PLANES[0]!.priceMonthly);
    expect(fixture.nativeElement.textContent).not.toContain('999.00');
  });

  afterEach(()=>TestBed.resetTestingModule());
  it('permits a fresh ended contract with a chargeable card, including the previous plan',async()=>{
    const fixture=montar(suscripcion({status:'EXPIRED'}),{...FACTURACION,updatedContractEnabled:true,canContract:true,state:'expirada',initialPayment:'PENDING',
      nextBillingOn:'2000-10-08',billingDateStatus:'OVERDUE',paymentMethodCheck:{chargeable:true,methodId:31},stateConfirmationPending:false});
    await fixture.whenStable();const page=fixture.componentInstance;
    expect(page.canSelectPaidPlan).toBeTrue();
    fixture.detectChanges();
    const choices=Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('button')).filter(button=>button.textContent?.includes('Elegir plan'));
    expect(choices.length).toBeGreaterThan(0);expect(choices.every(button=>!button.disabled)).toBeTrue();
    expect(page.isCurrentPlanSelection(PLANES[0]!)).toBeFalse();
    expect(TestBed.inject(AlgoBackPaymentApiService).listPaymentMethods).not.toHaveBeenCalled();
  });
  it('explains a live deletion capability and respects the backend contracting denial',async()=>{
    const fixture=montar(suscripcion({status:'EXPIRED'}),{...FACTURACION,updatedContractEnabled:true,canContract:false,
      contractBlockedReason:'CARD_MANAGEMENT_IN_PROGRESS',state:'expirada',initialPayment:'PENDING'});
    await fixture.whenStable();expect(fixture.componentInstance.canSelectPaidPlan).toBeFalse();
    expect(fixture.componentInstance.planSelectionMessage).toContain('gestión de tarjetas');
  });
  it('explains the deletion window in the renewal action, without offering a state command', async () => {
    const expiry = '2099-10-15T14:30:00Z';
    const fixture = montar(suscripcion(), {...FACTURACION, updatedContractEnabled: true,
      state: 'cancelada_pendiente', cardDeletionWindowExpiresAt: expiry});
    await fixture.whenStable();
    fixture.detectChanges();
    const button = Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('button'))
      .find(item => item.textContent?.trim() === 'Reactivar suscripción')!;
    const blocked = fixture.nativeElement.querySelector('#resume-blocked-reason') as HTMLElement;
    expect(button.disabled).toBeTrue();
    expect(button.getAttribute('aria-describedby')).toBe('resume-blocked-reason');
    expect(blocked.textContent).toContain(new Date(expiry).toLocaleString('es-DO', {dateStyle:'medium',timeStyle:'short'}));
    expect(blocked.textContent).toContain('Actualizar estado');
    const resume = spyOn(TestBed.inject(SubscriptionApiService), 'resumePlan');
    await fixture.componentInstance.resumePlan();
    expect(resume).not.toHaveBeenCalled();
  });

  it('joins repeated activation clicks during confirmation and sends one state command', async () => {
    const fixture = montar(suscripcion(), {...FACTURACION, updatedContractEnabled: true, state: 'cancelada_pendiente'});
    const request = spyOn(TestBed.inject(SubscriptionApiService), 'resumePlan').and.returnValue(of(FACTURACION));
    let accept!: (result: boolean) => void;
    const confirm = spyOn(TestBed.inject(ConfirmationService), 'ask').and.returnValue(new Promise(done => { accept = done; }));
    const attempt = fixture.componentInstance.resumePlan();
    await fixture.componentInstance.resumePlan();
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(request).not.toHaveBeenCalled();
    accept(true);
    await attempt;
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('ignores an older card overview after a newer subscription read confirms reactivation', () => {
    const fixture = montar(suscripcion(), {...FACTURACION, updatedContractEnabled:true, state:'cancelada_pendiente'});
    const page = fixture.componentInstance;
    const older = new Subject<BillingOverview>();
    spyOn(TestBed.inject(SubscriptionApiService), 'billing').and.callFake(check => check
      ? of({...FACTURACION, updatedContractEnabled:true, state:'activa', initialPayment:'APPROVED',
          paymentMethodCheck:{chargeable:true,methodId:31}})
      : older.asObservable());
    page.refreshBillingOverview();
    page.load();
    older.next({...FACTURACION, state:'cancelada_pendiente'});
    older.complete();
    expect(page.algoBackBilling?.state).toBe('activa');
    expect(page.canSelectPaidPlan).toBeTrue();
  });

  it('requires a confirmed renewal date for next cycle but not immediate plan selection', async () => {
    const fixture = montar(suscripcion(), {...FACTURACION, updatedContractEnabled:true,
      initialPayment:'APPROVED', nextBillingOn:null});
    await fixture.whenStable();
    const page = fixture.componentInstance;
    expect(page.canSelectPaidPlan).toBeFalse();
    expect(page.planSelectionMessage).toContain('fecha de renovación confirmada');
    page.planChangeApply = 'inmediato';
    expect(page.canSelectPaidPlan).toBeTrue();
  });
  it('keeps an old uncertain command blocked even with an eligible card',async()=>{
    const fixture=montar(suscripcion({status:'EXPIRED'}),{...FACTURACION,updatedContractEnabled:true,state:'expirada',initialPayment:'PENDING',stateConfirmationPending:true});
    await fixture.whenStable();expect(fixture.componentInstance.canSelectPaidPlan).toBeFalse();
  });
  it('enables active plan/cycle changes only with current payment and preserves read-only actors',async()=>{
    const fixture=montar(suscripcion(),{...FACTURACION,updatedContractEnabled:true,initialPayment:'APPROVED',cycle:'mensual'});
    await fixture.whenStable();const page=fixture.componentInstance;
    expect(page.canSelectPaidPlan).toBeTrue();page.billingCycle='YEARLY';
    expect(page.isCurrentPlanSelection(PLANES[0]!)).toBeFalse();
  });
});
