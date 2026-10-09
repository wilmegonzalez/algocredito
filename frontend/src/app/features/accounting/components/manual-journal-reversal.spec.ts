import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { ManualJournalComponent } from './manual-journal.component';
import { SessionService } from '../../../core/session.service';
import { ConfirmationService } from '../../../core/confirmation.service';
import type { ManualEntry, ManualReversalRequest } from '../models/accounting.models';

/*
 * Reverso de asiento manual con dos personas (148): la tabla ofrece
 * «Solicitar reversión», muestra la pendiente y solo ofrece decidirla a quien
 * no la pidió, según `canDecide` del backend.
 */
const sessionStub = {
  session: () => ({ role: 'CUSTOM', user: { id: 'u1' } }),
  canWriteModule: () => true,
  moduleWriteMessage: () => '',
  hasRolePermission: () => true
};

const posted = (id: string): ManualEntry => ({
  id, entryType: 'MANUAL', status: 'POSTED', branchId: 'b1', branchName: 'Principal', accountingDate: '2026-09-26',
  description: `Asiento ${id}`, currency: 'DOP', version: 1, createdByUserId: 'u2', createdBy: 'Otra',
  postedBy: 'Yo', postedAt: null, journalEntryId: `j-${id}`, entryNumber: id.toUpperCase(), journalStatus: 'POSTED',
  reversedByEntryId: null, cancelReason: null, totalDebit: '100.00', totalCredit: '100.00', lineCount: 2
} as ManualEntry);

const pending = (manualEntryId: string, requestedByUserId: string, canDecide: boolean): ManualReversalRequest => ({
  id: `r-${manualEntryId}`, manualEntryId, branchId: 'b1', branchName: 'Principal', status: 'PENDING',
  reason: 'Gasto duplicado', accountingDate: null, requestedByUserId,
  requestedBy: requestedByUserId === 'u1' ? 'Yo' : 'Contable', requestedAt: '2026-09-27T10:00:00Z',
  decidedByUserId: null, decidedBy: null, decidedAt: null, decisionReason: null, reversalEntryId: null,
  entryDescription: 'Asiento', entryDate: '2026-09-26', currency: 'DOP', entryNumber: null, canDecide
});

describe('Contabilidad → reverso de asiento manual con dos personas', () => {
  let fixture: ComponentFixture<ManualJournalComponent>;
  let http: HttpTestingController;
  const rowOf = (text: string) => Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('tbody tr'))
    .find((row) => row.textContent?.includes(text)) as HTMLElement;
  const buttonIn = (row: HTMLElement, label: string) => Array.from(row.querySelectorAll('button'))
    .find((button) => button.textContent?.trim() === label) as HTMLButtonElement | undefined;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [ManualJournalComponent],
      providers: [
        provideHttpClient(), provideHttpClientTesting(), provideRouter([]),
        { provide: SessionService, useValue: sessionStub },
        { provide: ConfirmationService, useValue: { ask: () => Promise.resolve(true), askReason: () => Promise.resolve('No procede') } }
      ]
    }).compileComponents();
    fixture = TestBed.createComponent(ManualJournalComponent);
    fixture.autoDetectChanges(true);
    http = TestBed.inject(HttpTestingController);
  });

  async function render(requests: ManualReversalRequest[]) {
    http.expectOne((request) => request.url.endsWith('/accounting/manual-reversal-requests') && request.params.keys().length === 0
      ? false : request.url.includes('/accounting/manual-reversal-requests')).flush(requests);
    http.expectOne((request) => request.url.endsWith('/accounting/journal-entries'))
      .flush([posted('libre'), posted('ajena'), posted('mia')]);
    await fixture.whenStable();
  }

  it('sin solicitud ofrece pedirla; con ella, la pendiente y quién decide', async () => {
    await render([pending('ajena', 'u2', true), pending('mia', 'u1', false)]);
    expect(buttonIn(rowOf('Asiento libre'), 'Solicitar reversión')).toBeTruthy();
    expect(rowOf('Asiento libre').textContent).not.toContain('pendiente');
    const ajena = rowOf('Asiento ajena');
    expect(ajena.textContent).toContain('Reversión pendiente de aprobación · Contable');
    expect(buttonIn(ajena, 'Aprobar reversión')).toBeTruthy();
    expect(buttonIn(ajena, 'Rechazar')).toBeTruthy();
    const mia = rowOf('Asiento mia');
    expect(mia.textContent).toContain('Reversión pendiente de aprobación · Yo');
    expect(mia.textContent).toContain('La aprueba otra persona');
    expect(buttonIn(mia, 'Aprobar reversión')).toBeUndefined();
    expect(buttonIn(mia, 'Solicitar reversión')).toBeUndefined();
  });

  it('pedir crea la solicitud; aprobar y rechazar llaman a su decisión y recargan', async () => {
    await render([pending('ajena', 'u2', true)]);
    buttonIn(rowOf('Asiento libre'), 'Solicitar reversión')!.click();
    await fixture.whenStable();
    const asked = http.expectOne((request) => request.url.endsWith('/accounting/journal-entries/libre/reverse'));
    expect(asked.request.body).toEqual({ reason: 'No procede' });
    asked.flush(pending('libre', 'u1', false));
    await render([pending('ajena', 'u2', true), pending('libre', 'u1', false)]);

    buttonIn(rowOf('Asiento ajena'), 'Aprobar reversión')!.click();
    await fixture.whenStable();
    http.expectOne((request) => request.url.endsWith('/accounting/manual-reversal-requests/r-ajena/approve'))
      .flush({ ...pending('ajena', 'u2', false), status: 'APPROVED' });
    await render([pending('libre', 'u1', false)]);
    expect(rowOf('Asiento ajena').textContent).not.toContain('pendiente');
  });

  it('un rechazo del servidor se explica y la tabla se actualiza', async () => {
    await render([pending('ajena', 'u2', true)]);
    buttonIn(rowOf('Asiento ajena'), 'Rechazar')!.click();
    await fixture.whenStable();
    http.expectOne((request) => request.url.endsWith('/accounting/manual-reversal-requests/r-ajena/reject'))
      .flush({ code: 'ACCOUNTING_REVERSAL_REQUEST_DECIDED', message: 'Esta solicitud de reversión ya fue resuelta.' },
        { status: 409, statusText: 'Conflict' });
    await render([]);
    expect((fixture.nativeElement as HTMLElement).textContent).toContain('Esta solicitud de reversión ya fue resuelta.');
  });
});
