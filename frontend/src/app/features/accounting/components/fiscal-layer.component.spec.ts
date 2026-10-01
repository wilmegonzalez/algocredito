import { TestBed } from '@angular/core/testing';
import { of } from 'rxjs';
import { FiscalLayerComponent } from './fiscal-layer.component';
import { FiscalApiService } from '../data-access/fiscal-api.service';
import { AccountingApiService } from '../data-access/accounting-api.service';
import { AccountingOverviewFacade } from '../application/accounting-overview.facade';
import { OperationalContextService } from '../../../core/operational-context.service';
import { SessionService } from '../../../core/session.service';
import { ToastService } from '../../../core/toast.service';
import { ConfirmationService } from '../../../core/confirmation.service';

const overview = {
  organization: { entityType: 'COMPANY', taxIdType: 'RNC', taxId: '131246796', legalName: 'Financiera', identityDeclared: true },
  profile: null, profileHistory: [],
  taxCodes: [
    { id: 'c1', code: 'FINANCIAL_INTEREST_EXEMPT_ITBIS', version: 1, status: 'ACTIVE', effectiveFrom: '2000-01-01', taxKind: 'ITBIS',
      treatment: 'EXEMPT', rate: '0.0000', appliesTo: 'SALE', description: 'Interés', legalBasis: null, isDefault: true },
    { id: 'c2', code: 'ITBIS_WITHHOLDING_30', version: 1, status: 'ACTIVE', effectiveFrom: '2000-01-01', taxKind: 'ITBIS',
      treatment: 'WITHHOLDING', rate: '30.0000', appliesTo: 'PURCHASE', description: 'Ret', legalBasis: null, isDefault: true }
  ],
  chargeRules: [{ id: 'r1', chargeCategory: 'INTEREST', version: 1, status: 'ACTIVE', taxCode: 'FINANCIAL_INTEREST_EXEMPT_ITBIS', itemKind: 'SERVICES', incomeType: '02' }],
  unclassifiedCategories: ['LATE_FEE', 'SERVICE_FEE'], taxAccounts: [], sequences: [], documentTypes: []
};

describe('Contabilidad → Fiscal DGII (142)', () => {
  function setup(permissions = true) {
    const calls: Record<string, unknown[]> = { profile: [], report: [], exports: [] };
    const api = {
      overview: () => of(overview),
      publishProfile: (body: unknown) => { calls['profile']!.push(body); return of({}); },
      report: (report: string, period: string) => { calls['report']!.push([report, period]);
        return of({ report, period, rows: [], totals: {}, exports: [],
          validation: { errorCount: 1, warningCount: 0, issues: [{ severity: 'ERROR', code: 'X', message: 'Falta tipo de ingreso' }] } }); },
      createExport: (report: string, period: string) => { calls['exports']!.push([report, period]); return of({}); }
    };
    TestBed.configureTestingModule({
      imports: [FiscalLayerComponent],
      providers: [
        { provide: FiscalApiService, useValue: api },
        { provide: AccountingApiService, useValue: { operationalExpenses: () => of([]) } },
        { provide: AccountingOverviewFacade, useValue: { branches: [{ id: 's1' }], accounts: [], isOwner: false, canWriteAccounting: true } },
        { provide: OperationalContextService, useValue: { operationalDate: () => '2026-09-29' } },
        { provide: SessionService, useValue: { session: () => ({ role: 'CUSTOM', user: { id: 'u1' } }), hasRolePermission: () => permissions, canWriteModule: () => true, moduleWriteMessage: () => '' } },
        { provide: ToastService, useValue: { success: () => undefined } },
        { provide: ConfirmationService, useValue: { askReason: async () => 'ACUSE' } }
      ]
    });
    const fixture = TestBed.createComponent(FiscalLayerComponent);
    fixture.detectChanges();
    return { fixture, component: fixture.componentInstance, calls };
  }

  it('muestra lo que no tiene tratamiento fiscal y no ofrece retenciones como tratamiento de venta', () => {
    const { fixture, component } = setup();
    const text = (fixture.nativeElement as HTMLElement).textContent ?? '';
    expect(text).toContain('Sin tratamiento: Mora, Comisión por servicio');
    expect(component.saleCodes().map((code) => code.code)).toEqual(['FINANCIAL_INTEREST_EXEMPT_ITBIS']);
    expect(component.period).toBe('202609');
  });

  it('el perfil no decide el anexo del IR-2 y se publica como versión', () => {
    const { component, calls } = setup();
    component.profileForm.economicActivity = 'Préstamos';
    component.profileForm.changeReason = 'Alta';
    component.publishProfile();
    expect(calls['profile']!.length).toBe(1);
    expect((calls['profile']![0] as Record<string, unknown>)['ir2StatementProfile']).toBeNull();
  });

  it('un formato con errores no se exporta', () => {
    const { fixture, component, calls } = setup();
    component.setSection('FORMATOS');
    fixture.detectChanges();
    expect(calls['report']).toEqual([['607', '202609']]);
    const button = Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('button'))
      .find((item) => item.textContent?.includes('Exportar TXT')) as HTMLButtonElement;
    expect(button.disabled).toBeTrue();
    component.exportReport();
    expect(calls['exports']).toEqual([]);
    expect((fixture.nativeElement as HTMLElement).textContent).toContain('Falta tipo de ingreso');
  });

  it('sin permiso no hay formularios de configuración', () => {
    const { fixture, component } = setup(false);
    expect(component.canManage).toBeFalse();
    expect((fixture.nativeElement as HTMLElement).textContent).not.toContain('Publicar versión');
    component.publishProfile();
  });
});
