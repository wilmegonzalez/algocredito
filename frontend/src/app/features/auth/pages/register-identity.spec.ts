import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { of, timer, map } from 'rxjs';
import { AuthPage } from './auth.page';
import { AuthApiService } from '../data-access/auth-api.service';
import { SessionService } from '../../../core/session.service';
import { BrandService } from '../../../core/brand.service';
import { ConfirmationService } from '../../../core/confirmation.service';
import { BrowserFileService } from '../../../shared/services/browser-file.service';
import { registerIdentityErrors, registerIdentityPayload, emptyRegisterIdentity } from '../domain/register-identity';

/**
 * Tipo de cliente en el registro: dos tarjetas que deciden qué se pide.
 * Persona física → nombre, apellidos y cédula; empresa → razón social,
 * nombre comercial, RNC y persona de contacto. Sin tipo no se continúa, y
 * los mensajes dicen qué falta y para quién.
 */
describe('registro · tipo de cliente', () => {
  let registros: Record<string, string>[];

  async function mount() {
    registros = [];
    await TestBed.configureTestingModule({
      imports: [AuthPage],
      providers: [
        provideRouter([]),
        {
          provide: AuthApiService,
          useValue: {
            // Asíncrono, como en la red: el constructor no debe repintar en plena creación.
            deploymentConfig: () => timer(0).pipe(map(() => ({ deploymentMode: 'CLOUD', tenancyMode: 'MULTI_TENANT', publicRegistrationEnabled: true, organizationSelectionEnabled: true, subscriptionsEnabled: true, initialSetupRequired: false }))),
            register: (payload: Record<string, string>) => { registros.push(payload); return of({ requiresOrganizationSelection: true, organizations: [] }); },
            login: () => of({}), bootstrap: () => of({})
          }
        },
        { provide: SessionService, useValue: { takePendingMfaChallenge: () => null, save: () => {}, hasPermission: () => true } },
        { provide: BrandService, useValue: { appName: () => 'AlgoCredito' } },
        { provide: BrowserFileService, useValue: { download: () => {} } },
      ]
    }).compileComponents();
    spyOn(TestBed.inject(ConfirmationService), 'ask').and.resolveTo(true);
    const fixture = TestBed.createComponent(AuthPage);
    fixture.componentInstance.registerMode = true;
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    return fixture;
  }
  const host = (fixture: { nativeElement: HTMLElement }) => fixture.nativeElement;
  const names = (fixture: { nativeElement: HTMLElement }) =>
    Array.from(host(fixture).querySelectorAll<HTMLInputElement>('form input[name]')).map((input) => input.name);

  it('muestra las dos tarjetas con su ayuda y no pide documento hasta elegir', async () => {
    const fixture = await mount();
    const cards = Array.from(host(fixture).querySelectorAll('.customer-type-card')).map((card) => card.textContent?.trim());
    expect(cards.length).toBe(2);
    expect(cards[0]).toContain('Persona física');
    expect(cards[1]).toContain('Empresa');
    expect(host(fixture).textContent).toContain('Selecciona quién será el titular de la cuenta y de la suscripción.');
    expect(names(fixture)).not.toContain('documentNumber');
    expect(host(fixture).textContent).not.toContain('Sin identificación fiscal');
  });

  it('sin tipo de cliente no se continúa y se dice', async () => {
    const fixture = await mount();
    const page = fixture.componentInstance;
    // Como lo hace la persona: pulsar «Crear mi cuenta».
    (host(fixture).querySelector('form') as HTMLFormElement).dispatchEvent(new Event('submit'));
    await fixture.whenStable();
    fixture.detectChanges();
    expect(page.error).toBe('Selecciona el tipo de cliente.');
    expect(host(fixture).querySelector('.customer-type')?.className).toContain('invalid');
    expect(host(fixture).querySelector('.customer-type .field-error')?.textContent?.trim()).toBe('Selecciona el tipo de cliente.');
    expect(registros.length).toBe(0);
  });

  it('persona física: nombre, apellidos y cédula; nada de RNC ni razón social', async () => {
    const fixture = await mount();
    (host(fixture).querySelectorAll<HTMLButtonElement>('.customer-type-card')[0]).click();
    fixture.detectChanges();
    const fields = names(fixture);
    expect(fields).toEqual(jasmine.arrayContaining(['firstName', 'lastName', 'documentNumber', 'email', 'phone']));
    expect(fields).not.toContain('legalName');
    expect(fields).not.toContain('tradeName');
    expect(host(fixture).textContent).toContain('Cédula *');
    expect(host(fixture).textContent).not.toContain('RNC *');
    expect((host(fixture).querySelector('input[name="documentNumber"]') as HTMLInputElement).placeholder).toBe('000-0000000-0');
  });

  it('empresa: razón social, nombre comercial, RNC y persona de contacto; nada de cédula', async () => {
    const fixture = await mount();
    (host(fixture).querySelectorAll<HTMLButtonElement>('.customer-type-card')[1]).click();
    fixture.detectChanges();
    const fields = names(fixture);
    expect(fields).toEqual(jasmine.arrayContaining(['legalName', 'tradeName', 'documentNumber', 'name', 'email']));
    expect(fields).not.toContain('firstName');
    expect(host(fixture).textContent).toContain('RNC *');
    expect(host(fixture).textContent).toContain('Persona de contacto');
    expect(host(fixture).textContent).not.toContain('Cédula *');
    // Cambiar de tipo vacía el documento: una cédula no es un RNC.
    fixture.componentInstance.identity.documentNumber = '130862346';
    (host(fixture).querySelectorAll<HTMLButtonElement>('.customer-type-card')[0]).click();
    expect(fixture.componentInstance.identity.documentNumber).toBe('');
    expect(fixture.componentInstance.identity.customerType).toBe('PERSON');
  });

  it('los mensajes dicen qué falta y para quién, nunca «Required»', () => {
    const person = { ...emptyRegisterIdentity(), customerType: 'PERSON' as const };
    expect(registerIdentityErrors(person)).toEqual({
      firstName: 'El nombre es obligatorio para una persona física.',
      lastName: 'Los apellidos son obligatorios para una persona física.',
      documentNumber: 'La cédula es obligatoria para una persona física.'
    });
    const company = { ...emptyRegisterIdentity(), customerType: 'COMPANY' as const };
    expect(registerIdentityErrors(company)).toEqual({
      legalName: 'La razón social es obligatoria para una empresa.',
      documentNumber: 'El RNC es obligatorio para una empresa.'
    });
    expect(registerIdentityErrors({ ...person, firstName: 'Ana', lastName: 'Reyes', documentNumber: '001-1234' })['documentNumber'])
      .toBe('La cédula tiene 11 dígitos (000-0000000-0).');
    expect(registerIdentityErrors(emptyRegisterIdentity())).toEqual({ customerType: 'Selecciona el tipo de cliente.' });
    expect(JSON.stringify(registerIdentityErrors(person))).not.toContain('Required');
  });

  it('el envío lleva PERSON→CEDULA o COMPANY→RNC con el número normalizado', async () => {
    const fixture = await mount();
    const page = fixture.componentInstance;
    page.identity = { ...emptyRegisterIdentity(), customerType: 'PERSON', firstName: 'María', lastName: 'Pérez', documentNumber: '001-1234567-3', phone: '(809) 555-0100' };
    page.model.username = 'maria';
    page.model.email = 'maria@example.test';
    page.model.password = 'contrasena-larga-1';
    await page.submit({ invalid: false, control: { markAllAsTouched: () => {} } } as never);
    expect(registros.length).toBe(1);
    expect(registros[0]).toEqual(jasmine.objectContaining({
      customerType: 'PERSON', documentType: 'CEDULA', documentNumber: '00112345673',
      firstName: 'María', lastName: 'Pérez', name: 'María Pérez', phone: '(809) 555-0100'
    }));
    expect(registros[0]!['legalName']).toBeUndefined();
    expect(registerIdentityPayload({ ...emptyRegisterIdentity(), customerType: 'COMPANY', legalName: 'X SRL', documentNumber: '130-86234-6' }))
      .toEqual({ customerType: 'COMPANY', documentType: 'RNC', documentNumber: '130862346', legalName: 'X SRL' });
  });

  it('en pantalla estrecha las tarjetas se apilan', async () => {
    const fixture = await mount();
    const options = host(fixture).querySelector('.customer-type-options') as HTMLElement;
    expect(getComputedStyle(options).display).toBe('grid');
    expect(getComputedStyle(options).gridTemplateColumns.split(' ').length).toBe(window.innerWidth > 480 ? 2 : 1);
  });
});
