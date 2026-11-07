import { TestBed } from '@angular/core/testing';
import { provideRouter, Router, type UrlTree } from '@angular/router';
import { permissionGuard, saasOnlyGuard } from './auth.guard';
import { SessionService } from './session.service';

/*
 * La suscripción es la pantalla del plan y del medio de pago: quién la abre no
 * puede depender de que el enlace esté o no en el menú. Estas pruebas
 * comprueban la puerta, no el cartel.
 */

function correr(guard: ReturnType<typeof permissionGuard>): true | UrlTree {
  return TestBed.runInInjectionContext(
    () => guard({} as never, {} as never)
  ) as true | UrlTree;
}

function montar(permissions: string[], subscriptionsEnabled = true) {
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    providers: [
      provideRouter([]),
      {
        provide: SessionService,
        useValue: {
          hasPermission: (permiso: string) =>
            permissions.includes('*') || permissions.includes(permiso),
          cashModuleEnabled: () => false,
          session: () => ({ deployment: { subscriptionsEnabled } })
        }
      }
    ]
  });
}

describe('guardas de acceso', () => {
  it('sin el permiso, la suscripción no se abre ni escribiendo la dirección', () => {
    montar(['dashboard.view', 'clients.view']);
    const resultado = correr(permissionGuard('subscription.view'));
    expect(resultado).not.toBe(true);
    expect(TestBed.inject(Router).serializeUrl(resultado as UrlTree)).toBe('/inicio');
  });

  it('con el permiso se entra', () => {
    montar(['subscription.view']);
    expect(correr(permissionGuard('subscription.view'))).toBe(true);
    montar(['*']);
    expect(correr(permissionGuard('subscription.view'))).toBe(true);
  });

  /*
   * En una instalación propia no hay nada que suscribir: aunque el permiso
   * exista, la pantalla no tiene sentido y llevaría a un formulario muerto.
   */
  it('fuera del modo SaaS la suscripción no existe para nadie', () => {
    montar(['*'], false);
    const resultado = TestBed.runInInjectionContext(
      () => saasOnlyGuard({} as never, {} as never)
    ) as true | UrlTree;
    expect(resultado).not.toBe(true);
  });
});
