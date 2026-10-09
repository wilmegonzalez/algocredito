import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { ManualJournalComponent } from './manual-journal.component';
import { SessionService } from '../../../core/session.service';
import { ConfirmationService } from '../../../core/confirmation.service';
import { AccountingOverviewFacade } from '../application/accounting-overview.facade';
import type { ManualEntry } from '../models/accounting.models';

const sessionStub = {
  session: () => ({ role: 'CUSTOM', user: { id: 'u1' } }),
  canWriteModule: () => true,
  moduleWriteMessage: () => '',
  hasRolePermission: () => true
};

const entry = (id: string, createdByUserId: string, status: ManualEntry['status'], extra: Partial<ManualEntry> = {}): ManualEntry => ({
  id, entryType: 'MANUAL', status, branchId: 'b1', branchName: 'Principal', accountingDate: '2026-09-26',
  description: `Asiento ${id}`, currency: 'DOP', version: 1, createdByUserId, createdBy: createdByUserId === 'u1' ? 'Yo' : 'Otra',
  postedBy: null, postedAt: null, journalEntryId: null, entryNumber: null, journalStatus: null, reversedByEntryId: null,
  cancelReason: null, totalDebit: '100.00', totalCredit: '100.00', lineCount: 2, ...extra
});

describe('Contabilidad → Asientos manuales: maker-checker', () => {
  let fixture: ComponentFixture<ManualJournalComponent>;
  let http: HttpTestingController;
  const element = () => fixture.nativeElement as HTMLElement;
  const rowOf = (text: string) => Array.from(element().querySelectorAll('tbody tr')).find((row) => row.textContent?.includes(text)) as HTMLElement;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [ManualJournalComponent],
      providers: [
        provideHttpClient(), provideHttpClientTesting(), provideRouter([]),
        { provide: SessionService, useValue: sessionStub },
        { provide: ConfirmationService, useValue: { ask: () => Promise.resolve(true), askReason: () => Promise.resolve('Motivo de prueba') } }
      ]
    }).compileComponents();
    const facade = TestBed.inject(AccountingOverviewFacade);
    facade.branches = [{ id: 'b1', name: 'Principal' } as never];
    facade.accounts = [
      { id: 'a5300', code: '5300', name: 'Gastos administrativos', accountType: 'EXPENSE', accountClass: 'EXPENSE', isActive: true, allowsPosting: true, isPostable: true, controlledBy: null } as never,
      { id: 'a1101', code: '1101', name: 'Caja general', accountType: 'ASSET', accountClass: 'ASSET', isActive: true, allowsPosting: true, isPostable: true, controlledBy: null } as never
    ];
    fixture = TestBed.createComponent(ManualJournalComponent);
    fixture.autoDetectChanges(true);
    http = TestBed.inject(HttpTestingController);
  });

  it('quien preparó no asienta; otra persona sí; lo asentado solo se reversa', async () => {
    http.expectOne((request) => request.url.endsWith('/accounting/journal-entries')).flush([
      entry('mio', 'u1', 'DRAFT'),
      entry('ajeno', 'u2', 'DRAFT'),
      entry('hecho', 'u2', 'POSTED', { entryNumber: '42', journalStatus: 'POSTED', postedBy: 'Yo' })
    ]);
    await fixture.whenStable();
    expect(rowOf('Asiento mio').textContent).toContain('Lo asienta otra persona');
    expect(rowOf('Asiento mio').textContent).not.toContain('Asentar');
    expect(rowOf('Asiento ajeno').textContent).toContain('Asentar');
    expect(rowOf('Asiento hecho').textContent).toContain('Solicitar reversión');
    expect(rowOf('Asiento hecho').textContent).not.toContain('Editar');
  });

  it('el borrador muestra si cuadra y no se envía sin cuentas; se envía con clave de idempotencia', async () => {
    http.expectOne((request) => request.url.endsWith('/accounting/journal-entries')).flush([]);
    await fixture.whenStable();
    const component = fixture.componentInstance;
    component.openCreate('MANUAL');
    await fixture.whenStable();
    component.form.description = 'Pago de alquiler';
    component.updateLine(0, 'debit', '150');
    component.updateLine(1, 'credit', '100');
    await fixture.whenStable();
    expect(element().textContent).toContain('Diferencia 50.00');
    component.submit();
    await fixture.whenStable();
    expect(element().textContent).toContain('La línea 1 no tiene cuenta.');
    http.expectNone((request) => request.method === 'POST');

    component.updateLine(0, 'accountId', 'a5300');
    component.updateLine(1, 'accountId', 'a1101');
    component.updateLine(1, 'credit', '150');
    await fixture.whenStable();
    expect(element().textContent).toContain('Cuadra');
    component.submit();
    const post = http.expectOne((request) => request.method === 'POST' && request.url.endsWith('/accounting/journal-entries'));
    expect(post.request.headers.get('Idempotency-Key')).toBeTruthy();
    expect(post.request.body.lines).toEqual([
      { accountId: 'a5300', debit: '150', credit: '0', description: undefined },
      { accountId: 'a1101', debit: '0', credit: '150', description: undefined }
    ]);
  });
});
