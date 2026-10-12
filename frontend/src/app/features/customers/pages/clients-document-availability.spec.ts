import { ChangeDetectorRef } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute } from '@angular/router';
import { of } from 'rxjs';
import { ClientsPage } from './clients.page';
import { CustomersApiService } from '../data-access/customers-api.service';
import { ConfirmationService } from '../../../core/confirmation.service';
import { SessionService } from '../../../core/session.service';
import { ToastService } from '../../../core/toast.service';
import { DraftStorageService } from '../../../shared/services/draft-storage.service';
import { UnsavedChangesService } from '../../../shared/services/unsaved-changes.service';
import { UndoService } from '../../../shared/services/undo.service';

describe('disponibilidad del documento del cliente', () => {
  function page(result: {available:boolean;existing:null}) {
    const api = jasmine.createSpyObj<CustomersApiService>('CustomersApi',['clientDocumentAvailability','clients']);
    api.clientDocumentAvailability.and.returnValue(of(result));
    TestBed.configureTestingModule({providers:[
      {provide:CustomersApiService,useValue:api}, {provide:ChangeDetectorRef,useValue:{detectChanges:()=>{}}},
      ...[ConfirmationService,SessionService,ToastService,DraftStorageService,UnsavedChangesService,UndoService,ActivatedRoute]
        .map(provide=>({provide,useValue:{}}))
    ]});
    const instance = TestBed.runInInjectionContext(()=>new ClientsPage());
    instance.model.documentNumber='P123456';
    return {instance,api};
  }
  it('muestra advertencia genérica para duplicado fuera de cartera, sin identidad', () => {
    const {instance} = page({available:false,existing:null}); instance.checkDocument();
    expect(instance.documentWarning).toBe('Esta identificación ya está registrada.');
    expect(instance.checkingDocument).toBeFalse();
  });
  it('incluye el país emisor para comparar pasaportes', () => {
    const {instance,api} = page({available:true,existing:null});
    instance.model.documentType='PASSPORT'; instance.model.issuingCountry='US'; instance.checkDocument();
    expect(api.clientDocumentAvailability).toHaveBeenCalledWith(jasmine.objectContaining({issuingCountry:'US'}));
    expect(instance.documentWarning).toBe('');
  });
  it('no aplica un país residual a una cédula', () => {
    const {instance,api} = page({available:true,existing:null});
    instance.model.documentType='CEDULA'; instance.model.issuingCountry='US'; instance.checkDocument();
    expect(api.clientDocumentAvailability).toHaveBeenCalledWith(jasmine.objectContaining({issuingCountry:undefined}));
  });
  it('la respuesta guardada refresca los datos y el conteo del directorio', () => {
    const {instance,api} = page({available:true,existing:null});
    const saved = {id:'client-1',firstName:'Ana',lastName:'Pérez',phone:'8095550101',address:'Dirección guardada'} as import('../models/customers.models').Client;
    instance.clients = [{...saved,address:'Dirección anterior'}]; instance.editingClient = instance.clients[0];
    api.clients.and.returnValue(of({items:[saved],pagination:{page:1,limit:25,total:1,totalPages:1}}));
    instance.clientEdited(saved);
    expect(instance.visible[0].address).toBe('Dirección guardada');
    expect(instance.editingClient).toBeNull(); expect(api.clients).toHaveBeenCalled();
  });

});
