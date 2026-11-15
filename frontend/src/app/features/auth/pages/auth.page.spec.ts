import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { of } from 'rxjs';
import { AuthPage } from './auth.page';
import { AuthApiService } from '../data-access/auth-api.service';
import { SessionService } from '../../../core/session.service';
import { BrandService } from '../../../core/brand.service';
import { ConfirmationService } from '../../../core/confirmation.service';
import { BrowserFileService } from '../../../shared/services/browser-file.service';

/*
 * El alta de una empresa.
 *
 * Crear la cuenta abre un espacio de datos nuevo, y el usuario y el correo
 * quedan como identidad institucional: después solo los cambia quien
 * administre el equipo. Por eso se repasa antes de enviar, y solo aquí:
 * iniciar sesión no crea nada y confirmarla sería un clic de más en la acción
 * más repetida de la aplicación.
 *
 * Se trabaja con la instancia del componente y sin dibujar la pantalla: lo que
 * se comprueba es qué se envía y cuándo. La respuesta corta en la elección de
 * empresa para no arrastrar sesión ni navegación, que no son asunto de aquí.
 */

const RESPUESTA_NEUTRA = {
  requiresOrganizationSelection: true,
  organizations: []
} as never;

/** Un `NgForm` válido, que es lo único que `submit` mira de él. */
const FORMULARIO_VALIDO = {
  invalid: false,
  control: { markAllAsTouched: () => {} }
} as never;

let registros: Record<string, string>[] = [];
let respuestaRegistro: unknown = RESPUESTA_NEUTRA;
let sesionesGuardadas = 0;

function crear(): AuthPage {
  registros = [];
  respuestaRegistro = RESPUESTA_NEUTRA;
  sesionesGuardadas = 0;
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    imports: [AuthPage],
    providers: [
      provideRouter([]),
      {
        provide: AuthApiService,
        useValue: {
          deploymentConfig: () => of({
            deploymentMode: 'CLOUD',
            tenancyMode: 'MULTI_TENANT',
            publicRegistrationEnabled: true,
            organizationSelectionEnabled: true,
            subscriptionsEnabled: true,
            initialSetupRequired: false
          }),
          register: (payload: Record<string, string>) => {
            registros.push(payload);
            return of(respuestaRegistro as never);
          },
          login: () => of(RESPUESTA_NEUTRA),
          bootstrap: () => of(RESPUESTA_NEUTRA)
        }
      },
      {
        provide: SessionService,
        useValue: {
          takePendingMfaChallenge: () => null,
          save: () => { sesionesGuardadas += 1; },
          hasPermission: () => true
        }
      },
      { provide: BrandService, useValue: { appName: () => 'AlgoCredito' } },
      { provide: BrowserFileService, useValue: { download: () => {} } }
    ]
  });
  return TestBed.createComponent(AuthPage).componentInstance;
}

function conDatosDeAlta(page: AuthPage): AuthPage {
  page.registerMode = true;
  page.model.organizationName = 'AlgoBack';
  page.model.name = 'Wilme Demo';
  // El titular es una empresa: razón social y RNC.
  page.identity = { ...page.identity, customerType: 'COMPANY', legalName: 'AlgoBack SRL', tradeName: 'AlgoBack', documentNumber: '130-86234-6' };
  page.model.username = 'algoback';
  page.model.email = 'wilme@algoback.com';
  page.model.password = 'contrasena-larga-1';
  return page;
}

describe('alta de empresa', () => {
  it('pide confirmar antes de crear la cuenta y enseña lo que se creará', async () => {
    const page = conDatosDeAlta(crear());
    const confirmation = TestBed.inject(ConfirmationService);
    let pedido: { title: string; message: string; detail?: string } | null = null;
    spyOn(confirmation, 'ask').and.callFake(async (opciones) => {
      pedido = opciones as { title: string; message: string; detail?: string };
      return true;
    });

    await page.submit(FORMULARIO_VALIDO);

    expect(pedido!.title).toContain('Confirmar');
    expect(pedido!.message).toContain('AlgoBack');
    // El repaso enseña la identidad, que después no se cambia sola.
    expect(pedido!.detail).toContain('@algoback');
    expect(pedido!.detail).toContain('wilme@algoback.com');
    expect(registros.length).toBe(1);
    expect(registros[0]!['organizationName']).toBe('AlgoBack');
    // La identidad viaja con el tipo, el tipo de documento y el número normalizado.
    expect(registros[0]!['customerType']).toBe('COMPANY');
    expect(registros[0]!['documentType']).toBe('RNC');
    expect(registros[0]!['documentNumber']).toBe('130862346');
    expect(registros[0]!['legalName']).toBe('AlgoBack SRL');
    expect(registros[0]!['tradeName']).toBe('AlgoBack');
    expect(registros[0]!['firstName']).toBeUndefined();
  });

  it('si se cancela la confirmación no se crea nada', async () => {
    const page = conDatosDeAlta(crear());
    spyOn(TestBed.inject(ConfirmationService), 'ask').and.resolveTo(false);

    await page.submit(FORMULARIO_VALIDO);

    expect(registros.length).toBe(0);
    // Y la pantalla queda utilizable, no bloqueada en «Procesando…».
    expect(page.loading).toBeFalse();
  });

  it('iniciar sesión no pide confirmación', async () => {
    const page = crear();
    page.model.identifier = 'wilme@algoback.com';
    page.model.password = 'contrasena';
    const espia = spyOn(TestBed.inject(ConfirmationService), 'ask')
      .and.resolveTo(true);

    await page.submit(FORMULARIO_VALIDO);

    expect(espia).not.toHaveBeenCalled();
  });

  it('cuenta creada sin sesión: lleva al inicio de sesión con el usuario, sin error', async () => {
    const page = conDatosDeAlta(crear());
    spyOn(TestBed.inject(ConfirmationService), 'ask').and.resolveTo(true);
    respuestaRegistro = {
      registered: true,
      code: 'REGISTRATION_COMPLETED_SIGN_IN_REQUIRED',
      message: 'Tu cuenta quedó creada. Inicia sesión para continuar.',
      username: 'algoback'
    };

    await page.submit(FORMULARIO_VALIDO);

    // La cuenta existe: no se enseña como fallo ni se invita a registrarse otra vez.
    expect(page.error).toBe('');
    expect(page.notice).toContain('quedó creada');
    expect(page.registerMode).toBeFalse();
    expect(page.model.identifier).toBe('algoback');
    expect(page.model.password).toBe('');
    expect(sesionesGuardadas).toBe(0);
  });
});

describe('acceso a recuperación desde el login', () => {
  for (const available of [true, false, undefined]) {
    it(`mantiene visible el enlace con disponibilidad ${String(available)}`, () => {
      crear();
      const fixture = TestBed.createComponent(AuthPage);
      fixture.componentInstance.deployment = {
        ...fixture.componentInstance.deployment,
        passwordRecoveryEnabled: available
      };
      fixture.detectChanges();
      const link = (fixture.nativeElement as HTMLElement).querySelector<HTMLAnchorElement>('.recovery-link');
      expect(link).not.toBeNull();
      expect(link?.textContent).toContain('¿Olvidaste tu contraseña?');
      expect(link?.getAttribute('href')).toBe('/recuperar-contrasena');
    });
  }
});
