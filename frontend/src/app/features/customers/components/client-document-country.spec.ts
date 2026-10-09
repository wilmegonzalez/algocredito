import { TestBed } from '@angular/core/testing';
import { ClientFormDialogComponent } from './client-form-dialog.component';
import { createEmptyClientForm } from '../domain/clients-page.logic';
import { UnsavedChangesService } from '../../../shared/services/unsaved-changes.service';

describe('documento del cliente: país emisor', () => {
  it('reconsulta disponibilidad al terminar de capturar el país del pasaporte', async () => {
    await TestBed.configureTestingModule({imports:[ClientFormDialogComponent],providers:[
      {provide:UnsavedChangesService,useValue:{register:()=>{},unregister:()=>{},refresh:()=>{}}}
    ]}).compileComponents();
    const fixture = TestBed.createComponent(ClientFormDialogComponent);
    fixture.componentRef.setInput('model',{...createEmptyClientForm(),documentType:'PASSPORT',documentNumber:'P123456'});
    const checked = jasmine.createSpy('documentChecked');
    fixture.componentInstance.documentBlurred.subscribe(checked);
    fixture.detectChanges(); await fixture.whenStable();
    const country = fixture.nativeElement.querySelector('input[name="issuingCountry"]') as HTMLInputElement;
    country.value='US'; country.dispatchEvent(new Event('input')); country.dispatchEvent(new Event('blur'));
    expect(fixture.componentInstance.model.issuingCountry).toBe('US');
    expect(checked).toHaveBeenCalledTimes(1);
  });
});
