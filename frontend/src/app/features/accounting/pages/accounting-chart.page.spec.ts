import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { AccountingPage } from './accounting.page';
import { ConfirmationService } from '../../../core/confirmation.service';
import type { AccountingAccount, AccountingSettingsView } from '../models/accounting.models';

function cuenta(parcial: Partial<AccountingAccount> & { id: string; code: string; name: string }): AccountingAccount {
  return {
    accountType: 'ASSET', accountClass: 'ASSET', normalBalance: 'DEBIT', normalSide: 'DEBIT',
    description: null, isActive: true, allowsPosting: true, isPostable: true, isSystem: true,
    parentId: null, level: 1, controlledBy: null, currencyRestriction: null,
    hasChildren: false, hasMovements: false, hasConfiguration: false, accountingProfile: 'RD_LENDING_SME',
    ...parcial
  };
}

const ACCOUNTS: AccountingAccount[] = [
  cuenta({ id: 'r1', code: '1', name: 'Activo', isPostable: false, allowsPosting: false, hasChildren: true }),
  cuenta({ id: 'g12', code: '12', name: 'Cartera de préstamos', parentId: 'r1', level: 2, isPostable: false, allowsPosting: false, hasChildren: true }),
  cuenta({ id: 'l1200', code: '1200', name: 'Principal de préstamos por cobrar', parentId: 'g12', level: 3, controlledBy: 'LOANS' }),
  cuenta({ id: 'l1290', code: '1290', name: 'Provisión para pérdidas de crédito', parentId: 'g12', level: 3, normalSide: 'CREDIT', normalBalance: 'CREDIT' }),
  cuenta({ id: 'r2', code: '2', name: 'Pasivo', accountType: 'LIABILITY', accountClass: 'LIABILITY', normalSide: 'CREDIT', normalBalance: 'CREDIT', isPostable: false, allowsPosting: false })
];

const SETTINGS: AccountingSettingsView = {
  initialized: true,
  settings: {
    accountingProfile: 'RD_LENDING_SME', templateEdition: '2026.1', baseCurrency: 'DOP',
    fiscalYearStartMonth: 4, accountingFramework: 'IFRS_FOR_SMES', accountingFrameworkEdition: '2015',
    timezone: 'America/Santo_Domingo', initializedAt: '2026-09-25T12:00:00.000Z',
    updatedAt: '2026-09-25T12:00:00.000Z', hasEntries: true
  },
  templates: [],
  profiles: [
    { profile: 'RD_LENDING_SME', label: 'Prestamistas y financieras (PYME) — República Dominicana', available: true },
    { profile: 'RD_SB_SUPERVISED', label: 'Entidades supervisadas por la Superintendencia de Bancos', available: false },
    { profile: 'CUSTOM', label: 'Catálogo propio', available: false }
  ]
};

describe('Contabilidad → Plan de cuentas', () => {
  let fixture: ComponentFixture<AccountingPage>;
  let http: HttpTestingController;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [AccountingPage],
      providers: [
        provideHttpClient(), provideHttpClientTesting(), provideRouter([]),
        { provide: ConfirmationService, useValue: { ask: () => Promise.resolve(true) } }
      ]
    }).compileComponents();
    fixture = TestBed.createComponent(AccountingPage);
    fixture.autoDetectChanges(true);
    http = TestBed.inject(HttpTestingController);
  });

  /** Responde todo lo que la página pidió al abrir: lo que no es del plan, vacío. */
  function responder(): void {
    for (const request of http.match(() => true)) {
      const url = request.request.url;
      if (url.endsWith('/accounting/settings')) request.flush(SETTINGS);
      else if (url.endsWith('/accounting/accounts')) request.flush(ACCOUNTS);
      else if (url.includes('branch-context')) request.flush({ branches: [] });
      else request.flush([]);
    }
  }

  function text(): string {
    return (fixture.nativeElement as HTMLElement).textContent ?? '';
  }

  it('muestra el árbol con código, nombre, naturaleza, tipo y estado', async () => {
    responder();
    await fixture.whenStable();
    const element = fixture.nativeElement as HTMLElement;
    expect(element.querySelector('nav')?.textContent).toContain('Plan de cuentas');
    const rows = Array.from(element.querySelectorAll('table.chart-table tbody tr'));
    expect(rows.map((row) => row.querySelector('.chart-code strong')?.textContent?.trim()))
      .toEqual(['1', '12', '1200', '1290', '2']);
    expect(rows.map((row) => row.getAttribute('aria-level'))).toEqual(['1', '2', '3', '3', '1']);
    const provision = rows[3]!;
    expect(provision.textContent).toContain('Provisión para pérdidas de crédito');
    expect(provision.textContent).toContain('Acreedora');
    expect(provision.textContent).toContain('Contracuenta');
    expect(provision.textContent).toContain('1 · Activo');
    expect(provision.textContent).toContain('Posteable');
    expect(provision.textContent).toContain('Activa');
    expect(rows[1]!.textContent).toContain('Agrupadora');
    expect(rows[2]!.textContent).toContain('Subledger');
    expect(rows[4]!.textContent).toContain('2 · Pasivo');
  });

  it('pliega una rama y filtra por búsqueda', async () => {
    responder();
    await fixture.whenStable();
    const element = fixture.nativeElement as HTMLElement;
    (element.querySelector('button[aria-label="Contraer 12"]') as HTMLButtonElement).click();
    fixture.changeDetectorRef.markForCheck();
    await fixture.whenStable();
    expect(element.querySelector('button[aria-label="Expandir 12"]')).not.toBeNull();
    expect(Array.from(element.querySelectorAll('table.chart-table tbody tr .chart-code strong')).map((cell) => cell.textContent?.trim()))
      .toEqual(['1', '12', '2']);
    const search = element.querySelector('input.chart-search') as HTMLInputElement;
    search.value = 'provisión';
    search.dispatchEvent(new Event('input'));
    await fixture.whenStable();
    expect(Array.from(element.querySelectorAll('table.chart-table tbody tr .chart-code strong')).map((cell) => cell.textContent?.trim()))
      .toEqual(['1', '12', '1290']);
  });

  it('muestra la configuración contable de la empresa sin afirmar obligación legal', async () => {
    responder();
    await fixture.whenStable();
    expect(text()).toContain('Configuración contable');
    expect(text()).toContain('Prestamistas y financieras (PYME) — República Dominicana');
    expect(text()).toContain('Edición 2026.1');
    expect(text()).toContain('DOP');
    expect(text()).toContain('Abril');
    expect(text()).toContain('NIIF para las PYMES');
    expect(text()).toContain('America/Santo_Domingo');
    expect(text()).toContain('no es un catálogo exigido por ley');
  });

  it('sin permisos de administración no ofrece crear, editar ni configurar', async () => {
    responder();
    await fixture.whenStable();
    expect(text()).not.toContain('Nueva cuenta');
    expect(text()).not.toContain('Editar configuración');
    expect(text()).not.toContain('Subcuenta');
  });
});
