import { Component } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { FormsModule, NgForm } from '@angular/forms';
import { of, Subject, type Observable } from 'rxjs';
import { MemberPickerComponent } from './member-picker.component';
import { SecurityApiService, type TeamRosterPage, type TeamRosterQuery } from '../data-access/security-api.service';
import type { TeamMember } from '../models/security.models';

const person = (n: number): TeamMember => ({
  id: `m-${n}`, userId: `u-${n}`, name: `Persona ${n}`, roleName: 'Cajero', isActive: true
}) as TeamMember;
const everyone = Array.from({ length: 60 }, (_, n) => person(n + 1));
function server(query: TeamRosterQuery): TeamRosterPage {
  const hits = everyone.filter(m => m.name.toLowerCase().includes(query.search.trim().toLowerCase()));
  const start = (query.page - 1) * query.pageSize;
  return { items: hits.slice(start, start + query.pageSize), total: hits.length, page: query.page,
    pageSize: query.pageSize, counts: { ALL: 60, ACTIVE: 60, INACTIVE: 0, PENDING_PASSWORD: 0 } };
}

@Component({
  standalone: true,
  imports: [FormsModule, MemberPickerComponent],
  template: `<form #form="ngForm"><app-member-picker name="cashierUserId" label="Cajero"
    [(ngModel)]="value" required /></form>`
})
class HostComponent { value = ''; }

describe('MemberPickerComponent', () => {
  let queries: TeamRosterQuery[];
  let respond: (query: TeamRosterQuery) => Observable<TeamRosterPage>;
  let fixture: ComponentFixture<HostComponent>;
  const el = () => fixture.nativeElement as HTMLElement;
  const settle = async () => { await new Promise(r => setTimeout(r, 350)); fixture.detectChanges(); };

  beforeEach(() => {
    queries = [];
    respond = query => of(server(query));
    TestBed.configureTestingModule({
      imports: [HostComponent],
      providers: [{ provide: SecurityApiService, useValue: {
        teamPage: (query: TeamRosterQuery) => { queries.push(query); return respond(query); },
        memberByUserId: (userId: string) => of(everyone.filter(m => m.userId === userId))
      } }]
    });
    fixture = TestBed.createComponent(HostComponent);
  });

  it('pide 25 personas activas, no el censo, y pagina con Anteriores/Más', async () => {
    fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
    expect(queries).toEqual([{ page: 1, pageSize: 25, search: '', filter: 'ACTIVE' }]);
    expect(el().querySelectorAll('select option').length).toBe(26);
    expect(el().textContent).toContain('1–25 de 60');
    ([...el().querySelectorAll('button')].find(b => b.textContent?.includes('Más')) as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(queries.at(-1)?.page).toBe(2);
    expect(el().textContent).toContain('26–50 de 60');
  });

  it('busca con pausa y descarta una respuesta tardía', async () => {
    fixture.detectChanges();
    const slow = new Subject<TeamRosterPage>();
    respond = query => query.search === 'Persona 1' ? slow : of(server(query));
    const input = el().querySelector('input')!;
    input.value = 'Persona 1'; input.dispatchEvent(new Event('input')); await settle();
    input.value = 'Persona 59'; input.dispatchEvent(new Event('input')); await settle();
    expect(queries.filter(q => q.search).map(q => q.search)).toEqual(['Persona 1', 'Persona 59']);
    slow.next(server({ page: 1, pageSize: 25, search: 'Persona 1', filter: 'ACTIVE' }));
    fixture.detectChanges();
    expect([...el().querySelectorAll('select option')].map(o => o.textContent?.trim())).toContain('Persona 59 · Cajero');
    expect(el().textContent).toContain('1–1 de 1');
  });

  it('entrega el userId al formulario y respeta required', async () => {
    fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
    const form = fixture.debugElement.children[0].injector.get(NgForm);
    expect(form.valid).toBeFalse();
    const select = el().querySelector('select')!;
    select.value = select.options[3].value; select.dispatchEvent(new Event('change'));
    fixture.detectChanges(); await fixture.whenStable();
    expect(fixture.componentInstance.value).toBe('u-3');
    expect(form.valid).toBeTrue();
  });

  it('un valor recuperado fuera de la página conserva su nombre', async () => {
    fixture.componentInstance.value = 'u-55';
    for (let n = 0; n < 3; n++) { fixture.detectChanges(); await fixture.whenStable(); }
    fixture.detectChanges();
    const options = [...el().querySelectorAll('select option')].map(o => o.textContent?.trim());
    expect(options[1]).toBe('Persona 55');
    expect(el().querySelector('select')!.value).toBe('u-55');
  });
});
