import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { of, Subject, throwError } from 'rxjs';
import { WorkInboxPage } from './work-inbox.page';
import { OperationsApiService } from '../data-access/operations-api.service';
import { TasksBadgeService } from '../application/tasks-badge.service';
import { ToastService } from '../../../core/toast.service';
import type { UnifiedTask, UnifiedTasks } from '../models/operations.models';

/**
 * La pantalla pinta lo que el servidor decide: una fila por tarea con tipo,
 * entidad, vencimiento, estado y acción directa. Aquí se prueba que cada
 * dato llega a su sitio, que la acción abre el expediente y no una lista,
 * que completar usa el flujo de agenda y que el contador se alinea.
 */
describe('WorkInboxPage (Mis tareas)', () => {
  const task = (overrides: Partial<UnifiedTask>): UnifiedTask => ({
    id: 'X:1', code: 'X', kindLabel: 'Tarea', title: 'Algo', subtitle: null, entityKind: 'LOAN', entityId: '1',
    clientName: null, loanNumber: null, branchName: null, priority: 'NORMAL', dueDate: null, daysOverdue: null,
    status: 'PENDING', amount: null, currency: null, action: { label: 'Ver', route: '/prestamos/1' }, requiresAction: true,
    ...overrides
  });
  const items: UnifiedTask[] = [
    task({ id: 'BROKEN_PROMISES:p1', code: 'BROKEN_PROMISES', kindLabel: 'Promesa de pago', title: 'Juan Pérez', subtitle: 'PR-00125 · Sucursal Principal', priority: 'CRITICAL', dueDate: '2026-09-18', daysOverdue: 0, status: 'URGENT', amount: 2500, currency: 'DOP', action: { label: 'Revisar', route: '/cobranza', query: { buscar: 'PR-00125' } } }),
    task({ id: 'CASH_SESSION_TO_CLOSE:s2', code: 'CASH_SESSION_TO_CLOSE', kindLabel: 'Cierre de caja', title: 'Caja 02 · CAJ-0002', subtitle: 'Sucursal Principal', priority: 'CRITICAL', dueDate: '2026-09-17', daysOverdue: 1, status: 'OVERDUE', action: { label: 'Cerrar', route: '/caja', query: { sesion: 's2' } } }),
    task({ id: 'LOANS_PENDING_DOCUMENTS:l3', code: 'LOANS_PENDING_DOCUMENTS', kindLabel: 'Documento faltante', title: 'María Gómez', subtitle: 'PR-00126 · Norte', priority: 'HIGH', action: { label: 'Completar', route: '/prestamos/l3' } }),
    task({ id: 'AGENDA_TASK:t4', code: 'AGENDA_TASK', kindLabel: 'Visita', title: 'Visitar a Ana', entityKind: 'AGENDA_TASK', entityId: 't4', dueDate: '2026-09-18', daysOverdue: 0, status: 'URGENT', completable: true, action: { label: 'Completar', route: '/clientes/c4' } })
  ];
  const response = (overrides: Partial<UnifiedTasks> = {}): UnifiedTasks => ({
    operationalDate: '2026-09-18', filter: 'ALL', mine: true, items,
    counts: { all: 4, pending: 1, urgent: 2, overdue: 1, completed: 0 }, actionable: 4, urgent: 3,
    ...overrides
  });

  let tasksSpy: jasmine.Spy;
  let completeSpy: jasmine.Spy;
  let badgeSet: jasmine.Spy;
  let badgeRefresh: jasmine.Spy;

  async function mount(result: UnifiedTasks | Error = response()): Promise<ComponentFixture<WorkInboxPage>> {
    tasksSpy = jasmine.createSpy('tasks').and.callFake(() => result instanceof Error ? throwError(() => ({ status: 500 })) : of(result));
    completeSpy = jasmine.createSpy('completeAgendaTask').and.returnValue(of({}));
    badgeSet = jasmine.createSpy('set');
    badgeRefresh = jasmine.createSpy('refreshNow');
    await TestBed.configureTestingModule({
      imports: [WorkInboxPage],
      providers: [
        provideRouter([]),
        { provide: OperationsApiService, useValue: { tasks: tasksSpy, completeAgendaTask: completeSpy } },
        { provide: TasksBadgeService, useValue: { set: badgeSet, refreshNow: badgeRefresh, actionable: () => 0, urgent: () => 0 } },
        { provide: ToastService, useValue: { success: () => undefined, error: () => undefined } }
      ]
    }).compileComponents();
    const fixture = TestBed.createComponent(WorkInboxPage);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    return fixture;
  }

  const text = (fixture: ComponentFixture<WorkInboxPage>) => fixture.nativeElement.textContent as string;

  it('cada tarea muestra tipo, entidad, vencimiento, estado y su acción', async () => {
    const fixture = await mount();
    const content = text(fixture);
    expect(content).toContain('Promesa de pago');
    expect(content).toContain('Juan Pérez');
    expect(content).toContain('PR-00125 · Sucursal Principal');
    expect(content).toContain('2,500.00');
    expect(content).toContain('Vence hoy');
    expect(content).toContain('Urgente');
    expect(content).toContain('Prioridad Crítica');
    expect(content).toContain('Cierre de caja');
    expect(content).toContain('Venció hace 1 día');
    expect(content).toContain('Vencida');
    expect(content).toContain('Documento faltante');
  });

  it('la acción abre el expediente, no una lista genérica', async () => {
    const fixture = await mount();
    const links = Array.from(fixture.nativeElement.querySelectorAll('a.button')) as HTMLAnchorElement[];
    const revisar = links.find((link) => link.textContent?.trim() === 'Revisar');
    expect(revisar?.getAttribute('href')).toBe('/cobranza?buscar=PR-00125');
    const cerrar = links.find((link) => link.textContent?.trim() === 'Cerrar');
    expect(cerrar?.getAttribute('href')).toBe('/caja?sesion=s2');
    const completar = links.find((link) => link.textContent?.trim() === 'Completar');
    expect(completar?.getAttribute('href')).toBe('/prestamos/l3');
  });

  it('las pestañas piden el filtro al servidor y muestran sus totales', async () => {
    const fixture = await mount();
    expect(tasksSpy).toHaveBeenCalledWith({ filter: 'ALL', mine: true });
    const tabs = Array.from(fixture.nativeElement.querySelectorAll('.filter-tabs button')) as HTMLButtonElement[];
    expect(tabs.map((tab) => tab.textContent?.replace(/\s+/g, ' ').trim())).toEqual([
      'Todas 4', 'Pendientes 1', 'Urgentes 2', 'Vencidas 1', 'Completadas'
    ]);
    tabs[3].click();
    fixture.detectChanges();
    expect(tasksSpy).toHaveBeenCalledWith({ filter: 'OVERDUE', mine: true });
  });

  it('una tarea de agenda se completa desde aquí por su flujo canónico y se recarga', async () => {
    const fixture = await mount();
    const button = Array.from(fixture.nativeElement.querySelectorAll('button')) as HTMLButtonElement[];
    const completar = button.find((item) => item.textContent?.trim() === 'Completar');
    expect(completar).toBeTruthy();
    completar!.click();
    fixture.detectChanges();
    await fixture.whenStable();
    expect(completeSpy).toHaveBeenCalledOnceWith('t4');
    expect(tasksSpy).toHaveBeenCalledTimes(2);
    expect(badgeRefresh).toHaveBeenCalledTimes(1);
  });

  it('si otra persona ya la cerró, la lista vuelve a lo que dice el servidor', async () => {
    const fixture = await mount();
    completeSpy.and.returnValue(throwError(() => ({ status: 409, error: { message: 'La tarea ya no está pendiente.' } })));
    fixture.componentInstance.complete(items[3]);
    fixture.detectChanges();
    expect(tasksSpy).toHaveBeenCalledTimes(2);
    expect(badgeRefresh).toHaveBeenCalledTimes(1);
    // Un fallo de red no recarga: puede reintentarse sin perder lo visible.
    completeSpy.and.returnValue(throwError(() => ({ status: 0 })));
    fixture.componentInstance.complete(items[3]);
    expect(tasksSpy).toHaveBeenCalledTimes(2);
  });

  it('una respuesta tardía de otro filtro no reemplaza la lista vigente', async () => {
    const fixture = await mount();
    const late = new Subject<UnifiedTasks>();
    tasksSpy.and.returnValues(late, of(response({ filter: 'OVERDUE', items: [items[1]] })));
    fixture.componentInstance.setFilter('URGENT');
    fixture.componentInstance.setFilter('OVERDUE');
    expect(late.observed).toBeFalse();
    late.next(response({ filter: 'URGENT', items: [items[0]] }));
    fixture.detectChanges();
    expect(fixture.componentInstance.tasks?.filter).toBe('OVERDUE');
    expect(text(fixture)).toContain('Cierre de caja');
    expect(text(fixture)).not.toContain('Juan Pérez');
  });

  it('el contador global se alinea con la lista cuando se mira todo el alcance', async () => {
    const fixture = await mount();
    expect(badgeSet).not.toHaveBeenCalled();
    fixture.componentInstance.setMine(false);
    fixture.detectChanges();
    expect(badgeSet).toHaveBeenCalledWith(4, 3);
  });

  it('vacío y error se explican y se puede reintentar', async () => {
    const empty = await mount(response({ items: [], counts: { all: 0, pending: 0, urgent: 0, overdue: 0, completed: 0 }, actionable: 0, urgent: 0 }));
    expect(text(empty)).toContain('Tu cartera está al día');
    expect(text(empty)).toContain('Ver todo mi alcance');

    TestBed.resetTestingModule();
    const failed = await mount(new Error('x'));
    expect(text(failed)).toContain('No pudimos cargar tus tareas');
    expect(text(failed)).toContain('Reintentar');
  });

  it('en pantalla estrecha cada fila se apila sin perder la acción', async () => {
    const fixture = await mount();
    const row = fixture.nativeElement.querySelector('.task-row') as HTMLElement;
    expect(getComputedStyle(row).display).toBe('grid');
    const action = row.querySelector('.task-action') as HTMLElement;
    expect(action).toBeTruthy();
    expect(getComputedStyle(action).display).toBe('flex');
  });
});
