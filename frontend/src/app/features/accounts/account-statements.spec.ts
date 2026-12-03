import { ChangeDetectorRef } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { of, Subject, throwError } from 'rxjs';
import { SessionService } from '../../core/session.service';
import { ToastService } from '../../core/toast.service';
import { AccountsApi } from './accounts-api.service';
import type { IssuedStatement, StatementView } from './accounts.models';
import { AccountStatementsComponent } from './components/account-statements.component';

/** Fase 2D (168): la pantalla presenta lo que calcula el servidor y no inventa movimientos. */
function view(overrides: Partial<StatementView> = {}): StatementView {
  return { accountId: 'acc-1', accountNumber: 'AHO-2026-000001', currency: 'DOP', status: 'ACTIVE', today: '2026-10-20',
    period: { from: '2026-10-01', to: '2026-10-20' },
    summary: { openingBalance: '1000.00', totalCredits: '5000.00', totalDebits: '2000.00', closingBalance: '4000.00',
      movementCount: 2, creditCount: 1, debitCount: 1 },
    filtered: null,
    items: [
      { id: 'm1', sequence: '1', operationalDate: '2026-10-05', recordedAt: '2026-10-05 09:10', movementType: 'CASH_DEPOSIT',
        kind: 'DEPOSIT', concept: 'Depósito en efectivo', direction: 'CREDIT', voucher: 'MOV-2026-000001', cashOperation: 'CJ-000001',
        credit: '5000.00', debit: null, balanceAfter: '6000.00', original: null,
        reversedBy: { movementId: 'm2', voucher: 'MOV-2026-000002', operationalDate: '2026-10-06' } },
      { id: 'm2', sequence: '2', operationalDate: '2026-10-06', recordedAt: '2026-10-06 11:00', movementType: 'CASH_DEPOSIT',
        kind: 'DEPOSIT_REVERSAL', concept: 'Reverso de depósito', direction: 'DEBIT', voucher: 'MOV-2026-000002', cashOperation: 'EG-000001',
        credit: null, debit: '2000.00', balanceAfter: '4000.00',
        original: { movementId: 'm1', voucher: 'MOV-2026-000001', operationalDate: '2026-10-05' }, reversedBy: null }
    ],
    total: 2, page: 1, pageSize: 25, issuable: true, maxMovements: 2000, balanceBasis: 'LEDGER_BY_OPERATIONAL_DATE',
    availableBalanceHistorical: false, ...overrides };
}
const issued: IssuedStatement = { id: 's-1', statementNumber: 'EDC-2026-000001', accountId: 'acc-1', periodFrom: '2026-10-01',
  periodTo: '2026-10-20', currency: 'DOP', openingBalance: '1000.00', totalCredits: '5000.00', totalDebits: '2000.00',
  closingBalance: '4000.00', movementCount: 2, templateVersion: 'ACCOUNT_STATEMENT_V1', snapshotSha256: 'a'.repeat(64),
  documentSha256: 'b'.repeat(64), documentPages: 1, documentBytes: 4000, issuedVia: 'STAFF', issuedAt: '2026-10-20T14:00:00Z' };

describe('Cuentas de Clientes — estados de cuenta', () => {
  let api: jasmine.SpyObj<AccountsApi>;
  const toast = { success: jasmine.createSpy('success'), error: jasmine.createSpy('error'), info: jasmine.createSpy('info') };
  function mount(inputs: { canIssue?: boolean; self?: boolean } = {}) {
    const f = TestBed.createComponent(AccountStatementsComponent);
    f.componentRef.setInput('accountId', 'acc-1');
    f.componentRef.setInput('currency', 'DOP');
    f.componentRef.setInput('canIssue', inputs.canIssue ?? true);
    f.componentRef.setInput('self', inputs.self ?? false);
    f.detectChanges();
    return f;
  }
  const refresh = (f: ReturnType<typeof mount>) => { f.componentRef.injector.get(ChangeDetectorRef).markForCheck(); f.detectChanges(); };
  const text = (f: ReturnType<typeof mount>, id: string) => (f.nativeElement.querySelector(`[data-testid="${id}"]`)?.textContent ?? '') as string;

  let canExport = false;
  beforeEach(() => {
    canExport = false;
    api = jasmine.createSpyObj<AccountsApi>('AccountsApi', ['statement', 'issuedStatements', 'issueStatement', 'statementPdf', 'statementData']);
    api.statement.and.returnValue(of(view()));
    api.issuedStatements.and.returnValue(of({ items: [], total: 0, page: 1, pageSize: 10 }));
    toast.success.calls.reset(); toast.error.calls.reset();
    TestBed.configureTestingModule({ imports: [AccountStatementsComponent], providers: [provideRouter([]),
      { provide: AccountsApi, useValue: api }, { provide: ToastService, useValue: toast },
      { provide: SessionService, useValue: { hasPermission: () => canExport } }] });
  });
  afterEach(() => TestBed.resetTestingModule());

  it('consulta sin período: adopta el que propone el servidor y muestra sus saldos y movimientos', () => {
    const f = mount();
    expect(api.statement).toHaveBeenCalledWith('acc-1', jasmine.objectContaining({ from: '', to: '', page: 1 }), false);
    expect(f.componentInstance.filters.from).toBe('2026-10-01');
    expect(f.componentInstance.filters.to).toBe('2026-10-20');
    expect(text(f, 'statement-opening')).toContain('1,000.00 DOP');
    expect(text(f, 'statement-closing')).toContain('4,000.00 DOP');
    const rows = f.nativeElement.querySelectorAll('[data-testid="statement-row"]');
    expect(rows.length).toBe(2);
    expect(rows[1].textContent).toContain('Reverso de depósito');
    expect(rows[1].textContent).toContain('Revierte MOV-2026-000001 del 05/10/2026');
    expect(rows[0].textContent).toContain('Reversado por MOV-2026-000002');
    expect(rows[0].textContent).toContain('CJ-000001');
  });

  it('período sin movimientos: lo dice, sin filas inventadas', () => {
    api.statement.and.returnValue(of(view({ items: [], total: 0, summary: { ...view().summary, totalCredits: '0.00', totalDebits: '0.00',
      closingBalance: '1000.00', movementCount: 0, creditCount: 0, debitCount: 0 } })));
    const f = mount();
    expect(f.nativeElement.querySelectorAll('[data-testid="statement-row"]').length).toBe(0);
    expect(text(f, 'statement-empty')).toContain('Sin movimientos en el período');
  });

  it('sin permiso de emisión no hay botón; con permiso emite el período completo y conserva la clave al reintentar', () => {
    const blocked = mount({ canIssue: false });
    expect(blocked.nativeElement.querySelector('[data-testid="statement-generate"]')).toBeNull();
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({ imports: [AccountStatementsComponent], providers: [provideRouter([]),
      { provide: AccountsApi, useValue: api }, { provide: ToastService, useValue: toast },
      { provide: SessionService, useValue: { hasPermission: () => canExport } }] });
    const f = mount();
    const listed = api.issuedStatements.calls.count();
    const c = f.componentInstance;
    c.filters.direction = 'DEBIT';
    const pending = new Subject<IssuedStatement>();
    api.issueStatement.and.returnValue(pending);
    c.generate();
    refresh(f);
    expect(text(f, 'statement-generating')).toContain('Generando documento');
    pending.error({ status: 0 });
    refresh(f);
    expect(f.nativeElement.querySelector('[data-testid="statement-generation-error"]')).not.toBeNull();
    api.issueStatement.and.returnValue(of(issued));
    c.generate();
    refresh(f);
    const calls = api.issueStatement.calls.allArgs();
    expect(calls[0]!.slice(0, 3)).toEqual(['acc-1', '2026-10-01', '2026-10-20']);
    expect(calls[1]![3]).toBe(calls[0]![3]);
    expect(text(f, 'statement-generated')).toContain('EDC-2026-000001');
    expect(api.issuedStatements.calls.count()).toBe(listed + 1, 'la lista se actualiza tras emitir');
  });

  it('un período con demasiados movimientos no ofrece emitir', () => {
    api.statement.and.returnValue(of(view({ issuable: false })));
    const f = mount();
    expect(f.nativeElement.querySelector('[data-testid="statement-generate"]')).toBeNull();
    expect(f.nativeElement.textContent).toContain('divídelo para emitir');
  });

  it('acceso denegado o cuenta ajena: aviso claro sin datos', () => {
    api.statement.and.returnValue(throwError(() => ({ status: 404 })));
    const f = mount({ self: true });
    expect(text(f, 'statement-denied')).toContain('no está disponible');
    expect(f.nativeElement.querySelector('[data-testid="statement-summary"]')).toBeNull();
    expect(api.statement.calls.mostRecent().args[2]).toBeTrue();
  });

  it('descargar e imprimir piden el PDF verificado por el servidor', () => {
    api.issuedStatements.and.returnValue(of({ items: [issued], total: 1, page: 1, pageSize: 10 }));
    api.statementPdf.and.returnValue(of(new Blob(['%PDF-1.4'], { type: 'application/pdf' })));
    spyOn(URL, 'createObjectURL').and.returnValue('blob:statement');
    spyOn(HTMLAnchorElement.prototype, 'click');
    const f = mount();
    (f.nativeElement.querySelector('[data-testid="statement-download"]') as HTMLButtonElement).click();
    expect(api.statementPdf).toHaveBeenCalledWith('acc-1', 's-1', 'attachment', false);
    expect(HTMLAnchorElement.prototype.click).toHaveBeenCalled();
    refresh(f);
    spyOn(document.body, 'appendChild').and.callFake(<T extends Node>(node: T) => node);
    (f.nativeElement.querySelector('[data-testid="statement-print"]') as HTMLButtonElement).click();
    expect(api.statementPdf).toHaveBeenCalledWith('acc-1', 's-1', 'inline', false);
  });

  it('ofrece los datos complementarios al personal con acceso de reportes', () => {
    canExport = true;
    api.issuedStatements.and.returnValue(of({ items: [issued], total: 1, page: 1, pageSize: 10 }));
    api.statementData.and.returnValue(of(new Blob(['datos'], { type: 'text/csv' })));
    spyOn(URL, 'createObjectURL').and.returnValue('blob:statement-data');
    spyOn(HTMLAnchorElement.prototype, 'click');
    const f = mount();
    const buttons = Array.from(f.nativeElement.querySelectorAll('button') as NodeListOf<HTMLButtonElement>);
    buttons.find(button => button.textContent?.trim() === 'CSV')!.click();
    expect(api.statementData).toHaveBeenCalledWith('s-1', 'csv');
    expect(HTMLAnchorElement.prototype.click).toHaveBeenCalled();
  });
});
