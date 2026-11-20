import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter, Router } from '@angular/router';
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
        provideHttpClient(), provideHttpClientTesting(),
        provideRouter([{ path: 'contabilidad', children: [] }]),
        { provide: ConfirmationService, useValue: { ask: () => Promise.resolve(true) } }
      ]
    }).compileComponents();
    fixture = TestBed.createComponent(AccountingPage);
    fixture.autoDetectChanges(true);
    http = TestBed.inject(HttpTestingController);
  });

  /** Responde todo lo que la página pidió al abrir: lo que no es del plan, vacío. */
  function responder(accounts: AccountingAccount[] = ACCOUNTS): void {
    for (const request of http.match(() => true)) {
      const url = request.request.url;
      if (url.endsWith('/accounting/settings')) request.flush(SETTINGS);
      else if (url.endsWith('/accounting/accounts')) request.flush(accounts);
      else if (url.includes('branch-context')) request.flush({ branches: [] });
      else request.flush([]);
    }
  }

  function text(): string {
    return (fixture.nativeElement as HTMLElement).textContent ?? '';
  }

  it('selecciona la vista desde la URL y vuelve al plan de cuentas ante una sección inválida', async () => {
    responder();
    const router = TestBed.inject(Router);
    await router.navigateByUrl('/contabilidad?tab=PERIODOS');
    fixture.changeDetectorRef.markForCheck();
    fixture.detectChanges();
    expect(fixture.componentInstance.activeTab).toBe('PERIODOS');
    expect((fixture.nativeElement as HTMLElement).querySelector('app-page-header')?.textContent)
      .toContain('Configuración contable');
    await router.navigateByUrl('/contabilidad?tab=NO_EXISTE');
    fixture.changeDetectorRef.markForCheck();
    fixture.detectChanges();
    expect(fixture.componentInstance.activeTab).toBe('CUENTAS');
  });

  it('muestra las opciones del grupo elegido y cambia de vista sin anidar el sidebar', async () => {
    responder();
    const router = TestBed.inject(Router);
    await router.navigateByUrl('/contabilidad?grupo=consultas');
    fixture.changeDetectorRef.markForCheck();
    fixture.detectChanges();

    const element = fixture.nativeElement as HTMLElement;
    const navigation = element.querySelector('nav.accounting-navigation')!;
    expect(fixture.componentInstance.activeTab).toBe('LIBRO');
    expect(Array.from(navigation.querySelectorAll('button')).map((button) => button.textContent?.trim()))
      .toEqual(jasmine.arrayContaining([
        jasmine.stringMatching(/^Libros/),
        jasmine.stringMatching(/^Estados financieros/),
        jasmine.stringMatching(/^Reportes/)
      ]));
    (navigation.querySelectorAll('button')[1] as HTMLButtonElement).click();
    await fixture.whenStable();
    expect(router.url).toBe('/contabilidad?grupo=consultas&tab=ESTADOS');
    expect(fixture.componentInstance.activeTab).toBe('ESTADOS');
    expect(navigation.querySelectorAll('button')[1]?.getAttribute('aria-current')).toBe('page');
  });

  it('muestra el árbol con código, nombre, naturaleza, tipo y estado', async () => {
    responder();
    await fixture.whenStable();
    const element = fixture.nativeElement as HTMLElement;
    expect(element.querySelectorAll('nav.accounting-navigation button').length).toBe(3);
    expect(element.querySelector('app-page-header')?.textContent).toContain('Configuración contable');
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

  /** Catálogo sintético grande: 2 clases, 4 grupos por clase y 5 cuentas por grupo (50 cuentas). */
  function catalogoGrande(): AccountingAccount[] {
    const accounts: AccountingAccount[] = [];
    for (const root of ['1', '2']) {
      accounts.push(cuenta({ id: 'r' + root, code: root, name: 'Clase ' + root, isPostable: false, allowsPosting: false, hasChildren: true }));
      for (let group = 1; group <= 4; group++) {
        const code = `${root}${group}`;
        accounts.push(cuenta({ id: 'g' + code, code, name: 'Grupo ' + code, parentId: 'r' + root, level: 2,
          isPostable: false, allowsPosting: false, hasChildren: true }));
        for (let leaf = 1; leaf <= 5; leaf++) {
          accounts.push(cuenta({ id: `l${code}0${leaf}`, code: `${code}0${leaf}`, name: leaf === 3 && code === '23' ? 'Cuenta buscada' : `Cuenta ${code}0${leaf}`,
            parentId: 'g' + code, level: 3 }));
        }
      }
    }
    return accounts;
  }

  function codes(): string[] {
    return Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('table.chart-table tbody tr .chart-code strong'))
      .map(cell => cell.textContent?.trim() ?? '');
  }

  it('un catálogo grande abre con clases y grupos plegados, cuenta lo que hay dentro y busca dentro de lo plegado', async () => {
    responder(catalogoGrande());
    await fixture.whenStable();
    expect(codes()).toEqual(['1', '11', '12', '13', '14', '2', '21', '22', '23', '24']);
    const element = fixture.nativeElement as HTMLElement;
    const group = element.querySelector('button[aria-label="Expandir 23"]') as HTMLButtonElement;
    expect(group.getAttribute('aria-expanded')).toBe('false');
    expect(group.closest('tr')?.querySelector('.chart-hidden-count')?.textContent?.trim()).toBe('5');
    const search = element.querySelector('input.chart-search') as HTMLInputElement;
    search.value = 'buscada';
    search.dispatchEvent(new Event('input'));
    await fixture.whenStable();
    expect(codes()).toEqual(['2', '23', '2303']);
    search.value = '';
    search.dispatchEvent(new Event('input'));
    await fixture.whenStable();
    expect(codes().length).toBe(10);
  });

  it('expandir y contraer todo recorren todo el árbol', async () => {
    responder(catalogoGrande());
    await fixture.whenStable();
    const button = (label: string) => Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('button'))
      .find(item => item.textContent?.trim() === label) as HTMLButtonElement;
    button('Expandir todo').click();
    await fixture.whenStable();
    expect(codes().length).toBe(50);
    button('Contraer todo').click();
    await fixture.whenStable();
    expect(codes()).toEqual(['1', '2']);
  });
});
