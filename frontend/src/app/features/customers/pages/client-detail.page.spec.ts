import { CommonModule } from '@angular/common';
import { NO_ERRORS_SCHEMA } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, convertToParamMap, provideRouter, RouterLink } from '@angular/router';
import { of, throwError } from 'rxjs';
import { ClientDetailPage } from './client-detail.page';
import { CustomersApiService } from '../data-access/customers-api.service';
import { GeolocationApiService } from '../../geolocation/data-access/geolocation-api.service';
import { OrganizationApiService } from '../../organization/data-access/organization-api.service';
import { SessionService } from '../../../core/session.service';
import { ConfirmationService } from '../../../core/confirmation.service';
import { ToastService } from '../../../core/toast.service';
import { BrowserFileService } from '../../../shared/services/browser-file.service';
import { RecentItemsService } from '../../../shared/services/recent-items.service';
import { createEmptyClientLoansResponse } from '../domain/client-detail.factories';
import type { Client } from '../models/customers.models';

describe('expediente del cliente: permisos de préstamos', () => {
  async function mount(canViewLoans: boolean) {
    const api = jasmine.createSpyObj<CustomersApiService>('CustomersApi',
      ['client', 'clientLoans', 'clientApprovalHistory', 'clientDocuments']);
    api.client.and.returnValue(of({ id:'client-1', firstName:'Cliente', lastName:'Sintético',
      documentType:'CEDULA', phone:'8095550101', approvalStatus:'APPROVED', status:'ACTIVE' } as Client));
    api.clientApprovalHistory.and.returnValue(of([]));
    api.clientLoans.and.returnValue(canViewLoans ? of(createEmptyClientLoansResponse())
      : throwError(()=>({status:403,error:{message:'Acceso denegado.'}})));
    await TestBed.configureTestingModule({ imports:[ClientDetailPage], providers:[
      provideRouter([]),
      {provide:ActivatedRoute,useValue:{snapshot:{paramMap:convertToParamMap({id:'client-1'})}}},
      {provide:CustomersApiService,useValue:api},
      {provide:SessionService,useValue:{hasPermission:(p:string)=>p==='clients.view'||(canViewLoans&&p==='loans.view')}},
      {provide:GeolocationApiService,useValue:{}}, {provide:OrganizationApiService,useValue:{}},
      {provide:ConfirmationService,useValue:{}}, {provide:ToastService,useValue:{error:jasmine.createSpy()}},
      {provide:BrowserFileService,useValue:{}}, {provide:RecentItemsService,useValue:{visit:jasmine.createSpy()}}
    ] }).overrideComponent(ClientDetailPage,{set:{
      // Se conserva el template real; los componentes secundarios no son la autoridad bajo prueba.
      imports:[CommonModule,FormsModule,RouterLink], schemas:[NO_ERRORS_SCHEMA]
    }}).compileComponents();
    const fixture = TestBed.createComponent(ClientDetailPage); fixture.detectChanges();
    return {fixture,api};
  }
  it('clients.view sin loans.view abre la ficha sin generar un 403 ni mostrar préstamos', async () => {
    const {fixture,api} = await mount(false);
    expect(api.clientLoans).not.toHaveBeenCalled();
    expect(fixture.componentInstance.error).toBe('');
    expect(fixture.componentInstance.client?.id).toBe('client-1');
    expect(fixture.nativeElement.querySelector('h1').textContent).toContain('Cliente Sintético');
    expect(fixture.nativeElement.querySelector('#client-tab-loans')).toBeNull();
    expect(fixture.nativeElement.querySelector('#client-panel-approval')).not.toBeNull();
  });
  it('la paginación tampoco solicita préstamos sin permiso', async () => {
    const {fixture,api} = await mount(false); api.clientLoans.calls.reset();
    fixture.componentInstance.loadLoans(2); expect(api.clientLoans).not.toHaveBeenCalled();
  });
  it('loans.view mantiene el flujo y la pestaña existente', async () => {
    const {fixture,api} = await mount(true);
    expect(api.clientLoans).toHaveBeenCalledOnceWith('client-1');
    expect(fixture.componentInstance.error).toBe('');
    expect(fixture.nativeElement.querySelector('#client-tab-loans')).not.toBeNull();
    expect(fixture.nativeElement.querySelector('#client-panel-loans')).not.toBeNull();
  });
});
