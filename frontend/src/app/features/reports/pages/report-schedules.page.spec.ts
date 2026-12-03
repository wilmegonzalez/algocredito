import { TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { provideRouter } from '@angular/router';
import { of, Subject } from 'rxjs';
import { BranchSelectionService } from '../../../core/branch-selection.service';
import { SessionService } from '../../../core/session.service';
import { ReportsApiService } from '../data-access/reports-api.service';
import type { ReportSchedule, SchedulePage } from '../models/report-schedules.models';
import type { ReportDefinition } from '../models/reports.models';
import { ReportSchedulesPage } from './report-schedules.page';

const schedule: ReportSchedule = {
  id: 'schedule', report: 'CLIENTS', branchId: 'branch', nextAt: '2026-12-10T12:00:00Z',
  frequency: 'MONTHLY', startsOn: '2026-12-10', localTime: '08:00', timezone: 'America/Santo_Domingo',
  recipientCount: 1, formats: ['pdf'], status: 'ACTIVE'
};
const empty = { items: [], hasMore: false };

describe('Reportes programados', () => {
  function setup(list = of({ items: [schedule], hasMore: false })) {
    const session = signal({ currentSessionId: 'session-one', membershipId: 'member-one' });
    const selected = signal('ALL');
    const api = jasmine.createSpyObj<ReportsApiService>('ReportsApiService', [
      'catalog', 'scheduleOptions', 'schedules', 'scheduledFiles', 'runSchedule', 'createSchedule', 'createScheduleBatch'
    ]);
    const definition: ReportDefinition = {
      code: 'CLIENTS', category: 'CLIENTS', title: 'Maestro de clientes', description: '', icon: '',
      canExport: true, columns: [], supportsDateRange: true, supportsBranch: true, supportsProduct: false,
      supportsStatus: false, supportsUser: false, exportFormats: ['pdf', 'xlsx', 'csv']
    };
    api.catalog.and.returnValue(of({ categories: [], reports: [
      definition, { ...definition, code: 'ROS', title: 'ROS' }
    ] }));
    api.scheduleOptions.and.returnValue(of({ reports: ['CLIENTS'], recipients: [{ id: 'member', name: 'Ana' }] }));
    api.schedules.and.returnValue(list);
    api.scheduledFiles.and.returnValue(of(empty));
    api.runSchedule.and.returnValue(of({ runKey: 'manual' }));
    api.createSchedule.and.returnValue(of(schedule));
    api.createScheduleBatch.and.returnValue(of({ items: [schedule, { ...schedule, branchId: 'north' }] }));
    TestBed.configureTestingModule({ imports: [ReportSchedulesPage], providers: [
      provideRouter([]), { provide: ReportsApiService, useValue: api },
      { provide: SessionService, useValue: { session } },
      { provide: BranchSelectionService, useValue: { selected, context: signal({ branches: [{ id: 'branch', name: 'Centro' }, { id: 'north', name: 'Norte' }] }) } }
    ] });
    const fixture = TestBed.createComponent(ReportSchedulesPage);
    fixture.detectChanges();
    fixture.detectChanges();
    return { fixture, api, session, selected };
  }

  it('presenta el listado, autoriza el catálogo y abre el historial al ejecutar', () => {
    const { fixture, api } = setup();
    const page = fixture.componentInstance;
    expect(fixture.nativeElement.textContent).toContain('Maestro de clientes');
    expect(page.reports().map(report => report.code)).toEqual(['CLIENTS']);
    page.run(schedule);
    expect(api.runSchedule).toHaveBeenCalledWith(schedule.id, jasmine.any(String));
    expect(api.scheduledFiles).toHaveBeenCalledWith(schedule.id, 0);
    expect(page.success()).toBe('Ejecución solicitada.');
  });

  it('envía filtros, fecha, zona, formatos y destinatarios elegidos', () => {
    const { fixture, api } = setup();
    const page = fixture.componentInstance;
    page.openForm();
    page.form.report = 'CLIENTS';
    page.form.startsOn = '2026-12-01';
    page.form.timezone = 'America/Santo_Domingo';
    page.form.filters = { search: 'Prueba' };
    page.updateScope(false);
    page.togglePerson(page.people()[0]);
    page.toggleFormat('xlsx');
    page.save();
    expect(api.createSchedule).toHaveBeenCalledWith(jasmine.objectContaining({
      report: 'CLIENTS', branchId: 'branch', filters: { search: 'Prueba' }, timezone: 'America/Santo_Domingo',
      formats: ['pdf', 'xlsx'], recipientIds: ['member']
    }), jasmine.any(String));
    expect(page.formOpen()).toBeFalse();
  });

  it('revalida destinatarios al cambiar el conjunto de sucursales y crea el lote', () => {
    const { fixture, api } = setup();
    const page = fixture.componentInstance;
    page.openForm();
    page.form.report = 'CLIENTS';
    page.form.startsOn = '2026-12-01';
    page.updateScope(false);
    page.togglePerson(page.people()[0]);
    page.toggleBranch('north');
    expect(page.selected).toEqual([]);
    expect(api.scheduleOptions).toHaveBeenCalledWith(['branch', 'north'], 'CLIENTS', '');
    page.togglePerson(page.people()[0]);
    page.save();
    expect(api.createScheduleBatch).toHaveBeenCalledWith(jasmine.objectContaining({
      report: 'CLIENTS', branchIds: ['branch', 'north'], recipientIds: ['member']
    }), jasmine.any(String));
    expect(api.createSchedule).not.toHaveBeenCalled();
  });

  it('descarta respuestas tardías al cambiar de empresa', () => {
    const response = new Subject<SchedulePage<ReportSchedule>>();
    const { fixture, api, session } = setup(response);
    api.schedules.and.returnValue(of(empty));
    session.set({ currentSessionId: 'session-two', membershipId: 'member-two' });
    response.next({ items: [schedule], hasMore: true });
    fixture.detectChanges();
    expect(fixture.componentInstance.schedules()).toEqual([]);
  });
});
