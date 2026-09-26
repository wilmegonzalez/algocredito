import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, provideRouter } from '@angular/router';
import { of } from 'rxjs';
import { CompanySettingsPage } from './company-settings.page';
import { OrganizationApiService } from '../data-access/organization-api.service';
import { AuthApiService } from '../../auth/data-access/auth-api.service';
import { SessionService } from '../../../core/session.service';
import { ToastService } from '../../../core/toast.service';

/**
 * La configuración posterior enseña la identidad del titular tal como se
 * declaró —tipo de cliente, tipo de identificación y número— y no vuelve a
 * ofrecer «Sin identificación fiscal» a un tenant que ya declaró la suya.
 * Vinculada a la facturación, la identidad se lee y no se edita.
 */
describe('configuración · identidad del titular', () => {
  const settings = (patch: Record<string, unknown>) => ({
    id: 't1', name: 'María Pérez', legalName: 'María Pérez', entityType: 'PERSON', taxIdType: 'CEDULA', taxId: '00112345673',
    identityDeclaredAt: '2026-09-18T12:00:00Z', identityLocked: false,
    contactEmail: 'maria@example.test', contactPhone: '', address: '', province: '', municipality: '', sector: '',
    logoUrl: '', receiptFooter: '', receiptPaperSize: 'A4', contractFooter: '', cashModuleEnabled: false, emailEnabled: false,
    currency: 'DOP', timezone: 'America/Santo_Domingo', requireClientDocument: false, requireClientEmail: false, requireClientAddress: false,
    requireClientApproval: false, ownerAutoApproveClients: true, rejectedClientRetentionDays: 30, minimumLoanAmount: 1000, maximumLoanAmount: 100000,
    defaultInterestRate: 12, defaultPaymentFrequency: 'MONTHLY', allowPrincipalPrepayments: true, maxSessionDurationMinutes: 240,
    requireMfaForAllUsers: false, requireIdentityDocumentForDisbursement: false, requireSignedContractForDisbursement: false,
    requireSignedContractCopyForDisbursement: false, requireLoanApproval: false, ownerAutoApproveLoans: true, minimumLoanApprovals: 1,
    doubleApprovalAbove: null, requireOwnerApprovalAbove: null, accessScheduleEnabled: false, accessStartTime: '08:00', accessEndTime: '18:00',
    accessDays: [1, 2, 3, 4, 5], passwordMinimumLength: 12, passwordRequireLowercase: true, passwordRequireUppercase: true,
    passwordRequireNumber: true, passwordRequireSpecial: true, ...patch
  });

  async function mount(patch: Record<string, unknown>) {
    await TestBed.configureTestingModule({
      imports: [CompanySettingsPage],
      providers: [
        provideRouter([]),
        { provide: ActivatedRoute, useValue: { queryParamMap: of({ get: () => null }), snapshot: { queryParamMap: { get: () => null } } } },
        { provide: OrganizationApiService, useValue: { organizationSettings: () => of(settings(patch)), emailSettings: () => of({ settings: null }) } },
        { provide: AuthApiService, useValue: {} },
        {
          provide: SessionService,
          useValue: { hasPermission: () => true, session: () => ({ user: { id: 'u1' }, organization: { currency: 'DOP' } }) }
        },
        { provide: ToastService, useValue: { success: () => {}, error: () => {}, info: () => {} } }
      ]
    }).compileComponents();
    const fixture = TestBed.createComponent(CompanySettingsPage);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    return fixture;
  }
  const host = (fixture: { nativeElement: HTMLElement }) => fixture.nativeElement;
  const options = (fixture: { nativeElement: HTMLElement }) =>
    Array.from(host(fixture).querySelectorAll<HTMLOptionElement>('select[name="taxIdType"] option')).map((option) => option.textContent?.trim());

  it('persona física: Tipo de cliente / Identificación / Número, sin «Sin identificación fiscal»', async () => {
    const fixture = await mount({});
    const summary = host(fixture).querySelector('.identity-summary') as HTMLElement;
    expect(summary.textContent).toContain('Tipo de cliente');
    expect(summary.textContent).toContain('Persona física');
    expect(summary.textContent).toContain('Identificación');
    expect(summary.textContent).toContain('Cédula');
    expect(summary.textContent).toContain('Número');
    expect(summary.textContent).toContain('001-1234567-3');
    expect(options(fixture)).toEqual(['RNC (persona jurídica)', 'Cédula (persona física)']);
    expect(host(fixture).textContent).not.toContain('Sin identificación fiscal');
    expect(host(fixture).textContent).toContain('La cédula es obligatoria para una persona física.');
    // Aún sin facturación: se puede corregir, y el tipo de documento sigue al tipo de cliente.
    expect((host(fixture).querySelector('select[name="taxIdType"]') as HTMLSelectElement).disabled).toBeTrue();
    fixture.componentInstance.model.entityType = 'COMPANY';
    fixture.componentInstance.syncDocumentType();
    expect(fixture.componentInstance.model.taxIdType).toBe('RNC');
    expect(fixture.componentInstance.model.taxId).toBe('');
  });

  it('empresa: RNC con formato y, vinculada a la facturación, solo lectura', async () => {
    const fixture = await mount({ name: 'Ejemplo', legalName: 'Inversiones Ejemplo SRL', entityType: 'COMPANY', taxIdType: 'RNC', taxId: '131123456', identityLocked: true });
    const summary = host(fixture).querySelector('.identity-summary') as HTMLElement;
    expect(summary.classList).toContain('locked');
    expect(summary.textContent).toContain('Empresa');
    expect(summary.textContent).toContain('RNC');
    expect(summary.textContent).toContain('131-12345-6');
    expect(host(fixture).textContent).toContain('no se cambia desde el perfil');
    // Sin campos editables de identidad.
    expect(host(fixture).querySelector('select[name="entityType"]')).toBeNull();
    expect(host(fixture).querySelector('select[name="taxIdType"]')).toBeNull();
    expect(host(fixture).querySelector('input[name="taxId"]')).toBeNull();
  });

  it('tenant anterior sin declaración conserva la edición de siempre, incluida «Sin identificación fiscal»', async () => {
    const fixture = await mount({ entityType: 'COMPANY', taxIdType: null, taxId: '', identityDeclaredAt: null, identityLocked: false });
    expect(host(fixture).querySelector('.identity-summary')).toBeNull();
    expect(options(fixture)).toEqual(['Sin identificación fiscal', 'RNC (persona jurídica)', 'Cédula (persona física)']);
    expect((host(fixture).querySelector('select[name="taxIdType"]') as HTMLSelectElement).disabled).toBeFalse();
    expect(host(fixture).textContent).toContain('Opcional. Se valida localmente con reglas DGII o JCE.');
  });

  it('exige razón social al editar una identidad declarada', async () => {
    const fixture = await mount({ entityType: 'COMPANY', taxIdType: 'RNC', taxId: '130862346', legalName: '' });
    const legalName = host(fixture).querySelector('input[name="legalName"]') as HTMLInputElement;
    expect(legalName.required).toBeTrue();
    expect(legalName.value).toBe('');
  });
});
