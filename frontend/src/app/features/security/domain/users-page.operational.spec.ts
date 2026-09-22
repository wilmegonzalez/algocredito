import {
  businessOfficerWithdrawalBlockers,
  memberCashPresentation,
  memberOperationalFunctions,
  memberPortfolioPresentation,
  memberPortfolioStatus,
  mergeTeamMember,
  operationalFunctionLabel,
  secondaryBranches
} from './users-page.operational';
import { replaceTeamMember } from './users-page.mappers';
import type { TeamMember } from '../models/security.models';

function member(overrides: Partial<TeamMember> = {}): TeamMember {
  return {
    id: 'm1',
    userId: 'u1',
    name: 'Ana Pérez',
    firstName: 'Ana',
    lastName: 'Pérez',
    username: 'ana',
    email: 'ana@example.test',
    role: 'CUSTOM',
    roleId: 'r1',
    roleCode: 'AUDITOR',
    roleName: 'Auditor',
    permissions: [],
    createdAt: '2026-01-01T00:00:00.000Z',
    isActive: true,
    mustChangePassword: false,
    mfaEnabled: false,
    bypassScheduleRestrictions: false,
    operationalType: 'GENERAL',
    ...overrides
  } as TeamMember;
}

describe('funciones operativas de usuarios', () => {
  it('General significa ausencia de función, no una función más', () => {
    expect(memberOperationalFunctions(member())).toEqual(['GENERAL']);
    expect(memberOperationalFunctions(member({ operationalType: 'CASHIER' })))
      .toEqual(['CASHIER']);
    expect(memberOperationalFunctions(member({
      operationalType: 'BUSINESS_OFFICER'
    }))).toEqual(['BUSINESS_OFFICER']);
  });

  it('solo muestra la función efectiva, incluso si queda estado histórico legado', () => {
    const functions = memberOperationalFunctions(member({
      operationalType: 'CASHIER', businessOfficerStatus: 'ACTIVE'
    }));

    expect(functions).toEqual(['CASHIER']);
    expect(functions).not.toContain('BUSINESS_OFFICER');
  });

  it('un perfil retirado deja de contar como función activa', () => {
    expect(memberOperationalFunctions(member({
      businessOfficerStatus: 'INACTIVE'
    }))).toEqual(['GENERAL']);
  });

  it('el rol nunca se muestra como función operativa', () => {
    const cobrador = member({
      roleCode: 'COLLECTOR',
      roleName: 'Cobrador',
      permissions: ['portfolio.assigned']
    });

    expect(memberOperationalFunctions(cobrador)).toEqual(['GENERAL']);
  });

  it('las etiquetas usan la denominación empresarial', () => {
    expect(operationalFunctionLabel('BUSINESS_OFFICER')).toBe('Oficial de negocios');
    expect(operationalFunctionLabel('CASH_OFFICER')).toBe('Oficial de caja');
    expect(operationalFunctionLabel('CASHIER')).toBe('Cajero');
    expect(operationalFunctionLabel('GENERAL')).toBe('General');
  });

  it('la sucursal principal no se repite entre las adicionales', () => {
    const withBranches = member({
      primaryBranchId: 'b1',
      branches: [
        { branchId: 'b1', branchName: 'Central', isPrimary: true },
        { branchId: 'b2', branchName: 'Norte', isPrimary: false }
      ]
    });

    expect(secondaryBranches(withBranches).map((b) => b.branchName))
      .toEqual(['Norte']);
  });

  it('sin la función, no hay estado de cartera: no es cero, es que no aplica', () => {
    expect(memberPortfolioStatus(member())).toBeNull();
    expect(memberPortfolioStatus(member({
      operationalType: 'BUSINESS_OFFICER', assignedClients: 0, assignedActiveLoans: 0
    }))).toEqual({ clients: 0, activeLoans: 0, empty: true });
    expect(memberPortfolioStatus(member({
      operationalType: 'BUSINESS_OFFICER', assignedClients: 4, assignedActiveLoans: 9
    }))).toEqual({ clients: 4, activeLoans: 9, empty: false });
  });

  it('distingue No aplica, Sin asignación y Caja activa', () => {
    expect(memberCashPresentation(member()).label).toBe('No aplica');
    expect(memberCashPresentation(member({ operationalType: 'CASHIER' })).label)
      .toBe('Sin asignación');
    expect(memberCashPresentation(member({
      operationalType: 'CASHIER', cashierStatus: 'ACTIVE'
    }))).toEqual({ kind: 'ACTIVE', label: 'Cajero activo', tone: 'POSITIVE' });
  });

  it('distingue No aplica, Sin cartera y cartera asignada', () => {
    expect(memberPortfolioPresentation(member()).label).toBe('No aplica');
    expect(memberPortfolioPresentation(member({
      operationalType: 'BUSINESS_OFFICER', assignedClients: 0, assignedActiveLoans: 0
    })).label).toBe('Sin cartera');
    expect(memberPortfolioPresentation(member({
      operationalType: 'BUSINESS_OFFICER', assignedClients: 3, assignedActiveLoans: 2
    })).label).toBe('3 clientes');
  });
});

describe('bloqueo del retiro de Oficial de negocios', () => {
  it('enumera exactamente lo que falta resolver', () => {
    expect(businessOfficerWithdrawalBlockers({
      clients: 12, activeLoans: 1, openPromises: 0, pendingFollowUps: 3
    })).toEqual([
      '12 clientes asignados',
      '1 préstamo activo asignado',
      '3 gestiones con seguimiento pendiente'
    ]);
  });

  it('sin cartera viva no hay nada que bloquee', () => {
    expect(businessOfficerWithdrawalBlockers({
      clients: 0, activeLoans: 0, openPromises: 0, pendingFollowUps: 0
    })).toEqual([]);
  });
});

describe('estado visual inmediatamente después de guardar', () => {
  const saved = member({
    primaryBranchId: 'b1',
    primaryBranchName: 'Central',
    branches: [
      { branchId: 'b1', branchName: 'Central', isPrimary: true },
      { branchId: 'b2', branchName: 'Norte', isPrimary: false }
    ],
    operationalType: 'CASHIER',
    cashBranchName: 'Central',
    cashierStatus: 'ACTIVE',
    assignedClients: 5,
    assignedActiveLoans: 8,
    incomeSequencePrefix: 'CJ',
    incomeSequenceNext: 42,
    egressSequencePrefix: 'EG',
    egressSequenceNext: 7,
    cashSessionStatus: 'OPEN',
    roles: [
      { roleId: 'r1', roleCode: 'AUDITOR', roleName: 'Auditor', isPrimary: true }
    ]
  });

  it('la fila del listado conserva todo el estado tras el guardado', () => {
    // El backend devuelve la fila canónica completa: sustituirla no puede
    // vaciar sucursales, funciones operativas ni estado de Caja.
    const canonical = { ...saved, name: 'Ana P. Rodríguez' };

    const [row] = replaceTeamMember([saved], canonical);

    expect(row.name).toBe('Ana P. Rodríguez');
    expect(row.primaryBranchName).toBe('Central');
    expect(secondaryBranches(row).map((b) => b.branchName)).toEqual(['Norte']);
    expect(memberOperationalFunctions(row)).toEqual(['CASHIER']);
    expect(row.cashierStatus).toBe('ACTIVE');
    expect(row.cashSessionStatus).toBe('OPEN');
    expect(row.incomeSequencePrefix).toBe('CJ');
    expect(row.incomeSequenceNext).toBe(42);
    expect(row.egressSequencePrefix).toBe('EG');
    expect(row.egressSequenceNext).toBe(7);
    expect(row.roles?.length).toBe(1);
    expect(row.isActive).toBeTrue();
  });

  it('una respuesta incompleta no borra lo que ya estaba en pantalla', () => {
    // Defensa en profundidad: aunque el backend devuelva la fila entera, un
    // campo que llegue ausente conserva su valor anterior en vez de dejar la
    // celda vacía hasta recargar el navegador.
    const partial = {
      id: 'm1', userId: 'u1', name: 'Ana Pérez', isActive: false
    } as unknown as TeamMember;

    const [row] = replaceTeamMember([saved], partial);

    expect(row.isActive).toBeFalse();
    expect(row.primaryBranchName).toBe('Central');
    expect(row.operationalType).toBe('CASHIER');
    expect(row.assignedClients).toBe(5);
    expect(row.assignedActiveLoans).toBe(8);
    expect(row.incomeSequenceNext).toBe(42);
  });

  it('la fusión respeta los valores nulos explícitos del backend', () => {
    // `null` es una respuesta: significa "ya no tiene". Solo `undefined`
    // (campo ausente) conserva el valor anterior.
    const merged = mergeTeamMember(saved, {
      ...saved, businessOfficerStatus: null, assignedClients: 0
    });

    expect(merged.businessOfficerStatus).toBeNull();
    expect(merged.assignedClients).toBe(0);
    expect(memberPortfolioStatus(merged)).toBeNull();
  });

  it('solo se actualiza la fila editada', () => {
    const other = member({ id: 'm2', userId: 'u2', name: 'Luis Gómez' });

    const rows = replaceTeamMember([saved, other], { ...saved, name: 'Cambiada' });

    expect(rows[0].name).toBe('Cambiada');
    expect(rows[1].name).toBe('Luis Gómez');
  });
});
