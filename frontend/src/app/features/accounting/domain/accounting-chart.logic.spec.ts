import type { AccountingAccount } from '../models/accounting.models';
import {
  accountingClassLabel,
  accountingNormalSideLabel,
  accountingParentOptions,
  accountingPostableOptions,
  buildAccountTree,
  isContraAccount,
  isDeletableAccount
} from './accounting-page.logic';

function cuenta(parcial: Partial<AccountingAccount> & { id: string; code: string }): AccountingAccount {
  return {
    name: `Cuenta ${parcial.code}`,
    accountType: 'ASSET',
    accountClass: 'ASSET',
    normalBalance: 'DEBIT',
    normalSide: 'DEBIT',
    description: null,
    isActive: true,
    allowsPosting: true,
    isPostable: true,
    isSystem: true,
    parentId: null,
    level: 1,
    hasChildren: false,
    hasMovements: false,
    hasConfiguration: false,
    ...parcial
  };
}

const plan: AccountingAccount[] = [
  cuenta({ id: 'r1', code: '1', name: 'Activo', isPostable: false, allowsPosting: false, hasChildren: true }),
  cuenta({ id: 'g11', code: '11', name: 'Efectivo y equivalentes', parentId: 'r1', level: 2, isPostable: false, allowsPosting: false, hasChildren: true }),
  cuenta({ id: 'l1120', code: '1120', name: 'Bancos DOP', parentId: 'g11', level: 3, currencyRestriction: 'DOP' }),
  cuenta({ id: 'l1100', code: '1100', name: 'Efectivo en bóveda', parentId: 'g11', level: 3, hasMovements: true }),
  cuenta({ id: 'g12', code: '12', name: 'Cartera de préstamos', parentId: 'r1', level: 2, isPostable: false, allowsPosting: false, hasChildren: true }),
  cuenta({ id: 'l1290', code: '1290', name: 'Provisión para pérdidas de crédito', parentId: 'g12', level: 3, normalSide: 'CREDIT', normalBalance: 'CREDIT' }),
  cuenta({ id: 'r5', code: '5', name: 'Gastos', accountType: 'EXPENSE', accountClass: 'EXPENSE', isPostable: false, allowsPosting: false, hasChildren: true }),
  cuenta({ id: 'l5950', code: '5950', name: 'Gasto propio', accountType: 'EXPENSE', accountClass: 'EXPENSE', parentId: 'r5', level: 2, isSystem: false }),
  cuenta({ id: 'l5990', code: '5990', name: 'Inactiva', accountType: 'EXPENSE', accountClass: 'EXPENSE', parentId: 'r5', level: 2, isSystem: false, isActive: false })
];

describe('Plan de cuentas: árbol y reglas de presentación', () => {
  it('ordena por código y calcula la profundidad desde el padre', () => {
    const rows = buildAccountTree(plan);
    expect(rows.map((row) => `${row.depth}:${row.account.code}`)).toEqual([
      '0:1', '1:11', '2:1100', '2:1120', '1:12', '2:1290', '0:5', '1:5950', '1:5990'
    ]);
    expect(rows.find((row) => row.account.code === '11')?.hasChildren).toBeTrue();
    expect(rows.find((row) => row.account.code === '1100')?.hasChildren).toBeFalse();
  });

  it('pliega una rama sin perder las demás', () => {
    const rows = buildAccountTree(plan, new Set(['g11']));
    expect(rows.map((row) => row.account.code)).toEqual(['1', '11', '12', '1290', '5', '5950', '5990']);
    expect(rows.find((row) => row.account.code === '11')?.expanded).toBeFalse();
  });

  it('busca por código o nombre y muestra los ancestros de cada coincidencia', () => {
    expect(buildAccountTree(plan, new Set(), 'provisión').map((row) => row.account.code))
      .toEqual(['1', '12', '1290']);
    // Buscar despliega aunque la rama estuviera plegada.
    expect(buildAccountTree(plan, new Set(['g11']), '1120').map((row) => row.account.code))
      .toEqual(['1', '11', '1120']);
    expect(buildAccountTree(plan, new Set(), 'no existe')).toEqual([]);
  });

  it('una cuenta cuyo padre no llegó se muestra como raíz, no desaparece', () => {
    const huerfana = cuenta({ id: 'x', code: '9999', parentId: 'no-esta', level: 3 });
    expect(buildAccountTree([huerfana]).map((row) => row.depth)).toEqual([0]);
  });

  it('las contracuentas se reconocen por su naturaleza, no por su clase', () => {
    expect(isContraAccount(plan.find((row) => row.code === '1290')!)).toBeTrue();
    expect(isContraAccount(plan.find((row) => row.code === '1100')!)).toBeFalse();
    expect(accountingNormalSideLabel('CREDIT')).toBe('Acreedora');
    expect(accountingNormalSideLabel('DEBIT')).toBe('Deudora');
    expect(accountingClassLabel('ASSET')).toBe('1 · Activo');
    expect(accountingClassLabel('EXPENSE')).toBe('5 · Gastos');
  });

  it('solo las agrupadoras activas son padre y solo las hojas activas reciben mapeos', () => {
    expect(accountingParentOptions(plan).map((row) => row.code)).toEqual(['1', '11', '12', '5']);
    expect(accountingPostableOptions(plan).map((row) => row.code)).toEqual(['1120', '1100', '1290', '5950']);
  });

  it('solo se ofrece borrar una cuenta propia que nunca se usó', () => {
    expect(isDeletableAccount(plan.find((row) => row.code === '5950')!)).toBeTrue();
    expect(isDeletableAccount(plan.find((row) => row.code === '1120')!)).toBeFalse();
    expect(isDeletableAccount({ ...plan.find((row) => row.code === '5950')!, hasMovements: true })).toBeFalse();
    expect(isDeletableAccount({ ...plan.find((row) => row.code === '5950')!, hasConfiguration: true })).toBeFalse();
    expect(isDeletableAccount({ ...plan.find((row) => row.code === '5950')!, hasChildren: true })).toBeFalse();
  });
});
