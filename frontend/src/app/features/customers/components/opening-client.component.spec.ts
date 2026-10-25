import { ChangeDetectorRef } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { NgForm } from '@angular/forms';
import { of, throwError } from 'rxjs';
import { UnsavedChangesService } from '../../../shared/services/unsaved-changes.service';
import { SessionService } from '../../../core/session.service';
import { CustomersApiService } from '../data-access/customers-api.service';
import type { Client } from '../models/customers.models';
import { OpeningClientComponent } from './opening-client.component';

describe('Registro presencial con el formulario canónico de Clientes', () => {
  let allowed: boolean;
  const api = { createClient: jasmine.createSpy('createClient') };
  beforeEach(() => {
    allowed = true; api.createClient.calls.reset();
    TestBed.configureTestingModule({ imports: [OpeningClientComponent], providers: [
      {provide: CustomersApiService, useValue: api},
      {provide: SessionService, useValue: {hasPermission: () => allowed, session: () => ({organization:{policies:{requireClientDocument:true,requireClientEmail:false,requireClientAddress:false}}})}}
    ]});
  });
  it('reutiliza el formulario y respeta los campos obligatorios de la empresa', () => {
    const f=TestBed.createComponent(OpeningClientComponent);f.detectChanges();
    expect(f.nativeElement.querySelector('app-client-form-dialog')).not.toBeNull();
    expect(f.nativeElement.querySelector('[name="documentNumber"]').required).toBeTrue();
    const mark = jasmine.createSpy(); f.componentInstance.save({invalid:true,control:{markAllAsTouched:mark}} as unknown as NgForm);
    expect(mark).toHaveBeenCalled();expect(api.createClient).not.toHaveBeenCalled();
  });
  it('emite el cliente pendiente sin aprobarlo ni abrir una cuenta', () => {
    const f=TestBed.createComponent(OpeningClientComponent);const c=f.componentInstance;
    const client={id:'new',firstName:'María',lastName:'Pérez',approvalStatus:'PENDING_APPROVAL'} as Client;
    api.createClient.and.returnValue(of(client)); const created=jasmine.createSpy();c.created.subscribe(created);
    c.model.firstName='María';c.model.lastName='Pérez';c.save({invalid:false,control:{markAsPristine:()=>undefined}} as unknown as NgForm);
    expect(created).toHaveBeenCalledWith(client);expect(api.createClient.calls.count()).toBe(1);
    expect(api.createClient.calls.mostRecent().args[0].status).toBeUndefined();
  });
  it('no registra sin permiso y conserva el formulario ante identificación duplicada', () => {
    const f=TestBed.createComponent(OpeningClientComponent);const c=f.componentInstance;
    allowed=false;c.save({invalid:false,control:{markAsPristine:()=>undefined}} as unknown as NgForm);expect(api.createClient).not.toHaveBeenCalled();
    allowed=true;c.model.firstName='María';api.createClient.and.returnValue(throwError(()=>({error:{message:'Esta identificación ya existe.'}})));
    c.save({invalid:false,control:{markAsPristine:()=>undefined}} as unknown as NgForm);f.componentRef.injector.get(ChangeDetectorRef).markForCheck();
    expect(c.model.firstName).toBe('María');expect(c.saving).toBeFalse();expect(c.error).toBeTruthy();
  });
  it('no cierra mientras guarda y pide confirmación antes de perder datos', async () => {
    const f=TestBed.createComponent(OpeningClientComponent);const c=f.componentInstance;
    const discard=spyOn(TestBed.inject(UnsavedChangesService),'confirmDiscard').and.resolveTo(false);
    const closed=jasmine.createSpy();c.closed.subscribe(closed);
    c.saving=true;await c.close();expect(discard).not.toHaveBeenCalled();
    c.saving=false;await c.close();expect(closed).not.toHaveBeenCalled();
    discard.and.resolveTo(true);await c.close();expect(closed).toHaveBeenCalledTimes(1);
  });

});
