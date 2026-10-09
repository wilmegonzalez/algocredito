import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { of } from 'rxjs';
import { ReportsPage } from './reports.page';
import { ReportsApiService } from '../data-access/reports-api.service';
import { SessionService } from '../../../core/session.service';
import type { OperationalReport } from '../models/reports.models';

/*
 * Política 12.1: los clientes con nombre del resumen (ranking de morosos y
 * filtro por cliente) exigen `clients.view`. El backend no los envía sin él;
 * la pantalla no ofrece el filtro ni presenta la lista vacía como «sin atraso».
 */

function report(delinquent: OperationalReport['delinquentClients']): OperationalReport {
  return {
    organization: { name: 'Empresa', currency: 'DOP', timezone: 'America/Santo_Domingo' },
    period: { from: '2026-10-01', to: '2026-10-08', operationalDate: '2026-10-08' },
    dateBasis: [], portfolio: [], collections: [], cashFlow: [], reversals: [], loansByStatus: [],
    collectors: [], delinquentClients: delinquent, upcoming: [],
    options: { products: [], users: [], clients: delinquent.length ? [{ id: 'c1', name: 'Ana Pérez' }] : [] }
  } as unknown as OperationalReport;
}

async function render(permissions: string[], data: OperationalReport) {
  await TestBed.configureTestingModule({
    imports: [ReportsPage],
    providers: [
      provideRouter([]),
      { provide: ReportsApiService, useValue: { reports: () => of(data) } },
      {
        provide: SessionService,
        useValue: {
          session: () => ({ role: 'CUSTOM', user: { id: 'u1' } }),
          hasPermission: (key: string) => permissions.includes(key),
          hasRolePermission: (key: string) => permissions.includes(key),
          canWriteModule: () => true
        }
      }
    ]
  }).compileComponents();
  const fixture = TestBed.createComponent(ReportsPage);
  fixture.detectChanges();
  await fixture.whenStable();
  fixture.detectChanges();
  return fixture.nativeElement as HTMLElement;
}

describe('Reportes → clientes identificables según clients.view', () => {
  it('sin clients.view no ofrece filtro por cliente ni afirma que no hay atraso', async () => {
    const element = await render(['reports.view'], report([]));
    expect(element.querySelector('select[name="clientId"]')).toBeNull();
    expect(element.textContent).toContain('Necesitas permiso para ver clientes.');
    expect(element.textContent).not.toContain('No hay clientes con atraso.');
  });

  it('con clients.view muestra el filtro y el ranking que envía el servidor', async () => {
    const element = await render(['reports.view', 'clients.view'], report([
      { id: 'c1', name: 'Ana Pérez', loanId: 'l1', loanNumber: 'PRE-2026-000001', currency: 'DOP',
        oldestDueDate: '2026-09-18', daysOverdue: 20, overdue: '500.00' } as never
    ]));
    expect(element.querySelector('select[name="clientId"]')).not.toBeNull();
    expect(element.textContent).toContain('Ana Pérez');
    expect(element.textContent).not.toContain('Necesitas permiso para ver clientes.');
  });
});
