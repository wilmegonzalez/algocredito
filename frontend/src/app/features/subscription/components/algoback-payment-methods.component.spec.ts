import { HttpErrorResponse } from '@angular/common/http';
import { TestBed, fakeAsync, flushMicrotasks, tick } from '@angular/core/testing';
import { of, Subject, throwError } from 'rxjs';
import { AlgoBackPaymentMethodsComponent } from './algoback-payment-methods.component';
import { SubscriptionApiService } from '../data-access/subscription-api.service';
import { ConfirmationService } from '../../../core/confirmation.service';
import {
  AlgoBackPaymentApiError, AlgoBackPaymentApiService, type ThreeDsStatus
} from '../data-access/algoback-payment-api.service';
import type { AlgoBackBillingOverview } from '../models/subscription.models';

const billing: AlgoBackBillingOverview = {
  authority: 'ALGOBACK', provisioningStatus: 'PAYMENT_SETUP_PENDING',
  subscriptionLinked: true,
  state: 'activa', plan: 'profesional', cycle: 'mensual', amount: 25,
  currency: 'USD', nextBillingOn: '2026-10-01', recurringCard: null,
  freshness: 'FRESH', lastConfirmedAt: '2026-09-08T12:00:00Z'
};
const session = {
  token: 'sp_ephemeral_test_token_never_real',
  expiresAt: new Date(Date.now() + 600_000).toISOString(),
  modalBaseUrl: 'https://billing.example.test'
};

describe('AlgoBackPaymentMethodsComponent', () => {
  let remote: jasmine.SpyObj<AlgoBackPaymentApiService>;
  let api: jasmine.SpyObj<SubscriptionApiService>;
  let confirmation: jasmine.SpyObj<ConfirmationService>;

  beforeEach(() => {
    remote = jasmine.createSpyObj<AlgoBackPaymentApiService>('AlgoBackPaymentApiService', [
      'setSession', 'clear', 'listPaymentMethods', 'addPaymentMethod', 'threeDsStatus',
      'continueThreeDs', 'makeDefault', 'deletePaymentMethod'
    ]);
    remote.listPaymentMethods.and.resolveTo([]);
    api = jasmine.createSpyObj<SubscriptionApiService>('SubscriptionApiService', [
      'paymentSession', 'algoBackPayments', 'reconcileAlgoBackBilling', 'billing'
    ]);
    api.paymentSession.and.returnValue(of(session));
    api.algoBackPayments.and.returnValue(of({ items: [], page: 1, limit: 25, total: 0, stale: false }));
    api.reconcileAlgoBackBilling.and.returnValue(of(billing));
    api.billing.and.returnValue(of({...billing,paymentMethodCheck:{chargeable:true,methodId:31}}));
    confirmation = jasmine.createSpyObj<ConfirmationService>('ConfirmationService', ['ask']);
    confirmation.ask.and.resolveTo(true);
    TestBed.configureTestingModule({
      imports: [AlgoBackPaymentMethodsComponent],
      providers: [
        { provide: AlgoBackPaymentApiService, useValue: remote },
        { provide: SubscriptionApiService, useValue: api },
        { provide: ConfirmationService, useValue: confirmation }
      ]
    });
  });

  afterEach(() => TestBed.resetTestingModule());

  function mount(value: AlgoBackBillingOverview = billing) {
    const fixture = TestBed.createComponent(AlgoBackPaymentMethodsComponent);
    fixture.componentRef.setInput('billing', value);
    fixture.detectChanges();
    return fixture;
  }

  it('checks cards automatically without opening the modal when requested by the page', fakeAsync(() => {
    const fixture=TestBed.createComponent(AlgoBackPaymentMethodsComponent);
    fixture.componentRef.setInput('billing',billing);
    fixture.componentRef.setInput('autoCheckPaymentMethods',true);
    fixture.detectChanges();flushMicrotasks();
    expect(remote.listPaymentMethods).toHaveBeenCalledTimes(1);
    expect(fixture.componentInstance.modalOpen).toBeFalse();
  }));

  it('shares an in-flight check and does not treat a read failure as no cards', fakeAsync(() => {
    let finish!:(methods:[])=>void;
    remote.listPaymentMethods.and.returnValue(new Promise<[]>(resolve=>{finish=resolve;}));
    const page=mount().componentInstance;
    const first=page.precheckActivePaymentMethod();
    expect(page.precheckActivePaymentMethod()).toBe(first);
    flushMicrotasks();expect(api.paymentSession).toHaveBeenCalledTimes(1);
    finish([]);flushMicrotasks();expect(page.busy).toBeFalse();
    remote.listPaymentMethods.and.rejectWith(new AlgoBackPaymentApiError('NETWORK_ERROR'));
    const states: string[]=[];page.paymentMethodAvailabilityChange.subscribe(value=>states.push(value));
    void page.precheckActivePaymentMethod();flushMicrotasks();
    expect(states).toEqual(['UNKNOWN','ERROR']);expect(page.paymentCheckFailed).toBeTrue();
    expect(page.registeredPaymentMethodsSummary).toContain('Sin métodos');
  }));

  it('eligibility failure after approved registration cannot turn the card into a rejected result', fakeAsync(() => {
    remote.listPaymentMethods.and.returnValues(Promise.resolve([]),
      Promise.resolve([{id:42,brand:'visa',last4:'4242',isDefault:true,isVerified:true}]));
    const page=startConfirmedThreeDs();
    expect(page.state).toBe('approved');
    api.billing.and.returnValue(throwError(()=>new Error('read unavailable')));
    page.close();void page.precheckActivePaymentMethod();flushMicrotasks();
    expect(page.state).toBe('approved');expect(remote.addPaymentMethod).toHaveBeenCalledTimes(1);
  }));

  it('a late positive eligibility read cannot override a newer failed check', fakeAsync(() => {
    const pending=new Subject<AlgoBackBillingOverview>();
    api.billing.and.returnValue(pending);
    remote.listPaymentMethods.and.resolveTo([{id:31,brand:'visa',last4:'0747',isDefault:true,isVerified:true}]);
    const page=mount().componentInstance;
    const states:string[]=[];page.paymentMethodAvailabilityChange.subscribe(value=>states.push(value));
    void page.open();flushMicrotasks();page.close();
    api.paymentSession.and.returnValue(throwError(()=>new Error('new read failed')));
    void page.open();flushMicrotasks();
    pending.next({...billing,paymentMethodCheck:{chargeable:true,methodId:31}});pending.complete();flushMicrotasks();
    expect(states.at(-1)).toBe('ERROR');page.close();
  }));

  it('a provider usage rejection blocks only that card and does not fake a deletion', fakeAsync(() => {
    remote.listPaymentMethods.and.resolveTo([
      {id:31,brand:'visa',last4:'0747',isDefault:true,isVerified:true},
      {id:32,brand:'visa',last4:'4242',isDefault:false,isVerified:true}]);
    remote.deletePaymentMethod.and.rejectWith(new AlgoBackPaymentApiError('TARJETA_EN_USO',409));
    const page=mount({...billing,subscriptionLinked:false}).componentInstance;void page.open();flushMicrotasks();
    void page.deletePaymentMethod(page.methods[0]!);flushMicrotasks();
    expect(page.blockedDeletionId).toBe(31);expect(page.methods.length).toBe(2);
    expect(page.error).toContain('vinculada a tu suscripción');
    void page.deletePaymentMethod(page.methods[0]!);flushMicrotasks();
    expect(remote.deletePaymentMethod).toHaveBeenCalledTimes(1);
    void page.deletePaymentMethod(page.methods[1]!);flushMicrotasks();
    expect(remote.deletePaymentMethod).toHaveBeenCalledTimes(2);page.close();
  }));

  function startConfirmedThreeDs(status: ThreeDsStatus = {state:'aprobada',
    paymentMethod:{id:42,brand:'visa',last4:'4242',isDefault:true,isVerified:true}}) {
    api.billing.and.returnValue(of({...billing,paymentMethodCheck:{chargeable:true,methodId:42}}));
    remote.addPaymentMethod.and.resolveTo({requiresThreeDs:true,sid:'sid_test_123',
      methodFrameUrl:'https://billing.example.test/pagos-3ds/method-form/sid_test_123'});
    remote.continueThreeDs.and.resolveTo(status);
    const page=mount().componentInstance;
    void page.open();flushMicrotasks();
    page.cardNumber='4111111111111111';page.expiration='12/29';page.cvc='123';page.cardholderName='Persona Prueba';
    void page.submitCard();flushMicrotasks();
    void page.onThreeDsFrameLoad();flushMicrotasks();
    return page;
  }

  it('cancelled capabilities prevent sessions and distinguish a historical mask from current eligibility',async()=>{
    const page=mount({...billing,state:'cancelada',recurringCard:'VISA ****0747',
      paymentMethodActions:{canList:false,canAdd:false,canDelete:false,canMakeDefault:false}}).componentInstance;
    expect(await page.precheckActivePaymentMethod()).toBe('RESTRICTED');
    await page.open();await page.showAddForm();
    expect(api.paymentSession).not.toHaveBeenCalled();
    expect(page.subscriptionCardSummary).toContain('Referencia histórica');
    expect(page.registeredPaymentMethodsSummary).toContain('Lista no consultada');
    expect(page.canAddCard).toBeFalse();expect(page.modalOpen).toBeFalse();
  });

  it('backend business restriction is sticky and does not turn into an empty card list or retry loop',async()=>{
    api.paymentSession.and.returnValue(throwError(()=>({status:409,error:{code:'ALGOBACK_PAYMENT_SETUP_NOT_ALLOWED'}})));
    const page=mount().componentInstance;
    await page.open();await page.open();await page.showAddForm();
    expect(api.paymentSession).toHaveBeenCalledTimes(1);
    expect(page.canAddCard).toBeFalse();expect(page.canListCards).toBeFalse();
    expect(page.error).toContain('No es posible agregar una tarjeta');
    expect(page.registeredPaymentMethodsSummary).not.toContain('Sin métodos activos');
  });

  it('linked subscription deletion is blocked before confirmation or requesting a deletion token',async()=>{
    const page=mount().componentInstance;
    await page.open();const calls=api.paymentSession.calls.count();
    await page.deletePaymentMethod({id:77,brand:'visa',last4:'0747',isDefault:true});
    expect(api.paymentSession.calls.count()).toBe(calls);expect(remote.deletePaymentMethod).not.toHaveBeenCalled();
  });

  function startDelayedChallenge() {
    remote.addPaymentMethod.and.resolveTo({requiresThreeDs:true,step:'challenge',sid:'sid_test_123',
      challengeFrameUrl:'https://billing.example.test/pagos-3ds/challenge/sid_test_123'});
    const fixture=mount();const page=fixture.componentInstance;
    void page.open();flushMicrotasks();void page.showAddForm();flushMicrotasks();
    page.cardNumber='4111111111111111';page.expiration='12/29';page.cvc='123';page.cardholderName='Persona Prueba';
    void page.submitCard();flushMicrotasks();fixture.detectChanges();
    return fixture;
  }

  it('procesando repetido conserva iframe y espera estado terminal aunque la tarjeta ya esté persistida', fakeAsync(() => {
    let reads=0;
    remote.threeDsStatus.and.callFake(async()=>++reads<=3
      ? {state:'procesando'} : {state:'aprobada',paymentMethodId:42});
    const fixture=startDelayedChallenge(),page=fixture.componentInstance;
    const frame=fixture.nativeElement.querySelector('iframe');
    remote.listPaymentMethods.and.resolveTo([{id:42,brand:'visa',last4:'4242',isDefault:true}]);
    for(let i=0;i<3;i++) {
      tick(2500);flushMicrotasks();fixture.detectChanges();
      expect(page.error).toBe('');expect(page.modalOpen).toBeTrue();
      expect(fixture.nativeElement.querySelector('iframe')).toBe(frame);
      expect(remote.listPaymentMethods).toHaveBeenCalledTimes(1);
      expect(page.compactBankProcessing).toBeTrue();
      expect(frame.getAttribute('aria-hidden')).toBe('true');
      expect(frame.getAttribute('tabindex')).toBe('-1');
      expect(fixture.nativeElement.textContent).toContain('Confirmando con tu banco');
    }
    const reveal=Array.from(fixture.nativeElement.querySelectorAll('button') as NodeListOf<HTMLButtonElement>).find(button=>button.textContent?.includes('Ver ventana del banco'))!;
    reveal.click();fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('iframe')).toBe(frame);
    expect(frame.getAttribute('aria-hidden')).toBeNull();
    tick(2500);flushMicrotasks();fixture.detectChanges();
    expect(page.modalOpen).toBeFalse();expect(page.state).toBe('approved');
    expect(fixture.nativeElement.textContent).toContain('Tarjeta registrada correctamente.');
    expect(page.registeredPaymentMethodsSummary).toContain('4242');
    expect(remote.addPaymentMethod).toHaveBeenCalledTimes(1);expect(remote.continueThreeDs).not.toHaveBeenCalled();
    expect(remote.makeDefault).not.toHaveBeenCalled();page.close();
  }));

  it('autorización vencida al consultar conserva SID indeterminado y recupera por GET sin repetir alta', fakeAsync(() => {
    remote.threeDsStatus.and.rejectWith(new AlgoBackPaymentApiError('SESSION_EXPIRED'));
    const page=startDelayedChallenge().componentInstance;tick(2500);flushMicrotasks();
    expect(page.state).toBe('pending-confirmation');expect(page.error).toBe('');expect(page.sid).toBe('sid_test_123');
    remote.threeDsStatus.and.resolveTo({state:'aprobada',paymentMethodId:42});
    remote.listPaymentMethods.and.resolveTo([{id:42,brand:'visa',last4:'4242',isDefault:true}]);
    void page.refreshConfirmedMethods();void page.refreshConfirmedMethods();flushMicrotasks();
    expect(page.modalOpen).toBeFalse();expect(page.state).toBe('approved');
    expect(remote.addPaymentMethod).toHaveBeenCalledTimes(1);expect(remote.threeDsStatus).toHaveBeenCalledTimes(2);
    expect(api.paymentSession.calls.mostRecent().args).toEqual(['elegir_tarjeta']);page.close();
  }));

  for(const code of ['REQUEST_TIMEOUT','NETWORK_ERROR','PROVIDER_UNAVAILABLE']) it(`lectura ${code} conserva iframe y reanuda polling sin repetir alta`, fakeAsync(() => {
    remote.threeDsStatus.and.rejectWith(new AlgoBackPaymentApiError(code));
    const fixture=startDelayedChallenge(),page=fixture.componentInstance;
    const frame=fixture.nativeElement.querySelector('iframe');tick(2500);flushMicrotasks();fixture.detectChanges();
    expect(page.state).toBe('challenge');expect(page.error).toBe('');
    expect(fixture.nativeElement.querySelector('iframe')).toBe(frame);
    remote.threeDsStatus.and.resolveTo({state:'aprobada',paymentMethodId:42});
    remote.listPaymentMethods.and.resolveTo([{id:42,brand:'visa',last4:'4242',isDefault:true}]);
    tick(2500);flushMicrotasks();expect(page.state).toBe('approved');expect(page.modalOpen).toBeFalse();
    expect(remote.addPaymentMethod).toHaveBeenCalledTimes(1);page.close();
  }));

  for(const status of [401,403]) it(`recuperación 3DS no renueva autorización tras rechazo principal ${status}`, fakeAsync(() => {
    remote.threeDsStatus.and.rejectWith(new AlgoBackPaymentApiError('SESSION_EXPIRED'));
    const page=startDelayedChallenge().componentInstance;tick(2500);flushMicrotasks();
    api.paymentSession.and.returnValue(throwError(()=>new HttpErrorResponse({status})));
    void page.refreshConfirmedMethods();flushMicrotasks();
    expect(page.state).toBe(status===401?'auth-required':'error');
    expect(remote.threeDsStatus).toHaveBeenCalledTimes(1);
    expect(remote.addPaymentMethod).toHaveBeenCalledTimes(1);expect(page.canRecoverVerification).toBeFalse();page.close();
  }));

  it('vencimiento de autorización con Challenge en curso no afirma rechazo ni aprobación', fakeAsync(() => {
    api.paymentSession.and.returnValue(of({...session,expiresAt:new Date(Date.now()+10000).toISOString()}));
    remote.threeDsStatus.and.resolveTo({state:'procesando'});
    const fixture=startDelayedChallenge(),page=fixture.componentInstance;tick(10001);flushMicrotasks();fixture.detectChanges();
    expect(page.state).toBe('pending-confirmation');expect(page.error).toBe('');expect(page.sid).toBe('sid_test_123');
    expect(fixture.nativeElement.textContent).toContain('No se ha confirmado el resultado');
    expect(fixture.nativeElement.textContent).not.toContain('La tarjeta fue verificada');
    expect(remote.addPaymentMethod).toHaveBeenCalledTimes(1);page.close();
  }));

  it('aprobada con método presente actualiza Tarjetas y pagos sin otra alta', fakeAsync(() => {
    remote.listPaymentMethods.and.returnValues(Promise.resolve([]),
      Promise.resolve([{id:42,brand:'visa',last4:'4242',isDefault:true}]));
    const page=startConfirmedThreeDs();
    expect(page.state).toBe('approved');expect(page.registeredPaymentMethodsSummary).toContain('4242');
    expect(remote.addPaymentMethod).toHaveBeenCalledTimes(1);expect(remote.continueThreeDs).toHaveBeenCalledTimes(1);
    expect(remote.makeDefault).not.toHaveBeenCalled();page.close();
  }));

  it('lista inicialmente vacía se sincroniza después de varios segundos con lecturas limitadas', fakeAsync(() => {
    remote.listPaymentMethods.and.returnValues(Promise.resolve([]),Promise.resolve([]),Promise.resolve([]),
      Promise.resolve([{id:42,brand:'visa',last4:'4242',isDefault:true}]));
    const page=startConfirmedThreeDs();
    expect(page.state).toBe('verified-syncing');expect(page.error).toBe('');
    tick(2500);flushMicrotasks();expect(page.state).toBe('verified-syncing');
    tick(2500);flushMicrotasks();expect(page.state).toBe('approved');
    expect(remote.listPaymentMethods).toHaveBeenCalledTimes(4);expect(remote.addPaymentMethod).toHaveBeenCalledTimes(1);
    page.close();
  }));

  it('timeout de sincronización conserva aprobación y permite consulta con sesión nueva', fakeAsync(() => {
    let reads=0;
    remote.listPaymentMethods.and.callFake(()=>++reads===1 ? Promise.resolve([])
      : Promise.reject(new AlgoBackPaymentApiError('REQUEST_TIMEOUT')));
    const page=startConfirmedThreeDs();tick(5000);flushMicrotasks();
    expect(page.state).toBe('pending-confirmation');expect(page.error).toBe('');
    remote.listPaymentMethods.and.resolveTo([{id:42,brand:'visa',last4:'4242',isDefault:true}]);
    void page.refreshConfirmedMethods();flushMicrotasks();
    expect(api.paymentSession.calls.mostRecent().args).toEqual(['elegir_tarjeta']);
    expect(page.state).toBe('approved');expect(page.registeredPaymentMethodsSummary).toContain('4242');
    expect(remote.addPaymentMethod).toHaveBeenCalledTimes(1);expect(remote.continueThreeDs).toHaveBeenCalledTimes(1);
    page.close();
  }));

  it('red temporal durante lectura se recupera sin repetir operaciones de tarjeta', fakeAsync(() => {
    let reads=0;
    remote.listPaymentMethods.and.callFake(()=> {
      reads++;
      if(reads===1) return Promise.resolve([]);
      if(reads===2) return Promise.reject(new AlgoBackPaymentApiError('NETWORK_ERROR'));
      return Promise.resolve([{id:42,brand:'visa',last4:'4242',isDefault:true}]);
    });
    const page=startConfirmedThreeDs();tick(2500);flushMicrotasks();
    expect(page.state).toBe('approved');expect(remote.continueThreeDs).toHaveBeenCalledTimes(1);page.close();
  }));

  it('expiración durante lectura aprobada no se presenta como verificación fallida', fakeAsync(() => {
    let resolve!: (methods: Array<{id:number;brand:string;last4:string;isDefault:boolean}>) => void;
    remote.listPaymentMethods.and.returnValues(Promise.resolve([]),new Promise(done=>{resolve=done;}));
    const page=startConfirmedThreeDs();tick(600000);flushMicrotasks();
    expect(page.state).toBe('pending-confirmation');
    resolve([{id:42,brand:'visa',last4:'4242',isDefault:true}]);flushMicrotasks();
    expect(page.state).toBe('pending-confirmation');expect(remote.makeDefault).not.toHaveBeenCalled();page.close();
  }));

  it('cancelar durante espera impide lecturas adicionales y aprobación tardía', fakeAsync(() => {
    const page=startConfirmedThreeDs();const reads=remote.listPaymentMethods.calls.count();
    page.close();flushMicrotasks();tick(5000);flushMicrotasks();
    expect(remote.listPaymentMethods.calls.count()).toBe(reads);expect(page.modalOpen).toBeFalse();
    expect(page.state).not.toBe('approved');
  }));

  it('una actualización tardía de suscripción fallida no revoca el registro confirmado', fakeAsync(() => {
    remote.listPaymentMethods.and.returnValues(Promise.resolve([]),
      Promise.resolve([{id:42,brand:'visa',last4:'4242',isDefault:true}]));
    api.reconcileAlgoBackBilling.and.returnValue(throwError(()=>({status:503})));
    const page=startConfirmedThreeDs();void page.onThreeDsFrameLoad();flushMicrotasks();
    expect(page.state).toBe('approved');expect(page.error).toBe('');
    expect(remote.continueThreeDs).toHaveBeenCalledTimes(1);page.close();
  }));

  it('recarga consulta el método persistido y no registra otra tarjeta', async () => {
    remote.listPaymentMethods.and.resolveTo([{id:42,brand:'visa',last4:'4242',isDefault:true}]);
    const fixture=mount();await fixture.componentInstance.open();fixture.detectChanges();
    expect(fixture.componentInstance.registeredPaymentMethodsSummary).toContain('4242');
    expect(remote.addPaymentMethod).not.toHaveBeenCalled();fixture.destroy();
  });

  it('rechazo auténtico sigue siendo rechazo y no inicia sincronización', fakeAsync(() => {
    const page=startConfirmedThreeDs({state:'rechazada'});
    expect(page.state).toBe('rejected');expect(page.error).toContain('rechazada');
    expect(remote.listPaymentMethods).toHaveBeenCalledTimes(1);expect(remote.makeDefault).not.toHaveBeenCalled();page.close();
  }));

  it('sesión que expira antes de aprobar sigue solicitando una sesión nueva', fakeAsync(() => {
    const page=mount().componentInstance;void page.open();flushMicrotasks();tick(600000);flushMicrotasks();
    expect(page.state).toBe('expired');expect(remote.addPaymentMethod).not.toHaveBeenCalled();page.close();
  }));

  it('ofrece recuperación dentro del diálogo cuando vence la autorización temporal', fakeAsync(() => {
    const fixture=mount();const page=fixture.componentInstance;
    void page.open();flushMicrotasks();tick(600000);fixture.detectChanges();
    expect(page.state).toBe('expired');
    const retry=Array.from(fixture.nativeElement.querySelectorAll('button') as NodeListOf<HTMLButtonElement>)
      .find(button=>button.textContent?.includes('Verificar nuevamente'));
    expect(retry).toBeDefined();
    expect(fixture.nativeElement.textContent).not.toContain('No se completó la verificación');
    expect(remote.addPaymentMethod).not.toHaveBeenCalled();page.close();
  }));

  it('ignora un fallo tardío al cerrar y abrir una verificación nueva', fakeAsync(() => {
    const old=new Subject<typeof session>();api.paymentSession.and.returnValue(old);
    const page=mount().componentInstance;void page.open();page.close();
    api.paymentSession.and.returnValue(of(session));void page.open();flushMicrotasks();
    old.error(new Error('old request failed'));flushMicrotasks();
    expect(page.error).toBe('');expect(page.state).toBe('list');page.close();
  }));

  it('un fallo de la ventana anterior no desbloquea ni cancela la petición nueva pendiente', fakeAsync(() => {
    const old=new Subject<typeof session>(),current=new Subject<typeof session>();
    api.paymentSession.and.returnValue(old);const page=mount().componentInstance;
    void page.open();page.close();api.paymentSession.and.returnValue(current);void page.open();
    old.error(new Error('late failure'));flushMicrotasks();
    expect(page.busy).toBeTrue();expect(page.error).toBe('');expect(remote.setSession).not.toHaveBeenCalled();
    current.next(session);current.complete();flushMicrotasks();expect(page.busy).toBeFalse();page.close();
  }));

  it('descarta una comprobación #21 anterior al cerrar el diálogo', fakeAsync(() => {
    const late=new Subject<AlgoBackBillingOverview>();api.billing.and.returnValue(late);
    const page=mount({...billing,updatedContractEnabled:true,paymentMethodActions:{canList:true,canAdd:true,canDelete:false,canMakeDefault:true}}).componentInstance;
    const states:string[]=[];page.paymentMethodAvailabilityChange.subscribe(value=>states.push(value));
    void page.open();flushMicrotasks();page.close();
    late.next({...billing,paymentMethodCheck:{chargeable:true,methodId:31}});late.complete();flushMicrotasks();
    expect(states).not.toContain('AVAILABLE');
  }));

  it('al cerrar informa si la comprobación de disponibilidad quedó sin resultado', fakeAsync(() => {
    const late=new Subject<AlgoBackBillingOverview>();api.billing.and.returnValue(late);
    const page=mount({...billing,updatedContractEnabled:true,paymentMethodActions:{canList:true,canAdd:true,canDelete:false,canMakeDefault:true}}).componentInstance;
    const closes:boolean[]=[];page.closed.subscribe(event=>closes.push(event.availabilityPending));
    void page.open();flushMicrotasks();page.close();
    late.next({...billing,paymentMethodCheck:{chargeable:true,methodId:31}});late.complete();flushMicrotasks();
    api.billing.and.returnValue(of({...billing,paymentMethodCheck:{chargeable:true,methodId:31}}));
    void page.open();flushMicrotasks();page.close();
    expect(closes).toEqual([true,false]);
  }));

  it('recupera con lectura fresca, comparte doble clic y no repite operaciones monetarias', fakeAsync(() => {
    const page=mount().componentInstance;void page.open();flushMicrotasks();tick(600000);
    const pending=new Subject<typeof session>();api.paymentSession.and.returnValue(pending);
    void page.recoverVerification();void page.recoverVerification();
    expect(api.paymentSession).toHaveBeenCalledTimes(2);
    pending.next({...session,expiresAt:new Date(Date.now()+600000).toISOString()});pending.complete();flushMicrotasks();
    expect(page.state).toBe('list');expect(page.error).toBe('');expect(page.busy).toBeFalse();
    expect(api.paymentSession.calls.mostRecent().args).toEqual(['elegir_tarjeta']);
    expect(remote.addPaymentMethod).not.toHaveBeenCalled();expect(remote.makeDefault).not.toHaveBeenCalled();
    expect(remote.deletePaymentMethod).not.toHaveBeenCalled();page.close();
  }));

  for (const status of [401,403]) it(`no renueva una autorización sensible tras HTTP ${status} de AlgoCrédito`, fakeAsync(() => {
    api.paymentSession.and.returnValue(throwError(()=>new HttpErrorResponse({status})));
    const page=mount().componentInstance;void page.open();flushMicrotasks();
    expect(page.canRecoverVerification).toBeFalse();
    expect(page.state).toBe(status===401?'auth-required':'error');
    void page.recoverVerification();flushMicrotasks();expect(api.paymentSession).toHaveBeenCalledTimes(1);
    expect(remote.listPaymentMethods).not.toHaveBeenCalled();page.close();
  }));

  it('un DELETE con respuesta perdida se recupera consultando y nunca se repite automáticamente', fakeAsync(() => {
    remote.listPaymentMethods.and.resolveTo([{id:31,brand:'visa',last4:'0747',isDefault:true,isVerified:true}]);
    remote.deletePaymentMethod.and.rejectWith(new AlgoBackPaymentApiError('REQUEST_TIMEOUT'));
    const page=mount({...billing,subscriptionLinked:false}).componentInstance;
    void page.open();flushMicrotasks();void page.deletePaymentMethod(page.methods[0]!);flushMicrotasks();
    expect(page.success).toBe('');expect(page.canRecoverVerification).toBeTrue();
    remote.listPaymentMethods.and.resolveTo([]);void page.recoverVerification();flushMicrotasks();
    expect(page.methods).toEqual([]);expect(remote.deletePaymentMethod).toHaveBeenCalledTimes(1);page.close();
  }));

  it('doble consulta pendiente comparte una sola recuperación y no repite alta', fakeAsync(() => {
    const page=startConfirmedThreeDs();tick(5000);flushMicrotasks();
    expect(page.state).toBe('pending-confirmation');
    remote.listPaymentMethods.and.resolveTo([{id:42,brand:'visa',last4:'4242',isDefault:true}]);
    void page.refreshConfirmedMethods();void page.refreshConfirmedMethods();flushMicrotasks();
    expect(api.paymentSession).toHaveBeenCalledTimes(2);expect(page.state).toBe('approved');
    expect(remote.addPaymentMethod).toHaveBeenCalledTimes(1);expect(remote.continueThreeDs).toHaveBeenCalledTimes(1);page.close();
  }));

  it('selección predeterminada incierta conserva aprobación y se recupera solo por lectura', fakeAsync(() => {
    remote.listPaymentMethods.and.returnValues(Promise.resolve([]),
      Promise.resolve([{id:42,brand:'visa',last4:'4242',isDefault:false}]));
    remote.makeDefault.and.rejectWith(new AlgoBackPaymentApiError('NETWORK_ERROR'));
    const page=startConfirmedThreeDs();expect(page.state).toBe('pending-confirmation');expect(page.error).toBe('');
    remote.listPaymentMethods.and.resolveTo([{id:42,brand:'visa',last4:'4242',isDefault:true}]);
    void page.refreshConfirmedMethods();flushMicrotasks();
    expect(page.state).toBe('approved');expect(remote.makeDefault).toHaveBeenCalledTimes(1);page.close();
  }));

  it('verificado por POST con estado no disponible queda pendiente y recupera el ID por GET', fakeAsync(() => {
    const page=startConfirmedThreeDs({state:'pendiente',verificationConfirmed:true});
    expect(page.state).toBe('pending-confirmation');expect(page.error).toBe('');
    remote.threeDsStatus.and.resolveTo({state:'aprobada',paymentMethodId:42});
    remote.listPaymentMethods.and.resolveTo([{id:42,brand:'visa',last4:'4242',isDefault:true}]);
    void page.refreshConfirmedMethods();flushMicrotasks();
    expect(remote.threeDsStatus).toHaveBeenCalledOnceWith('sid_test_123');expect(page.state).toBe('approved');
    expect(remote.continueThreeDs).toHaveBeenCalledTimes(1);expect(remote.addPaymentMethod).toHaveBeenCalledTimes(1);page.close();
  }));

  it('otra recuperación de estado pendiente conserva la referencia y solo repite GET', fakeAsync(() => {
    const page=startConfirmedThreeDs({state:'pendiente',verificationConfirmed:true});
    remote.threeDsStatus.and.rejectWith(new AlgoBackPaymentApiError('NETWORK_ERROR'));
    void page.refreshConfirmedMethods();flushMicrotasks();expect(page.state).toBe('pending-confirmation');
    remote.threeDsStatus.and.resolveTo({state:'aprobada',paymentMethodId:42});
    remote.listPaymentMethods.and.resolveTo([{id:42,brand:'visa',last4:'4242',isDefault:true}]);
    void page.refreshConfirmedMethods();flushMicrotasks();
    expect(remote.threeDsStatus.calls.allArgs()).toEqual([['sid_test_123'],['sid_test_123']]);
    expect(page.state).toBe('approved');expect(remote.continueThreeDs).toHaveBeenCalledTimes(1);page.close();
  }));

  it('confirmación compacta ofrece tarjeta enmascarada y plan solo para una cuenta elegible sin contrato', fakeAsync(() => {
    remote.listPaymentMethods.and.returnValues(Promise.resolve([]),
      Promise.resolve([{id:42,brand:'visa',last4:'4242',isDefault:true}]));
    const fixture=mount({...billing,subscriptionLinked:false});
    fixture.componentRef.setInput('canContinueToPlans',true);
    const page=fixture.componentInstance;
    remote.addPaymentMethod.and.resolveTo({requiresThreeDs:false,paymentMethod:{id:42,brand:'visa',last4:'4242',isDefault:true}});
    void page.open();flushMicrotasks();page.cardNumber='4111111111111111';page.expiration='12/29';page.cvc='123';page.cardholderName='Persona Prueba';
    void page.submitCard();flushMicrotasks();fixture.detectChanges();
    const dialog=fixture.nativeElement.querySelector('[role=dialog]') as HTMLElement;
    expect(dialog.querySelector('.payment-modal.is-outcome')).not.toBeNull();
    expect(dialog.textContent).toContain('Visa •••• 4242');
    expect(dialog.textContent).not.toContain('estado recibido de AlgoBack');
    const next=spyOn(page.plansRequested,'emit');
    page.continueToPlans();expect(next).toHaveBeenCalledTimes(1);expect(page.modalOpen).toBeFalse();
    expect(remote.addPaymentMethod).toHaveBeenCalledTimes(1);expect(api.reconcileAlgoBackBilling).not.toHaveBeenCalled();
  }));

  it('una suscripción vinculada no ofrece contratar otro plan desde la confirmación', fakeAsync(() => {
    remote.listPaymentMethods.and.returnValues(Promise.resolve([]),
      Promise.resolve([{id:42,brand:'visa',last4:'4242',isDefault:true}]));
    const page=startConfirmedThreeDs();
    page.canContinueToPlans=true;
    const next=spyOn(page.plansRequested,'emit');page.continueToPlans();
    expect(next).not.toHaveBeenCalled();expect(page.state).toBe('approved');expect(page.modalOpen).toBeFalse();page.close();
  }));

  it('pendiente y rechazo no ofrecen selección de plan ni mensajes de éxito', fakeAsync(() => {
    const page=startConfirmedThreeDs({state:'pendiente',verificationConfirmed:true});
    page.canContinueToPlans=true;
    const next=spyOn(page.plansRequested,'emit');page.continueToPlans();
    expect(next).not.toHaveBeenCalled();expect(page.state).toBe('pending-confirmation');page.close();
  }));

  it('muestra estado vacío normal para success:true con data vacía', async () => {
    const fixture = mount();
    await fixture.componentInstance.open();
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('No tienes métodos de pago registrados.');
    expect(fixture.nativeElement.textContent).not.toContain('No fue posible conectar');
    expect(fixture.nativeElement.textContent).toContain('Agregar tarjeta');
  });

  it('renderiza métodos devueltos dentro de data', async () => {
    remote.listPaymentMethods.and.resolveTo([
      { id: 31, brand: 'Visa', last4: '1111', isDefault: true,
      }
    ]);
    const fixture = mount();
    await fixture.componentInstance.open();
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Visa •••• 1111');
    expect(fixture.nativeElement.textContent).not.toContain('No tienes métodos de pago registrados.');
  });

  it('muestra Visa terminada en 0747 como predeterminada y sin error de respuesta', async () => {
    remote.listPaymentMethods.and.resolveTo([
      { id: 36, brand: 'visa', last4: '0747', isDefault: true,
        isActive: true, isVerified: true }
    ]);
    const fixture = mount();
    await fixture.componentInstance.open();
    fixture.detectChanges();

    const text = fixture.nativeElement.textContent as string;
    expect(text).toContain('Visa •••• 0747');
    expect(text).toContain('Predeterminada');
    expect(text).not.toContain('El servicio de tarjetas devolvió una respuesta no válida.');
  });

  it('no confunde una tarjeta registrada con una tarjeta asociada a una suscripción inexistente', () => {
    const trialBilling = { ...billing, subscriptionLinked: false, provisioningStatus: 'TENANT_CREATED' as const,
      state: null, recurringCard: 'VISA •••• 0747', freshness: 'ABSENT' as const };
    const page = mount(trialBilling).componentInstance;
    expect(page.subscriptionCardSummary)
      .toBe('No aplica: todavía no hay una suscripción contratada.');
  });

  it('presenta método del tenant separado y permite solicitar eliminación contractual', async () => {
    remote.listPaymentMethods.and.resolveTo([
      { id: 77, brand: 'Visa', last4: '0747', isDefault: true, isVerified:true,
      }
    ]);
    const trialBilling = { ...billing, subscriptionLinked: false,
      provisioningStatus: 'TENANT_CREATED' as const, state: null,
      recurringCard: null, freshness: 'ABSENT' as const };
    const fixture = mount(trialBilling);
    await fixture.componentInstance.open();
    fixture.detectChanges();
    const text = fixture.nativeElement.textContent as string;
    expect(text).toContain('MÉTODOS REGISTRADOS');
    expect(text).toContain('Visa •••• 0747 · Predeterminada');
    expect(fixture.componentInstance.subscriptionCardSummary)
      .toBe('No aplica: todavía no hay una suscripción contratada.');
    expect(text).toContain('Eliminar');
  });

  it('agrupa las acciones de cada tarjeta en un menú contextual dentro del diálogo', async () => {
    const methods = [
      { id: 77, brand: 'Visa', last4: '0747', isDefault: true, isVerified: true },
      { id: 78, brand: 'Visa', last4: '4242', isDefault: false, isVerified: true },
      { id: 79, brand: 'Visa', last4: '1111', isDefault: false, isVerified: false }
    ];
    remote.listPaymentMethods.and.resolveTo(methods);
    const fixture = mount({ ...billing, subscriptionLinked: false, state: null,
      paymentMethodActions: { canList: true, canAdd: true, canDelete: true, canMakeDefault: true } });
    const page = fixture.componentInstance;
    await page.open();
    fixture.detectChanges();
    const rows = Array.from(fixture.nativeElement.querySelectorAll('.method-list li')) as HTMLElement[];
    expect(rows.length).toBe(3);
    expect(rows[0].querySelector('.row-menu-trigger')?.getAttribute('aria-label')).toBe('Acciones de Visa terminada en 0747');
    expect(page.methodActions(methods[0]).map(action => action.id)).toEqual(['delete']);
    expect(page.methodActions(methods[1]).map(action => action.id)).toEqual(['default', 'delete']);
    const unverified = page.methodActions(methods[2])[0];
    expect(unverified.disabled).toBeTrue();
    expect(unverified.disabledReason).toBe('La tarjeta aún no está verificada.');
    expect(page.methodActions(methods[1]).find(action => action.id === 'delete')?.danger).toBeTrue();
    spyOn(page, 'deletePaymentMethod').and.resolveTo();
    page.onMethodAction(methods[1], 'delete');
    expect(page.deletePaymentMethod).toHaveBeenCalledOnceWith(methods[1]);
    (rows[1].querySelector('.row-menu-trigger') as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.payment-modal .row-menu-list:not([hidden])')).not.toBeNull();
  });

  it('conserva el borrado autorizado para contratos terminados', () => {
    const fixture = mount();
    for (const state of ['cancelada', 'cancelada_pendiente', 'expirada'] as const) {
      fixture.componentRef.setInput('billing', { ...billing, state,
        paymentMethodActions: { canList: true, canAdd: true, canDelete: true, canMakeDefault: true } });
      fixture.detectChanges();
      expect(fixture.componentInstance.canDeleteCard).toBeTrue();
    }
  });

  it('no ofrece borrar con contrato vigente aunque llegue una capacidad contradictoria', async () => {
    const method = { id: 77, brand: 'Visa', last4: '0747', isDefault: true };
    remote.listPaymentMethods.and.resolveTo([method]);
    const fixture = mount({ ...billing, state: 'activa',
      paymentMethodActions: { canList: true, canAdd: true, canDelete: true, canMakeDefault: true } });
    await fixture.componentInstance.open();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.method-actions .danger')).toBeNull();
    await fixture.componentInstance.deletePaymentMethod(method);
    expect(confirmation.ask).not.toHaveBeenCalled();
    expect(remote.deletePaymentMethod).not.toHaveBeenCalled();
  });

  it('oculta eliminar cuando backend bloquea el borrado y conserva consulta y alta', async () => {
    const method = { id: 77, brand: 'Visa', last4: '0747', isDefault: true, isVerified: true };
    remote.listPaymentMethods.and.resolveTo([method]);
    const fixture = mount({ ...billing, updatedContractEnabled: true,
      paymentMethodActions: { canList: true, canAdd: true, canDelete: false, canMakeDefault: true } });
    await fixture.componentInstance.open();
    fixture.detectChanges();
    const buttons = Array.from(fixture.nativeElement.querySelectorAll('button')) as HTMLButtonElement[];
    expect(buttons.some(button => button.textContent?.includes('Eliminar'))).toBeFalse();
    expect(buttons.some(button => button.textContent?.includes('Agregar tarjeta') && !button.disabled)).toBeTrue();
    expect(fixture.nativeElement.textContent).toContain('La eliminación estará disponible');
    await fixture.componentInstance.deletePaymentMethod(method);
    expect(confirmation.ask).not.toHaveBeenCalled();
    expect(remote.deletePaymentMethod).not.toHaveBeenCalled();
  });

  it('pide confirmación, sesión eliminar_tarjeta, borra por id AlgoBack y refresca la lista', async () => {
    const method = { id: 77, brand: 'Visa', last4: '0747', isDefault: true };
    remote.listPaymentMethods.and.callFake(async () =>
      remote.listPaymentMethods.calls.count() === 1 ? [method] : []);
    remote.deletePaymentMethod.and.resolveTo({ message: 'Metodo de pago eliminado' });
    const fixture = mount();
    const page = fixture.componentInstance;
    page.billing={...page.billing,subscriptionLinked:false};
    await page.open();
    await page.deletePaymentMethod(method);
    fixture.detectChanges();

    expect(confirmation.ask).toHaveBeenCalledWith(jasmine.objectContaining({
      title: 'Eliminar método de pago', confirmLabel: 'Eliminar tarjeta', tone: 'danger'
    }));
    expect(api.paymentSession.calls.allArgs()).toEqual([
      ['elegir_tarjeta'], ['eliminar_tarjeta'], ['elegir_tarjeta']
    ]);
    expect(remote.deletePaymentMethod).toHaveBeenCalledOnceWith(77);
    expect(remote.listPaymentMethods).toHaveBeenCalledTimes(2);
    expect(page.methods).toEqual([]);
    expect(fixture.nativeElement.textContent).toContain('Metodo de pago eliminado');
    expect(remote.clear).toHaveBeenCalled();
  });

  it('explica TARJETA_EN_USO sin inferir que agregar otra sustituya el vínculo', async () => {
    const method = { id: 77, brand: 'Visa', last4: '0747', isDefault: true };
    remote.listPaymentMethods.and.resolveTo([method]);
    remote.deletePaymentMethod.and.rejectWith(new AlgoBackPaymentApiError(
      'TARJETA_EN_USO', 409, 'Agrega otra tarjeta antes de retirar esta.'
    ));
    const fixture = mount();
    const page = fixture.componentInstance;
    page.billing={...page.billing,subscriptionLinked:false};
    await page.open();
    await page.deletePaymentMethod(method);
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent)
      .toContain('Esta tarjeta está vinculada a tu suscripción y no puede eliminarse mientras siga en uso.');
    expect(fixture.nativeElement.textContent).toContain('Agregar otra tarjeta');
    expect(api.paymentSession.calls.allArgs()).toEqual([
      ['elegir_tarjeta'], ['eliminar_tarjeta']
    ]);
  });

  it('preconsulta #13 con una sesión elegir_tarjeta nueva y elimina el token al terminar', async () => {
    remote.listPaymentMethods.and.resolveTo([
      { id: 77, brand: 'Visa', last4: '0747', isDefault: true, isVerified:true,
      }
    ]);
    const fixture = mount();
    const page = fixture.componentInstance;
    api.billing.and.returnValue(of({...billing,paymentMethodCheck:{chargeable:true,methodId:77}}));
    const result = await page.precheckActivePaymentMethod();
    expect(result).toBe('AVAILABLE');
    expect(api.paymentSession).toHaveBeenCalledOnceWith('elegir_tarjeta');
    expect(remote.setSession).toHaveBeenCalledOnceWith(session);
    expect(remote.listPaymentMethods).toHaveBeenCalledOnceWith();
    expect(remote.clear).toHaveBeenCalled();
    const persisted = (storage: Storage) => Array.from({ length: storage.length }, (_, index) => {
      const key = storage.key(index);
      return key === null ? '' : `${key} ${storage.getItem(key) ?? ''}`;
    }).join(' ');
    expect(persisted(localStorage)).not.toContain(session.token);
    expect(persisted(sessionStorage)).not.toContain(session.token);
  });

  it('distingue que no hay métodos en la respuesta fresca de AlgoBack', async () => {
    const fixture = mount();
    const page = fixture.componentInstance;
    expect(await page.precheckActivePaymentMethod()).toBe('NONE');
  });

  it('rechaza un método activo sin verificar aunque #21 confirme su vigencia', async () => {
    remote.listPaymentMethods.and.resolveTo([
      { id: 77, brand: 'Visa', last4: '0747', isDefault: false,
        isActive: true, isVerified: false
      }
    ]);
    const fixture = mount();
    api.billing.and.returnValue(of({...billing,paymentMethodCheck:{chargeable:true,methodId:77}}));
    expect(await fixture.componentInstance.precheckActivePaymentMethod()).toBe('UNVERIFIED');
    expect(api.paymentSession).toHaveBeenCalledOnceWith('elegir_tarjeta');
  });

  it('muestra error controlado si AlgoBack entrega una estructura inválida', async () => {
    remote.listPaymentMethods.and.rejectWith(
      new AlgoBackPaymentApiError('RESPONSE_INVALID')
    );
    const fixture = mount();
    await fixture.componentInstance.open();
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain(
      'No fue posible completar la verificación. Inténtalo nuevamente.'
    );
    expect(fixture.nativeElement.textContent).not.toContain('No tienes métodos de pago registrados.');
  });

  it('muestra mensaje de conexión ante un fallo de red', async () => {
    remote.listPaymentMethods.and.rejectWith(new AlgoBackPaymentApiError('NETWORK_ERROR'));
    const fixture = mount();
    await fixture.componentInstance.open();
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain(
      'No fue posible conectar con el servicio de tarjetas.'
    );
  });

  it('solicita sesión con propósito y la descarta al cerrar', async () => {
    const page = mount().componentInstance;
    await page.open();
    expect(api.paymentSession).toHaveBeenCalledOnceWith('elegir_tarjeta');
    expect(remote.setSession).toHaveBeenCalledOnceWith(session);
    page.cardNumber = '4111111111111111'; page.cvc = '123'; page.expiration = '12/29';
    page.close();
    expect(page.cardNumber).toBe(''); expect(page.cvc).toBe(''); expect(page.expiration).toBe('');
    expect(remote.clear).toHaveBeenCalled();
  });

  it('al pulsar Agregar tarjeta abre el formulario y pide sesión sin repetir el GET', async () => {
    const fixture = mount();
    const page = fixture.componentInstance;
    const pendingSession = new Subject<typeof session>();
    api.paymentSession.and.returnValues(of(session), pendingSession);
    await page.open();
    fixture.detectChanges();
    const buttons = fixture.nativeElement.querySelectorAll('button') as NodeListOf<HTMLButtonElement>;
    const addButton = Array.from(buttons)
      .find(button => button.textContent?.includes('Agregar tarjeta'));
    expect(addButton).toBeTruthy();
    addButton!.click();
    fixture.detectChanges();
    expect(page.state).toBe('add');
    expect(fixture.nativeElement.querySelector('form')).not.toBeNull();
    expect(page.busy).toBeTrue();
    page.cardNumber = '4111111111111111'; page.expiration = '12/29';
    page.cvc = '123'; page.cardholderName = 'Persona Prueba';
    await page.submitCard();
    expect(remote.addPaymentMethod).not.toHaveBeenCalled();
    expect(remote.listPaymentMethods).toHaveBeenCalledTimes(1);
    pendingSession.next(session);
    pendingSession.complete();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(api.paymentSession.calls.allArgs()).toEqual([
      ['elegir_tarjeta'], ['agregar_tarjeta']
    ]);
    expect(remote.setSession).toHaveBeenCalledTimes(2);
    expect(page.state).toBe('add');
    expect(fixture.nativeElement.querySelector('form')).not.toBeNull();
    expect(remote.listPaymentMethods).toHaveBeenCalledTimes(1);
  });

  it('descarta una sesión que llega después de cerrar el modal', async () => {
    const pending = new Subject<typeof session>();
    api.paymentSession.and.returnValue(pending);
    const page = mount().componentInstance;
    const opening = page.open();
    page.close();
    pending.next(session); pending.complete();
    await opening;
    expect(remote.setSession).not.toHaveBeenCalled();
  });

  it('PAN/CVC van solo al cliente directo y se limpian tras enviar', async () => {
    remote.listPaymentMethods.and.returnValues(Promise.resolve([]),
      Promise.resolve([{id:31,brand:'visa',last4:'1111',isDefault:false}]),
      Promise.resolve([{id:31,brand:'visa',last4:'1111',isDefault:true}]));
    remote.addPaymentMethod.and.resolveTo({ requiresThreeDs: false,
      paymentMethod: { id: 31, brand: 'visa', last4: '1111', isDefault: true } });
    const page = mount().componentInstance;
    await page.open();
    page.state = 'add'; page.cardNumber = '4111 1111 1111 1111'; page.expiration = '12/29';
    page.cvc = '123'; page.cardholderName = 'Persona Prueba';
    await page.submitCard();
    const sent = remote.addPaymentMethod.calls.mostRecent().args[0];
    expect(sent.cardNumber).toBe('4111111111111111'); expect(sent.cvc).toBe('123');
    expect(sent.expiration).toBe('12/29');
    expect(api.paymentSession.calls.allArgs().flat().join(' ')).not.toContain('4111111111111111');
    expect(api.paymentSession.calls.allArgs().flat().join(' ')).not.toContain('123');
    expect(page.cardNumber).toBe(''); expect(page.cvc).toBe('');
    expect(api.reconcileAlgoBackBilling).toHaveBeenCalled();
    expect(remote.makeDefault).toHaveBeenCalledOnceWith(31);
    expect(remote.listPaymentMethods).toHaveBeenCalledTimes(3);
    expect(page.state).toBe('approved');
  });

  it('en prueba marca la tarjeta predeterminada sin llamar APIs de suscripción inexistente', async () => {
    remote.listPaymentMethods.and.returnValues(Promise.resolve([]),
      Promise.resolve([{id:31,brand:'visa',last4:'1111',isDefault:false}]),
      Promise.resolve([{id:31,brand:'visa',last4:'1111',isDefault:true}]));
    remote.addPaymentMethod.and.resolveTo({ requiresThreeDs: false,
      paymentMethod: { id: 31, brand: 'visa', last4: '1111', isDefault: false } });
    const trialBilling = { ...billing, subscriptionLinked: false, provisioningStatus: 'TENANT_CREATED' as const,
      state: null, recurringCard: null, freshness: 'ABSENT' as const };
    const page = mount(trialBilling).componentInstance;
    await page.open();
    page.cardNumber = '4111111111111111'; page.expiration = '12/29'; page.cvc = '123';
    page.cardholderName = 'Persona Prueba';
    await page.submitCard();
    expect(remote.makeDefault).toHaveBeenCalledOnceWith(31);
    expect(remote.listPaymentMethods).toHaveBeenCalledTimes(3);
    expect(api.reconcileAlgoBackBilling).not.toHaveBeenCalled();
    expect(api.algoBackPayments).not.toHaveBeenCalled();
  });

  it('modela method/challenge y no duplica continuar', async () => {
    remote.addPaymentMethod.and.resolveTo({ requiresThreeDs: true, sid: 'sid_test_123',
      methodFrameUrl: 'https://billing.example.test/pagos-3ds/method/sid_test_123',
      challengeFrameUrl: 'https://billing.example.test/pagos-3ds/challenge/sid_test_123' });
    remote.continueThreeDs.and.resolveTo({ state: 'pendiente' });
    const page = mount().componentInstance;
    await page.open();
    page.cardNumber = '4111111111111111'; page.expiration = '12/29'; page.cvc = '123';
    page.cardholderName = 'Persona Prueba';
    await page.submitCard();
    // Exercise Method completion explicitly; browser E2E covers native load events.
    await page.onThreeDsFrameLoad();
    expect(remote.continueThreeDs).toHaveBeenCalledTimes(1);
    expect(page.state).toBe('challenge');
    await Promise.all([page.onThreeDsFrameLoad(), page.onThreeDsFrameLoad()]);
    expect(remote.continueThreeDs).toHaveBeenCalledTimes(1);
    page.close();
  });

  for(const outcome of ['rechazada','cancelada','expirada'] as const)it(`Challenge directo ${outcome} detiene el flujo sin registrar ni cobrar`,fakeAsync(()=>{
    remote.addPaymentMethod.and.resolveTo({requiresThreeDs:true,step:'challenge',sid:'sid_test_123',challengeFrameUrl:'https://billing.example.test/pagos-3ds/challenge/sid_test_123'});
    remote.threeDsStatus.and.resolveTo({state:outcome});
    const page=mount().componentInstance;void page.open();flushMicrotasks();
    page.cardNumber='4111111111111111';page.expiration='12/29';page.cvc='123';page.cardholderName='Persona Prueba';void page.submitCard();flushMicrotasks();
    expect(page.state).toBe('challenge');tick(2500);flushMicrotasks();
    expect(page.state).toBe(outcome==='rechazada'?'rejected':outcome==='expirada'?'expired':'error');
    expect(page.frameUrl).toBeNull();const reads=remote.threeDsStatus.calls.count();tick(5000);flushMicrotasks();expect(remote.threeDsStatus.calls.count()).toBe(reads);
    expect(remote.continueThreeDs).not.toHaveBeenCalled();expect(api.reconcileAlgoBackBilling).not.toHaveBeenCalled();page.close();
  }));

  it('presenta Challenge directo y no ejecuta continuar ni confirma el alta prematuramente',async()=>{
    remote.addPaymentMethod.and.resolveTo({requiresThreeDs:true,step:'challenge',sid:'sid_test_123',challengeFrameUrl:'https://billing.example.test/pagos-3ds/challenge/sid_test_123'} as any);
    const fixture=mount();const page=fixture.componentInstance;await page.open();
    page.cardNumber='4111111111111111';page.expiration='12/29';page.cvc='123';page.cardholderName='Persona Prueba';await page.submitCard();fixture.detectChanges();
    expect(page.state).toBe('challenge');expect(fixture.nativeElement.querySelector('iframe.three-ds-challenge')).not.toBeNull();
    expect(remote.continueThreeDs).not.toHaveBeenCalled();expect(api.reconcileAlgoBackBilling).not.toHaveBeenCalled();page.close();
  });

  it('abre el desafío recibido después de method-only sin asumir registro ni repetir continuar', async()=>{
    remote.addPaymentMethod.and.resolveTo({requiresThreeDs:true,sid:'sid_test_123',methodFrameUrl:'https://billing.example.test/pagos-3ds/method-form/sid_test_123'});
    remote.continueThreeDs.and.resolveTo({state:'desafio_pendiente',challengeFrameUrl:'https://billing.example.test/pagos-3ds/challenge/sid_test_123'});
    const page=mount().componentInstance;await page.open();
    page.cardNumber='4111111111111111';page.expiration='12/29';page.cvc='123';page.cardholderName='Persona Prueba';await page.submitCard();
    await page.onThreeDsFrameLoad();expect(page.state).toBe('challenge');expect(page.frameUrl).not.toBeNull();
    const frame=page.frameUrl;
    await page.onThreeDsFrameLoad();expect(page.frameUrl).toBe(frame);
    expect(remote.continueThreeDs).toHaveBeenCalledTimes(1);
    expect(api.reconcileAlgoBackBilling).not.toHaveBeenCalled();
    page.close();
  });

  it('presents Method as compact progress while keeping its iframe mounted and sandboxed', async () => {
    remote.addPaymentMethod.and.resolveTo({ requiresThreeDs: true, sid: 'sid_test_123',
      methodFrameUrl: 'https://billing.example.test/pagos-3ds/method/sid_test_123' });
    const fixture = mount();
    const page = fixture.componentInstance;
    spyOn(page, 'onThreeDsFrameLoad').and.stub();
    await page.open();
    page.cardNumber = '4111111111111111'; page.expiration = '12/29'; page.cvc = '123';
    page.cardholderName = 'Persona Prueba';
    await page.submitCard();
    const element: HTMLElement = fixture.nativeElement;
    const frame = element.querySelector('iframe')!;
    expect(frame.classList.contains('three-ds-method')).toBeTrue();
    expect(frame.getAttribute('aria-hidden')).toBe('true');
    expect(frame.getAttribute('tabindex')).toBe('-1');
    expect(frame.getAttribute('sandbox')).toBe('allow-forms allow-scripts allow-same-origin');
    expect(element.querySelectorAll('.verification-progress').length).toBe(1);
    expect(element.querySelector('.modal-body')?.classList.contains('is-verifying')).toBeFalse();
    expect(element.textContent).toContain('Estamos verificando tu tarjeta...');
    expect(remote.continueThreeDs).not.toHaveBeenCalled();
    page.close();
  });

  it('keeps Challenge accessible while loading and load never confirms a card', async () => {
    remote.addPaymentMethod.and.resolveTo({ requiresThreeDs: true, sid: 'sid_test_123',
      methodFrameUrl: 'https://billing.example.test/pagos-3ds/method/sid_test_123',
      challengeFrameUrl: 'https://billing.example.test/pagos-3ds/challenge/sid_test_123' });
    remote.continueThreeDs.and.resolveTo({ state: 'pendiente' });
    const fixture = mount();
    const page = fixture.componentInstance;
    const loaded = page.onThreeDsFrameLoad.bind(page);
    const frameLoads = spyOn(page, 'onThreeDsFrameLoad').and.stub();
    await page.open();
    page.cardNumber = '4111111111111111'; page.expiration = '12/29'; page.cvc = '123';
    page.cardholderName = 'Persona Prueba';
    await page.submitCard();
    const methodFrame: HTMLIFrameElement = fixture.nativeElement.querySelector('iframe');
    await loaded(); // Method document load continues via the existing operation.
    const element: HTMLElement = fixture.nativeElement;
    const frame = element.querySelector('iframe')!;
    expect(frame).not.toBe(methodFrame); // Method load events must not become challenge load events.
    expect(frame.classList.contains('three-ds-challenge')).toBeTrue();
    expect(frame.getAttribute('aria-hidden')).toBeNull();
    expect(frame.getAttribute('tabindex')).toBeNull();
    expect(element.textContent).toContain('Confirma la operación con tu banco.');
    expect(element.querySelector('.challenge-loading')).not.toBeNull();
    frameLoads.and.callThrough();
    methodFrame.dispatchEvent(new Event('load')); // A late retired Method load cannot dismiss Challenge loading.
    expect(element.querySelector('.challenge-loading')).not.toBeNull();
    expect(remote.continueThreeDs).toHaveBeenCalledTimes(1);
    const documentRead=spyOnProperty(frame,'contentDocument','get').and.throwError('SecurityError: external frame');
    const windowRead=spyOnProperty(frame,'contentWindow','get').and.throwError('SecurityError: external window');
    frame.dispatchEvent(new Event('load')); // Presentation only: never inspect the bank document.
    expect(documentRead).not.toHaveBeenCalled();expect(windowRead).not.toHaveBeenCalled();
    frameLoads.and.stub();
    await loaded(); // Challenge document load only dismisses its loading text.
    expect(element.querySelector('.challenge-loading')).toBeNull();
    expect(page.state).toBe('challenge');
    expect(remote.continueThreeDs).toHaveBeenCalledTimes(1);
    expect(remote.makeDefault).not.toHaveBeenCalled();
    page.close();
  });

  it('method sin challenge continúa una vez y espera confirmación sin inventar una URL', async () => {
    remote.addPaymentMethod.and.resolveTo({ requiresThreeDs:true, sid:'sid_test_123',
      methodFrameUrl:'https://billing.example.test/pagos-3ds/method-form/sid_test_123' });
    remote.continueThreeDs.and.resolveTo({state:'pendiente'});
    const page=mount().componentInstance;
    await page.open();
    page.cardNumber='4111111111111111';page.expiration='12/29';page.cvc='123';page.cardholderName='Persona Prueba';
    await page.submitCard();await page.onThreeDsFrameLoad();
    expect(remote.continueThreeDs).toHaveBeenCalledTimes(1);
    expect(page.state).toBe('processing');expect(page.frameUrl).toBeNull();
    expect(remote.makeDefault).not.toHaveBeenCalled();page.close();
  });

  it('no anuncia registro si el método aprobado no aparece en la lista autorizada', fakeAsync(() => {
    remote.addPaymentMethod.and.resolveTo({requiresThreeDs:false,
      paymentMethod:{id:42,brand:'visa',last4:'4242',isDefault:false}});
    const page=mount().componentInstance;void page.open();flushMicrotasks();
    page.cardNumber='4111111111111111';page.expiration='12/29';page.cvc='123';page.cardholderName='Persona Prueba';
    void page.submitCard();flushMicrotasks();tick(5000);flushMicrotasks();
    expect(page.state).toBe('pending-confirmation');expect(remote.makeDefault).not.toHaveBeenCalled();page.close();
  }));

  it('descarta una aprobación tardía después de que el usuario cancela', async () => {
    let resolve!: (value: {requiresThreeDs:false;paymentMethod:{id:number;brand:string;last4:string;isDefault:boolean}}) => void;
    remote.addPaymentMethod.and.returnValue(new Promise(done=>{resolve=done;}));
    const page=mount().componentInstance;await page.open();
    page.cardNumber='4111111111111111';page.expiration='12/29';page.cvc='123';page.cardholderName='Persona Prueba';
    const submitting=page.submitCard();page.close();
    resolve({requiresThreeDs:false,paymentMethod:{id:42,brand:'visa',last4:'4242',isDefault:false}});await submitting;
    expect(remote.makeDefault).not.toHaveBeenCalled();expect(page.modalOpen).toBeFalse();expect(page.cardNumber).toBe('');
  });

  it('un POST de resultado incierto termina la sesión de tarjeta y no se reintenta automáticamente', async () => {
    remote.addPaymentMethod.and.rejectWith(new AlgoBackPaymentApiError('REQUEST_TIMEOUT'));
    const page=mount().componentInstance;await page.open();
    const clears=remote.clear.calls.count();
    page.cardNumber='4111111111111111';page.expiration='12/29';page.cvc='123';page.cardholderName='Persona Prueba';
    await page.submitCard();
    expect(page.state).toBe('error');expect(remote.clear.calls.count()).toBeGreaterThan(clears);
    expect(remote.addPaymentMethod).toHaveBeenCalledTimes(1);expect(page.cardNumber).toBe('');page.close();
  });

  it('tras 3DS aprobado marca siempre la tarjeta nueva como recurrente', async () => {
    remote.listPaymentMethods.and.returnValues(Promise.resolve([]),
      Promise.resolve([{id:42,brand:'visa',last4:'4242',isDefault:false}]),
      Promise.resolve([{id:42,brand:'visa',last4:'4242',isDefault:true}]));
    remote.addPaymentMethod.and.resolveTo({ requiresThreeDs: true, sid: 'sid_test_124',
      methodFrameUrl: 'https://billing.example.test/pagos-3ds/method/sid_test_124',
      challengeFrameUrl: 'https://billing.example.test/pagos-3ds/challenge/sid_test_124' });
    remote.continueThreeDs.and.resolveTo({ state: 'aprobada',
      paymentMethod: { id: 42, brand: 'visa', last4: '4242', isDefault: false } });
    const page=mount().componentInstance;
    await page.open();
    page.cardNumber='4111111111111111';page.expiration='12/29';page.cvc='123';
    page.cardholderName='Persona Prueba';
    await page.submitCard();
    await page.onThreeDsFrameLoad();
    await new Promise(resolve=>setTimeout(resolve,0));
    expect(remote.makeDefault).toHaveBeenCalledOnceWith(42);
    expect(page.state).toBe('approved');
  });

  it('doble submit se bloquea y destroy cancela transporte/polling', async () => {
    remote.listPaymentMethods.and.returnValues(Promise.resolve([]),
      Promise.resolve([{id:31,brand:'visa',last4:'1111',isDefault:true}]));
    let resolve!: (value: { requiresThreeDs: false; paymentMethod: { id: number; brand: string; last4: string; isDefault: boolean } }) => void;
    remote.addPaymentMethod.and.returnValue(new Promise((done) => { resolve = done; }));
    const fixture = mount(); const page = fixture.componentInstance;
    await page.open();
    page.cardNumber = '4111111111111111'; page.expiration = '12/29'; page.cvc = '123';
    page.cardholderName = 'Persona Prueba';
    const first = page.submitCard(); const second = page.submitCard();
    expect(remote.addPaymentMethod).toHaveBeenCalledTimes(1);
    resolve({ requiresThreeDs: false, paymentMethod: { id: 31, brand: 'visa', last4: '1111', isDefault: true } });
    await Promise.all([first, second]);
    fixture.destroy();
    expect(remote.clear).toHaveBeenCalled();
  });

  it('inspects the authorized selected card during blocked cancellation without a session or mutations',async()=>{
    const fixture=mount({...billing,state:'expirada',stateConfirmationPending:true,
      reconciliation:{status:'BLOCKED',reason:'EVIDENCE_REQUIRED',missingEvidence:'FINAL_CANCELLATION_CONFIRMATION'},
      paymentMethodActions:{canList:false,canAdd:false,canDelete:false,canMakeDefault:false},
      paymentMethodCheck:{chargeable:true,methodId:45},
      selectedPaymentMethod:{brand:'visa',last4:'0747',expiresOn:'11/2028',chargeable:true}});
    const page=fixture.componentInstance;
    await page.open();fixture.detectChanges();
    expect(page.modalOpen).toBeTrue();
    const dialog:HTMLElement=fixture.nativeElement.querySelector('[role="dialog"]');
    expect(dialog.textContent).toContain('0747');
    expect(dialog.textContent).toContain('11/2028');
    expect(dialog.textContent).toContain('Verificación no informada');
    expect(api.paymentSession).not.toHaveBeenCalled();
    expect(remote.listPaymentMethods).not.toHaveBeenCalled();
    expect(remote.makeDefault).not.toHaveBeenCalled();
    expect(page.canAddCard).toBeFalse();expect(page.canDeleteCard).toBeFalse();
    expect(page.canSetDefault).toBeFalse();
    page.close();
  });

  it('updated card precheck only reads #21 and never creates a registration session',async()=>{
    const fixture=mount({...billing,updatedContractEnabled:true,state:'expirada',
      paymentMethodActions:{canList:true,canAdd:true,canDelete:false,canMakeDefault:true}});
    api.billing.and.returnValue(of({...billing,updatedContractEnabled:true,paymentMethodCheck:{chargeable:true,methodId:45}}));
    expect(await fixture.componentInstance.precheckActivePaymentMethod()).toBe('AVAILABLE');
    expect(api.paymentSession).not.toHaveBeenCalled();expect(remote.listPaymentMethods).not.toHaveBeenCalled();
  });

});
