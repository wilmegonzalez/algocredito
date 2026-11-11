import {TestBed} from '@angular/core/testing';
import {provideRouter,Router} from '@angular/router';
import {of} from 'rxjs';
import {NotificationsPage} from './notifications.page';
import {NotificationsApiService} from '../data-access/notifications-api.service';
import {NotificationStateService} from '../application/notification-state.service';
import {SessionService} from '../../../core/session.service';

describe('nombre persistente del destinatario de notificaciones',()=>{
 it('asocia etiqueta y select, conserva valores y no guarda al seleccionar',async()=>{
  const update=jasmine.createSpy();
  TestBed.configureTestingModule({imports:[NotificationsPage],providers:[provideRouter([]),
   {provide:SessionService,useValue:{hasPermission:()=>true}},
   {provide:NotificationStateService,useValue:{unreadCount:()=>0}},
   {provide:NotificationsApiService,useValue:{updateNotificationSetting:update,notificationSettings:()=>of({events:[{eventType:'INSTALLMENT_DUE_SOON',label:'Cuota próxima',description:'Aviso',enabled:true,mandatory:false,systemMandatory:false,advanceDays:3,personalEnabled:true,audiences:[]}],roles:[],users:[],canManageCompany:true})}}
  ]});
  spyOnProperty(TestBed.inject(Router),'url','get').and.returnValue('/configuracion/notificaciones');
  const fixture=TestBed.createComponent(NotificationsPage);fixture.detectChanges();await fixture.whenStable();fixture.detectChanges();
  const select=fixture.nativeElement.querySelector('#notification-recipient-INSTALLMENT_DUE_SOON') as HTMLSelectElement;
  expect(select).not.toBeNull();expect(Array.from(select.labels??[]).map(l=>l.textContent).join('')).toContain('Agregar destinatario de la regla');
  select.value='TYPE:ADMIN';select.dispatchEvent(new Event('change',{bubbles:true}));await fixture.whenStable();
  expect(fixture.componentInstance.recipientSelection['INSTALLMENT_DUE_SOON']).toBe('TYPE:ADMIN');expect(update).not.toHaveBeenCalled();
 });
});
