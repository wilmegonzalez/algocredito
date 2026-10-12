import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { FormsModule, NgForm } from '@angular/forms';
import { of, Subject, throwError } from 'rxjs';
import { ClientEditDialogComponent } from './client-edit-dialog.component';
import { ClientFormDialogComponent } from './client-form-dialog.component';
import { CustomersApiService } from '../data-access/customers-api.service';
import { SessionService } from '../../../core/session.service';
import { ConfirmationService } from '../../../core/confirmation.service';
import { ToastService } from '../../../core/toast.service';
import { UnsavedChangesService } from '../../../shared/services/unsaved-changes.service';
import type { Client } from '../models/customers.models';

const client: Client = { id:'client-1', firstName:'Ana', lastName:'Pérez', documentType:'CEDULA',
  documentNumber:'40000000000', phone:'8095550101', email:'ana@example.test', address:'Dirección actual',
  province:'Provincia', municipality:'Municipio', sector:'Sector', occupation:'Comerciante', notes:'Nota',
  status:'ACTIVE', approvalStatus:'APPROVED', createdById:'user-1', createdAt:'2026-01-01', loanCount:0, activeCreditByCurrency:[] };

describe('edición única del cliente desde directorio y ficha', () => {
  async function mount(permission = true, value = client, failure = false) {
    const api = jasmine.createSpyObj<CustomersApiService>('api',['client','updateClient','clientDocumentAvailability']);
    api.client.and.returnValue(failure ? throwError(()=>({status:403})) : of(value));
    api.updateClient.and.returnValue(of({...value,address:'Dirección guardada'}));
    api.clientDocumentAvailability.and.returnValue(of({available:true,existing:null}));
    const confirmation = {ask:jasmine.createSpy().and.resolveTo(true)};
    const toast = {success:jasmine.createSpy()};
    const unsaved = {confirmDiscard:jasmine.createSpy().and.resolveTo(true), register:()=>()=>{}, unregister:()=>{}, markDirty:()=>{}, markClean:()=>{}, refresh:()=>{}};
    await TestBed.configureTestingModule({imports:[ClientEditDialogComponent,FormsModule],providers:[
      {provide:CustomersApiService,useValue:api},
      {provide:SessionService,useValue:{hasPermission:()=>permission,session:()=>({organization:{policies:{}}})}},
      {provide:ConfirmationService,useValue:confirmation},{provide:ToastService,useValue:toast},
      {provide:UnsavedChangesService,useValue:unsaved}
    ]}).compileComponents();
    const fixture = TestBed.createComponent(ClientEditDialogComponent);
    fixture.componentRef.setInput('client',value); fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
    return {fixture, api, toast, confirmation};
  }
  function form(fixture: ReturnType<typeof TestBed.createComponent<ClientEditDialogComponent>>): NgForm {
    return fixture.debugElement.query(By.directive(NgForm)).injector.get(NgForm);
  }
  it('carga datos actuales y reutiliza el formulario existente con los mismos campos', async () => {
    const {fixture,api} = await mount();
    expect(api.client).toHaveBeenCalledOnceWith(client.id);
    const dialog = fixture.debugElement.query(By.directive(ClientFormDialogComponent)).componentInstance as ClientFormDialogComponent;
    expect(dialog.model.address).toBe('Dirección actual');
    expect(dialog.model.occupation).toBe('Comerciante');
    expect(dialog.editingClient?.id).toBe(client.id);
  });
  it('guarda por el endpoint existente y emite solo la respuesta confirmada', async () => {
    const {fixture,api,toast} = await mount();
    const saved = jasmine.createSpy(); fixture.componentInstance.saved.subscribe(saved);
    fixture.componentInstance.model.address = 'Dirección guardada';
    await fixture.componentInstance.save(form(fixture));
    expect(api.updateClient).toHaveBeenCalledOnceWith(client.id,jasmine.objectContaining({address:'Dirección guardada'}));
    expect(saved).toHaveBeenCalledWith(jasmine.objectContaining({address:'Dirección guardada'}));
    expect(toast.success).toHaveBeenCalled();
  });
  it('conserva lo introducido tras un rechazo y permite reintentar sin confirmar datos falsos', async () => {
    const {fixture,api,toast} = await mount();
    const saved = jasmine.createSpy(); fixture.componentInstance.saved.subscribe(saved);
    api.updateClient.and.returnValue(throwError(()=>({status:403,error:{message:'Acceso denegado'}})));
    fixture.componentInstance.model.address = 'Cambio pendiente';
    await fixture.componentInstance.save(form(fixture)); fixture.detectChanges();
    expect(fixture.componentInstance.model.address).toBe('Cambio pendiente');
    expect(fixture.componentInstance.error).not.toBe('');
    expect(saved).not.toHaveBeenCalled(); expect(toast.success).not.toHaveBeenCalled();
    api.updateClient.and.returnValue(of(client));
    await fixture.componentInstance.save(form(fixture));
    expect(saved).toHaveBeenCalledWith(client);
  });
  for (const denied of [false,true]) {
    it(`no edita ${denied ? 'archivados' : 'sin permiso'}`, async () => {
      const {fixture,api} = await mount(denied,{...client,isArchived:denied});
      expect(fixture.debugElement.query(By.directive(ClientFormDialogComponent))).toBeNull();
      expect(api.updateClient).not.toHaveBeenCalled();
    });
  }
  it('rechazo de lectura no presenta el formulario ni permite guardar', async () => {
    const {fixture,api} = await mount(true,client,true);
    expect(fixture.debugElement.query(By.directive(ClientFormDialogComponent))).toBeNull();
    expect(api.updateClient).not.toHaveBeenCalled();
  });
  it('un doble envío no duplica el PATCH', async () => {
    const {fixture,api} = await mount();
    const pending = new Subject<Client>(); api.updateClient.and.returnValue(pending);
    await fixture.componentInstance.save(form(fixture));
    await fixture.componentInstance.save(form(fixture));
    expect(api.updateClient).toHaveBeenCalledTimes(1);
    pending.next(client); pending.complete();
  });
});
