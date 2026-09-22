import { BranchSelectionService } from './branch-selection.service';
import type { BranchContextResponse } from '../shared/models/branch-context.models';

const context: BranchContextResponse = {
  mode: 'ALL',
  branchId: null,
  canViewAll: true,
  allowedBranchIds: ['main', 'north'],
  branches: [
    {
      id: 'main',
      code: 'PRINCIPAL',
      name: 'Principal',
      isMain: true, currency: 'DOP',
      isPrimary: true
    },
    {
      id: 'north',
      code: 'NORTE',
      name: 'Norte',
      isMain: false, currency: 'DOP',
      isPrimary: false
    }
  ]
};

describe('BranchSelectionService', () => {
  beforeEach(() => sessionStorage.clear());

  it('conserva una selección autorizada durante la sesión', () => {
    const first = new BranchSelectionService();
    first.prepareTenant('tenant-a');
    first.initialize(context, 'tenant-a');
    first.select('north');
    expect(first.headerValue()).toBe('north');

    const next = new BranchSelectionService();
    next.prepareTenant('tenant-a');
    next.initialize(context, 'tenant-a');
    expect(next.headerValue()).toBe('north');
  });

  it('rechaza una sucursal que no pertenece al contexto autorizado', () => {
    const service = new BranchSelectionService();
    service.prepareTenant('tenant-a');
    service.initialize(context, 'tenant-a');
    service.select('foreign');
    expect(service.headerValue()).toBe('ALL');
  });

  it('no permite Todas las sucursales sin permiso global', () => {
    const service = new BranchSelectionService();
    service.prepareTenant('tenant-b');
    service.initialize({
      ...context,
      mode: 'BRANCH',
      branchId: 'main',
      canViewAll: false
    }, 'tenant-b');
    service.select('ALL');
    expect(service.headerValue()).toBe('main');
  });
});
