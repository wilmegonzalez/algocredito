import { Component, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { SessionService } from '../../core/session.service';
import { ModuleWriteAccessDirective } from './module-write-access.directive';

@Component({
  standalone: true,
  imports: [ModuleWriteAccessDirective],
  template: `<button appModuleWriteAccess="employees" (click)="opened = true">Nuevo empleado</button>`
})
class HostComponent { opened = false; }

describe('ModuleWriteAccessDirective', () => {
  let fixture: ComponentFixture<HostComponent>;
  let allowed: boolean;
  const state = signal<object | null>(null);

  beforeEach(async () => {
    allowed = false;
    await TestBed.configureTestingModule({
      imports: [HostComponent],
      providers: [{
        provide: SessionService,
        useValue: {
          session: state.asReadonly(),
          canWriteModule: () => allowed,
          moduleWriteMessage: () => allowed ? '' : 'Disponible a partir del plan Avanzado'
        }
      }]
    }).compileComponents();
    fixture = TestBed.createComponent(HostComponent);
    fixture.detectChanges();
  });

  it('se muestra bloqueado y no abre formularios en READ_ONLY/LOADING', () => {
    const button = fixture.nativeElement.querySelector('button') as HTMLButtonElement;
    expect(button.disabled).toBeTrue();
    expect(button.title).toBe('Disponible a partir del plan Avanzado');
    button.click();
    expect(fixture.componentInstance.opened).toBeFalse();
  });

  it('se habilita únicamente en ALLOWED', () => {
    allowed = true;
    state.set({ loaded: true });
    fixture.detectChanges();
    const button = fixture.nativeElement.querySelector('button') as HTMLButtonElement;
    expect(button.disabled).toBeFalse();
    button.click();
    expect(fixture.componentInstance.opened).toBeTrue();
  });
});
