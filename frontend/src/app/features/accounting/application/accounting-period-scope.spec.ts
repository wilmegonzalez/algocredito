import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { BranchSelectionService } from '../../../core/branch-selection.service';
import { SessionService } from '../../../core/session.service';
import { AccountingApiService } from '../data-access/accounting-api.service';
import { AccountingOverviewFacade } from './accounting-overview.facade';
import { OrganizationApiService } from '../../organization/data-access/organization-api.service';

/** Cerrar un período afecta a toda la empresa: no se ofrece con acceso a una sola sucursal. */
describe('AccountingOverviewFacade: cierre de período y sucursales', () => {
  function facade(canViewAll: boolean | null, permissions: string[] = ['accounting.period.manage']): AccountingOverviewFacade {
    const context = signal(canViewAll === null ? null : { canViewAll });
    TestBed.configureTestingModule({
      providers: [
        AccountingOverviewFacade,
        { provide: BranchSelectionService, useValue: { context } },
        { provide: AccountingApiService, useValue: {} },
        { provide: OrganizationApiService, useValue: {} },
        { provide: SessionService, useValue: {
          session: () => ({ role: 'CUSTOM' }), canWriteModule: () => true,
          hasRolePermission: (key: string) => permissions.includes(key)
        } }
      ]
    });
    return TestBed.inject(AccountingOverviewFacade);
  }

  it('no ofrece cerrar a quien solo accede a una sucursal, pero conserva el resto del permiso', () => {
    const value = facade(false);
    expect(value.mayClosePeriods).toBeFalse();
    expect(value.canClosePeriods).toBeFalse();
    expect(value.canManagePeriods).toBeTrue();
  });

  it('no ofrece reabrir a quien solo accede a una sucursal, aunque tenga el permiso', () => {
    expect(facade(false, ['accounting.period.reopen']).canReopenPeriods).toBeFalse();
  });

  it('ofrece reabrir con acceso a todas las sucursales y el permiso', () => {
    expect(facade(true, ['accounting.period.reopen']).canReopenPeriods).toBeTrue();
  });

  it('lo ofrece con acceso a todas las sucursales', () => {
    expect(facade(true).canClosePeriods).toBeTrue();
  });

  it('solo muestra quién cerró y por qué con acceso a todas las sucursales', () => {
    expect(facade(false).canSeePeriodDetails).toBeFalse();
  });

  it('con acceso a todas las sucursales conserva quién cerró y por qué', () => {
    expect(facade(true).canSeePeriodDetails).toBeTrue();
  });

  it('sin contexto cargado no se adelanta al backend, que es quien decide', () => {
    expect(facade(null).mayClosePeriods).toBeTrue();
  });

  it('sin permiso de períodos no lo ofrece aunque vea todas las sucursales', () => {
    expect(facade(true, []).mayClosePeriods).toBeFalse();
  });
});
