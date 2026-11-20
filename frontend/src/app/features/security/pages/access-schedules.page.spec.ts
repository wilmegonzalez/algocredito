import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { of } from 'rxjs';
import { AccessSchedulesPage } from './access-schedules.page';
import { SecurityApiService, type TeamRosterPage, type TeamRosterQuery } from '../data-access/security-api.service';
import { SessionService } from '../../../core/session.service';
import { ConfirmationService } from '../../../core/confirmation.service';
import { ToastService } from '../../../core/toast.service';
import type { TeamMember } from '../models/security.models';

/* Horarios: la asignación por usuario se busca y pagina en el servidor. */
const people = Array.from({ length: 60 }, (_, n) => ({
  id: `m-${n}`, userId: `u-${n}`, name: `Persona ${n + 1}`, email: `p${n}@empresa.test`,
  roleCode: 'CASHIER', roleName: 'Cajero', isActive: true
}) as TeamMember);
function server(query: TeamRosterQuery): TeamRosterPage {
  const hits = people.filter(m => m.name.includes(query.search.trim()));
  const start = (query.page - 1) * query.pageSize;
  return { items: hits.slice(start, start + query.pageSize), total: hits.length, page: query.page,
    pageSize: query.pageSize, counts: { ALL: 60, ACTIVE: 60, INACTIVE: 0, PENDING_PASSWORD: 0 } };
}

describe('Horarios de acceso: asignación por usuario', () => {
  let queries: TeamRosterQuery[];
  let fixture: ComponentFixture<AccessSchedulesPage>;
  const rows = () => (fixture.nativeElement as HTMLElement).querySelectorAll('.members-surface tbody tr');

  beforeEach(async () => {
    queries = [];
    TestBed.configureTestingModule({
      imports: [AccessSchedulesPage],
      providers: [
        { provide: SecurityApiService, useValue: {
          accessSchedules: () => of([]),
          users: () => { throw new Error('No debe pedir el censo completo'); },
          teamPage: (query: TeamRosterQuery) => { queries.push(query); return of(server(query)); }
        } },
        { provide: SessionService, useValue: {
          hasPermission: () => true, session: () => ({ roleCode: 'OWNER', organization: { timezone: 'America/Santo_Domingo' } })
        } },
        { provide: ConfirmationService, useValue: { ask: async () => false } },
        { provide: ToastService, useValue: { success: () => {}, error: () => {} } }
      ]
    });
    fixture = TestBed.createComponent(AccessSchedulesPage);
    fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
  });

  it('carga una página de 25 en lugar del censo y pagina en el servidor', () => {
    expect(queries).toEqual([{ page: 1, pageSize: 25, search: '', filter: '' }]);
    expect(rows().length).toBe(25);
    (fixture.nativeElement as HTMLElement).querySelector<HTMLButtonElement>('[aria-label="Ir a la página 3"]')!.click();
    fixture.detectChanges();
    expect(queries.at(-1)).toEqual({ page: 3, pageSize: 25, search: '', filter: '' });
    expect(rows().length).toBe(10);
  });

  it('busca con una pausa y vuelve a la primera página', async () => {
    fixture.componentInstance.setMemberPage(2);
    const input = (fixture.nativeElement as HTMLElement).querySelector<HTMLInputElement>('input[name=memberSearch]')!;
    input.value = 'Persona 4'; input.dispatchEvent(new Event('input'));
    input.value = 'Persona 42'; input.dispatchEvent(new Event('input'));
    await new Promise(r => setTimeout(r, 350)); fixture.detectChanges();
    expect(queries.at(-1)).toEqual({ page: 1, pageSize: 25, search: 'Persona 42', filter: '' });
    expect(queries.filter(q => q.search).length).toBe(1);
    expect(rows().length).toBe(1);
  });
});
