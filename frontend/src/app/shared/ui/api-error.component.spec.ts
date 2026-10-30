import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { ApiErrorComponent } from './api-error.component';
import { SessionService } from '../../core/session.service';

describe('ApiErrorComponent · presentación compacta', () => {
  beforeEach(() => TestBed.configureTestingModule({imports:[ApiErrorComponent],providers:[provideRouter([]),
    {provide:SessionService,useValue:{session:()=>({role:'OWNER'}),hasPermission:()=>true}}
  ]}));
  it('conserva código y referencia en detalles cerrados, con explicación habitual legible', () => {
    const f=TestBed.createComponent(ApiErrorComponent);
    f.componentRef.setInput('error',{error:{code:'PERMISSION_DENIED',message:'No tienes permiso para realizar esta acción.',requestId:'local-reference',details:{permissions:['roles.manage']}}});
    f.detectChanges();
    const el:HTMLElement=f.nativeElement;
    expect(el.querySelector('[role="alert"]')).not.toBeNull();
    expect(el.querySelector('.api-error-body p')?.textContent).toContain('permiso');
    const details=el.querySelector('details')!;
    expect(details.open).toBeFalse();
    expect(details.textContent).toContain('PERMISSION_DENIED');
    expect(details.textContent).toContain('local-reference');
    expect(details.querySelector('small')!.checkVisibility()).toBeFalse();
    details.open=true; f.detectChanges();
    expect(details.querySelector('small')!.checkVisibility()).toBeTrue();
  });
  it('un error simple no crea diagnóstico vacío y limpiar el error elimina el aviso', () => {
    const f=TestBed.createComponent(ApiErrorComponent);
    f.componentRef.setInput('error','Revisa el nombre antes de guardar.');f.detectChanges();
    expect(f.nativeElement.querySelector('details')).toBeNull();
    f.componentRef.setInput('error',null);f.detectChanges();
    expect(f.nativeElement.querySelector('[role="alert"]')).toBeNull();
  });
});
