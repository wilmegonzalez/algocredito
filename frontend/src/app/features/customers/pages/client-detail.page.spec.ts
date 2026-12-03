import { ClientNamePipe } from '../../../shared/format/client-name';
import { AccountsApi } from '../../accounts/accounts-api.service';
import { MoneyPipe } from '../../../shared/format/format.pipes';
import { CommonModule } from '@angular/common';
import { NO_ERRORS_SCHEMA } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, convertToParamMap, provideRouter, RouterLink } from '@angular/router';
import { of, Subject, throwError } from 'rxjs';
import { ClientDetailPage } from './client-detail.page';
import { CustomersApiService } from '../data-access/customers-api.service';
import { GeolocationApiService } from '../../geolocation/data-access/geolocation-api.service';
import { OrganizationApiService } from '../../organization/data-access/organization-api.service';
import { SessionService } from '../../../core/session.service';
import { ConfirmationService } from '../../../core/confirmation.service';
import { ToastService } from '../../../core/toast.service';
import { BrowserFileService } from '../../../shared/services/browser-file.service';
import { RecentItemsService } from '../../../shared/services/recent-items.service';
import { createDisabledClientGeolocationResponse, createEmptyClientLoansResponse } from '../domain/client-detail.factories';
import type { Client } from '../models/customers.models';

describe('expediente del cliente: permisos de préstamos', () => {
  async function mount(canViewLoans: boolean, extraPermissions: string[] = []) {
    const api = jasmine.createSpyObj<CustomersApiService>('CustomersApi',
      ['client', 'clientLoans', 'clientApprovalHistory', 'clientDocuments', 'clientGuarantees']);
    api.client.and.returnValue(of({ id:'client-1', firstName:'Cliente', lastName:'Sintético',
      documentType:'CEDULA', phone:'8095550101', email:'cliente@example.test', address:'Calle Principal 10', province:'Santo Domingo', municipality:'Distrito Nacional', sector:'Centro', occupation:'Comerciante', approvalStatus:'APPROVED', status:'ACTIVE' } as Client));
    const savings = jasmine.createSpy('accountsSummary').and.returnValue(of({ totals: [
      { currency: 'DOP', accounts: 2, activeAccounts: 1, ledgerBalance: '1234.00', heldBalance: '100.00' },
      { currency: 'USD', accounts: 1, activeAccounts: 1, ledgerBalance: '4321.00', heldBalance: '0.00' }
    ] }));
    api.clientApprovalHistory.and.returnValue(of([]));
    api.clientDocuments.and.returnValue(of([]));
    api.clientLoans.and.returnValue(canViewLoans ? of(createEmptyClientLoansResponse())
      : throwError(()=>({status:403,error:{message:'Acceso denegado.'}})));
    await TestBed.configureTestingModule({ imports:[ClientDetailPage], providers:[
      provideRouter([]),
      {provide:ActivatedRoute,useValue:{paramMap:of(convertToParamMap({id:'client-1'})),snapshot:{paramMap:convertToParamMap({id:'client-1'})}}},
      {provide:CustomersApiService,useValue:api}, {provide:AccountsApi,useValue:{accountsSummary:savings}},
      {provide:SessionService,useValue:{hasPermission:(p:string)=>p==='clients.view'||extraPermissions.includes(p)||(canViewLoans&&p==='loans.view')}},
      {provide:GeolocationApiService,useValue:{geolocationRecords:()=>of(createDisabledClientGeolocationResponse())}}, {provide:OrganizationApiService,useValue:{}},
      {provide:ConfirmationService,useValue:{}}, {provide:ToastService,useValue:{error:jasmine.createSpy()}},
      {provide:BrowserFileService,useValue:{}}, {provide:RecentItemsService,useValue:{visit:jasmine.createSpy(),capture:()=>null}}
    ] }).overrideComponent(ClientDetailPage,{set:{
      // Se conserva el template real; los componentes secundarios no son la autoridad bajo prueba.
      imports:[CommonModule,FormsModule,RouterLink,MoneyPipe,ClientNamePipe], schemas:[NO_ERRORS_SCHEMA]
    }}).compileComponents();
    const fixture = TestBed.createComponent(ClientDetailPage); fixture.detectChanges();
    return {fixture,api,savings};
  }
  it('clients.view sin loans.view abre la ficha sin generar un 403 ni mostrar préstamos', async () => {
    const {fixture,api} = await mount(false);
    expect(api.clientLoans).not.toHaveBeenCalled();
    expect(fixture.componentInstance.error).toBe('');
    expect(fixture.componentInstance.client?.id).toBe('client-1');
    expect(fixture.nativeElement.querySelector('h1').textContent).toContain('Cliente Sintético');
    expect(fixture.nativeElement.querySelector('#client-tab-loans')).toBeNull();
    expect(fixture.nativeElement.querySelector('#client-panel-general')).not.toBeNull();
    fixture.nativeElement.querySelector('#client-tab-approval').click(); fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('#client-panel-approval')).not.toBeNull();
  });
  it('la paginación tampoco solicita préstamos sin permiso', async () => {
    const {fixture,api} = await mount(false); api.clientLoans.calls.reset();
    fixture.componentInstance.loadLoans(2); expect(api.clientLoans).not.toHaveBeenCalled();
  });
  it('loans.view mantiene el flujo y la pestaña existente', async () => {
    const {fixture,api} = await mount(true);
    expect(api.clientLoans).not.toHaveBeenCalled();
    expect(fixture.componentInstance.error).toBe('');
    expect(fixture.nativeElement.querySelector('#client-tab-loans')).not.toBeNull();
    expect(fixture.nativeElement.querySelector('#client-panel-general')).not.toBeNull();
    fixture.nativeElement.querySelector('#client-tab-loans').click(); fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('#client-panel-loans')).not.toBeNull();
    expect(api.clientLoans).toHaveBeenCalledOnceWith('client-1','',1);
  });
  it('muestra domicilio y contacto oficiales, faltantes y la primera pestaña general', async () => {
    const {fixture} = await mount(false);
    const element: HTMLElement = fixture.nativeElement;
    expect(element.querySelector('[role=tab]')?.textContent).toContain('Información general');
    for (const value of ['Calle Principal 10', 'Santo Domingo', 'Distrito Nacional', 'Centro', 'Comerciante', 'cliente@example.test', '8095550101', 'No registrado']) {
      expect(element.querySelector('#client-panel-general')?.textContent).toContain(value);
    }
    expect(element.querySelector('#client-panel-general')?.textContent).toContain('evidencias GPS');
    expect(Array.from(element.querySelectorAll('button')).some(button => button.textContent?.includes('Editar información'))).toBeFalse();
    fixture.componentInstance.openEdit();
    expect(fixture.componentInstance.editing).toBeFalse();
  });
  it('refresca la ficha desde respuesta guardada y conserva la sección general', async () => {
    const {fixture, api} = await mount(false);
    const saved = { ...fixture.componentInstance.client!, address:'Dirección confirmada', approvalStatus:'PENDING_APPROVAL' as const };
    api.client.and.returnValue(of(saved));
    fixture.componentInstance.clientEdited(saved); fixture.detectChanges();
    expect(fixture.componentInstance.editing).toBeFalse();
    expect(fixture.nativeElement.querySelector('#client-panel-general').textContent).toContain('Dirección confirmada');
    expect(api.clientApprovalHistory).not.toHaveBeenCalled();
    expect(fixture.componentInstance.tab).toBe('general');
  });

  it('abre el editor compartido con permiso y no lo abre si el cliente está archivado', async () => {
    const {fixture} = await mount(false, ['clients.edit']);
    const button = Array.from(fixture.nativeElement.querySelectorAll('button') as NodeListOf<HTMLButtonElement>)
      .find(item => item.textContent?.includes('Editar información'));
    expect(button).toBeDefined(); button!.click(); fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('app-client-edit-dialog')).not.toBeNull();
    expect(fixture.componentInstance.editing).toBeTrue();
    fixture.componentInstance.editing = false;
    fixture.componentInstance.client = {...fixture.componentInstance.client!,isArchived:true}; fixture.detectChanges();
    fixture.componentInstance.openEdit(); expect(fixture.componentInstance.editing).toBeFalse();
  });

  it('Documentos y Ubicaciones conservan sus pestañas y datos independientes', async () => {
    const {fixture,api} = await mount(false, ['clients.documents.view','geolocation.view']);
    expect(api.clientDocuments).not.toHaveBeenCalled();
    fixture.nativeElement.querySelector('#client-tab-documents').click(); fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('#client-panel-documents')).not.toBeNull();
    expect(api.clientDocuments).toHaveBeenCalledOnceWith('client-1',true);
    fixture.nativeElement.querySelector('#client-tab-locations').click(); fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('#client-panel-locations')).not.toBeNull();
    expect(fixture.componentInstance.locations).toEqual([]);
    fixture.nativeElement.querySelector('#client-tab-general').click(); fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('#client-panel-general').textContent).toContain('Calle Principal 10');
    expect(fixture.componentInstance.locations).toEqual([]);
  });

  it('separa monedas y solicita el resumen con el ID exacto solo al contar con permiso', async () => {
    const {fixture,savings,api} = await mount(false, ['accounts.view']);
    expect(savings).toHaveBeenCalledOnceWith({ clientId: 'client-1' });
    const summary = fixture.nativeElement.querySelector('.client-finances');
    expect(summary.textContent).toContain('Saldo contable · DOP');
    expect(summary.textContent).toContain('Saldo contable · USD');
    expect(summary.textContent).not.toContain('Cuotas vencidas');
    expect(api.clientGuarantees).not.toHaveBeenCalled();
  });

  it('cancela una solicitud de préstamos al cambiar filtro y al abandonar la pestaña', async () => {
    const {fixture,api} = await mount(true);
    const first = new Subject<ReturnType<typeof createEmptyClientLoansResponse>>();
    const second = new Subject<ReturnType<typeof createEmptyClientLoansResponse>>();
    api.clientLoans.and.returnValues(first, second);
    fixture.componentInstance.selectTab('loans');
    expect(first.observed).toBeTrue();
    fixture.componentInstance.loanStatus = 'ACTIVE';
    fixture.componentInstance.loadLoans(1);
    expect(first.observed).toBeFalse();
    expect(second.observed).toBeTrue();
    fixture.componentInstance.selectTab('activity');
    expect(second.observed).toBeFalse();
  });

});
