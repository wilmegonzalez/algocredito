import {
  visibleTeamColumnCount,
  visibleTeamColumns
} from './users-page.columns';
import type { TeamMember } from '../models/security.models';

/** Sucursal del miembro, con los campos que exige el modelo. */
function branch(isPrimary: boolean) {
  return {
    branchId: isPrimary ? 'b-principal' : 'b-secundaria',
    branchName: isPrimary ? 'Sucursal principal' : 'Santiago',
    isPrimary
  };
}

function member(over: Partial<TeamMember> = {}): TeamMember {
  return {
    id: 'm1',
    userId: 'u1',
    name: 'Ana',
    email: 'ana@empresa.do',
    username: 'ana',
    roleCode: 'CASHIER',
    operationalType: 'GENERAL',
    isActive: true,
    ...over
  } as TeamMember;
}

describe('columnas de Usuarios', () => {
  it('una empresa nueva enseña las dimensiones operativas aunque estén vacías', () => {
    const columns = visibleTeamColumns([member()]);
    expect(columns.primaryBranch).toBeTrue();
    expect(columns.otherBranches).toBeFalse();
    expect(columns.cashStatus).toBeTrue();
    expect(columns.portfolioStatus).toBeTrue();
    expect(columns.operationalFunctions).toBeTrue();
  });

  /**
   * El caso que motivó el cambio: un cajero no maneja cartera, así que la
   * columna solo repetiría «No recibe cartera» en cada fila.
   */
  it('sin oficiales de negocios conserva visible el estado de cartera', () => {
    const columns = visibleTeamColumns([member({ operationalType: 'CASHIER' })]);
    expect(columns.portfolioStatus).toBeTrue();
    // Caja sí, porque la empresa la usa y el cajero opera en ella.
    expect(columns.cashStatus).toBeTrue();
  });

  it('con un oficial de negocios activo sí se enseña la cartera', () => {
    const columns = visibleTeamColumns([
      member(),
      member({ id: 'm2', businessOfficerStatus: 'ACTIVE' })
    ]);
    expect(columns.portfolioStatus).toBeTrue();
  });

  it('un oficial de negocios retirado conserva la estructura de la tabla', () => {
    const columns = visibleTeamColumns([
      member({ businessOfficerStatus: 'INACTIVE' })
    ]);
    expect(columns.portfolioStatus).toBeTrue();
  });

  it('la sucursal aparece cuando los usuarios están repartidos', () => {
    const columns = visibleTeamColumns([
      member({ primaryBranchName: 'Sucursal principal' }),
      member({ id: 'm2', primaryBranchName: 'Santiago' })
    ]);
    expect(columns.primaryBranch).toBeTrue();
  });

  it('todos en la misma sucursal siguen viendo su sucursal asignada', () => {
    const columns = visibleTeamColumns([
      member({ primaryBranchName: 'Sucursal principal' }),
      member({ id: 'm2', primaryBranchName: 'Sucursal principal' })
    ]);
    expect(columns.primaryBranch).toBeTrue();
  });

  it('las sucursales adicionales aparecen solo si alguien tiene otra', () => {
    expect(
      visibleTeamColumns([member({ branches: [branch(true)] })])
        .otherBranches
    ).toBeFalse();
    expect(
      visibleTeamColumns([
        member({ branches: [branch(true), branch(false)] })
      ]).otherBranches
    ).toBeTrue();
  });

  it('las funciones operativas aparecen si alguien tiene una especializada', () => {
    expect(
      visibleTeamColumns([member({ operationalType: 'CASH_OFFICER' })])
        .operationalFunctions
    ).toBeTrue();
    // Oficial de negocios es un eje aparte y también cuenta.
    expect(
      visibleTeamColumns([member({ businessOfficerStatus: 'ACTIVE' })])
        .operationalFunctions
    ).toBeTrue();
    expect(visibleTeamColumns([member()]).operationalFunctions).toBeTrue();
  });

  it('el conteo cuadra con las columnas fijas más las visibles', () => {
    // Usuario, roles, estado y acciones siempre están.
    expect(visibleTeamColumnCount(visibleTeamColumns([member()])))
      .toBe(8);
    expect(
      visibleTeamColumnCount(visibleTeamColumns([
        member({
          businessOfficerStatus: 'ACTIVE',
          operationalType: 'CASHIER',
          primaryBranchName: 'Sucursal principal',
          branches: [branch(true), branch(false)]
        }),
        member({ id: 'm2', primaryBranchName: 'Santiago' })
      ]))
    ).toBe(9);
  });

  it('una empresa sin miembros conserva el encabezado operativo estable', () => {
    const columns = visibleTeamColumns([]);
    expect(columns).toEqual({
      primaryBranch: true,
      otherBranches: false,
      operationalFunctions: true,
      cashStatus: true,
      portfolioStatus: true
    });
  });
});
