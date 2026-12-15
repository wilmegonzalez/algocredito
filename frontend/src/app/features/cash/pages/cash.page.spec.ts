import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { NEVER } from 'rxjs';
import { OperationalContextService } from '../../../core/operational-context.service';
import { CashOverviewFacade } from '../application/cash-overview.facade';
import { CashSessionWorkflowFacade } from '../application/cash-session-workflow.facade';
import { CashVaultFacade } from '../application/cash-vault.facade';
import { CashPage } from './cash.page';

describe('Navegación de Caja y bóveda', () => {
  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [CashPage],
      providers: [
        provideRouter([{ path: 'caja', children: [] }]),
        { provide: OperationalContextService, useValue: {} }
      ]
    }).overrideComponent(CashPage, {
      set: {
        template: '',
        imports: [],
        providers: [
          { provide: CashOverviewFacade, useValue: {
            viewChanges: NEVER,
            sessionsLoaded: NEVER,
            cancelViewReads: jasmine.createSpy('cancelViewReads'),
            canRequestAudits: true,
            canManage: true,
            load: jasmine.createSpy('load'),
            loadReferenceData: jasmine.createSpy('loadReferenceData'),
            loadSessions: jasmine.createSpy('loadSessions'),
            loadSessionHistory: jasmine.createSpy('loadSessionHistory'),
            loadReconciliation: jasmine.createSpy('loadReconciliation'),
            loadCashManagement: jasmine.createSpy('loadCashManagement'),
            loadAdministration: jasmine.createSpy('loadAdministration')
          } },
          { provide: CashSessionWorkflowFacade, useValue: { cancelViewReads: jasmine.createSpy('cancelViewReads') } },
          { provide: CashVaultFacade, useValue: {
            viewChanges: NEVER,
            canManageVault: true,
            cancelViewReads: jasmine.createSpy('cancelViewReads'),
            pendingToConfirm: [],
            pendingSent: [],
            load: jasmine.createSpy('load'),
            loadPendingDeliveries: jasmine.createSpy('loadPendingDeliveries')
          } }
        ]
      }
    }).compileComponents();
  });

  it('abre el grupo desde el sidebar y conserva los enlaces anteriores por vista', async () => {
    const fixture = TestBed.createComponent(CashPage);
    fixture.detectChanges();
    const router = TestBed.inject(Router);

    await router.navigateByUrl('/caja?grupo=boveda');
    expect(fixture.componentInstance.activeSection).toBe('cash');
    expect(fixture.componentInstance.activeGroup.label).toBe('Bóveda y efectivo');
    expect(fixture.componentInstance.groupSections.map((section) => section.id)).toEqual(['cash']);

    await router.navigateByUrl('/caja?vista=administration');
    expect(fixture.componentInstance.activeSection).toBe('administration');
    expect(fixture.componentInstance.activeGroup.label).toBe('Administración');
  });

  it('actualiza URL y grupo al elegir una tarjeta de Caja', async () => {
    const fixture = TestBed.createComponent(CashPage);
    fixture.detectChanges();
    const router = TestBed.inject(Router);

    await router.navigateByUrl('/caja');
    fixture.componentInstance.selectSection('sessions');
    await fixture.whenStable();
    expect(router.url).toBe('/caja?grupo=caja&vista=sessions');
    expect(fixture.componentInstance.activeSection).toBe('sessions');
    expect(fixture.componentInstance.groupSections.map((section) => section.id))
      .toEqual(['operation', 'sessions', 'reconciliation']);
  });
});
