import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { ProfilePersonalFormComponent } from './profile-personal-form.component';
import type { UserProfile } from '../models/profile.models';

/*
 * El nombre, el correo y el usuario identifican a la persona dentro de la
 * empresa: firman préstamos y recibos y encabezan cada línea de la auditoría.
 * Esta tarjeta los enseña; cambiarlos es tarea de quien administra el equipo.
 */

const PERFIL = {
  id: 'user-1',
  name: 'Ana Pérez',
  email: 'ana@empresa.test',
  username: 'ana.perez',
  organizationName: 'Finanzas Demo',
  roleName: 'Cobrador'
} as UserProfile;

async function montar(): Promise<ComponentFixture<ProfilePersonalFormComponent>> {
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({ imports: [ProfilePersonalFormComponent] });
  const fixture = TestBed.createComponent(ProfilePersonalFormComponent);
  fixture.componentRef.setInput('profile', PERFIL);
  fixture.detectChanges();
  return fixture;
}

describe('información personal', () => {
  it('enseña la identidad de la empresa sin dejar editarla', async () => {
    const fixture = await montar();
    const element = fixture.nativeElement as HTMLElement;
    const contenido = (element.textContent ?? '').replace(/\s+/g, ' ');

    expect(contenido).toContain('Ana Pérez');
    expect(contenido).toContain('ana@empresa.test');
    expect(contenido).toContain('@ana.perez');

    // Ni campos, ni formulario, ni botón de guardar: no hay por dónde.
    expect(element.querySelectorAll('input').length).toBe(0);
    expect(element.querySelectorAll('form').length).toBe(0);
    expect(contenido).not.toContain('Guardar');
  });

  it('dice a quién pedirle una corrección', async () => {
    const fixture = await montar();
    const contenido = ((fixture.nativeElement as HTMLElement).textContent ?? '')
      .replace(/\s+/g, ' ');
    expect(contenido).toContain('Usuarios');
    expect(contenido).toContain('pídeselo a quien administra los usuarios');
  });
});
