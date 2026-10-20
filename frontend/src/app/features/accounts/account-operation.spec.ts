import { TestBed } from '@angular/core/testing';
import { of, throwError } from 'rxjs';
import { SessionService } from '../../core/session.service';
import { AccountsApi } from './accounts-api.service';
import { AccountOperationsComponent } from './components/account-operations.component';
import type { AccountOperation, CustomerAccountDetail, DepositContext } from './accounts.models';
describe('solicitudes y devoluciones de cuentas', () => {
    let api: jasmine.SpyObj<AccountsApi>;
    let actor: string;
    let permissions: Set<string>;
    const operation = (patch: Partial<AccountOperation> = {}): AccountOperation => ({ id: 'op', account_id: 'account', accountNumber: 'AHO-000001', client_id: 'client',
        kind: 'DEPOSIT_REVERSAL', amount: '1000.00', currency: 'DOP', status: 'PENDING', version: 1, reason: 'Error documentado', evidence: 'Acta de revisión firmada',
        requested_by: 'maker', decided_by: null, expires_at: '2026-10-20T00:00:00Z', requested_at: '2026-10-19T12:00:00Z', original_deposit_id: 'deposit', original_withdrawal_id: null,
        deposit_id: null, cash_sequence_code: null, ...patch });
    beforeEach(() => {
        actor = 'maker';
        permissions = new Set(['accounts.view', 'accounts.reversals.request', 'accounts.reversals.approve', 'accounts.reversals.execute']);
        api = jasmine.createSpyObj<AccountsApi>('AccountsApi', ['operations', 'operation', 'operationContext', 'deposits', 'withdrawals', 'requestOperation', 'decideOperation', 'executeOperation']);
        api.operations.and.returnValue(of({ items: [] }));
        TestBed.configureTestingModule({ imports: [AccountOperationsComponent], providers: [{ provide: AccountsApi, useValue: api },
                { provide: SessionService, useValue: { session: () => ({ user: { id: actor } }), hasPermission: (p: string) => permissions.has(p) } }] });
    });
    const setup = () => { const f = TestBed.createComponent(AccountOperationsComponent); f.componentInstance.account = { id: 'account', currency: 'DOP' } as CustomerAccountDetail; f.detectChanges(); return f; };
    it('solicitante OWNER no aprueba su propia devolución', () => { const c = setup().componentInstance; expect(c.canDecide(operation())).toBeFalse(); actor = 'reviewer'; expect(c.canDecide(operation())).toBeTrue(); });
    it('el aprobador no puede ejecutar y un tercero necesita permiso', () => { actor = 'reviewer'; const c = setup().componentInstance, o = operation({ status: 'APPROVED', decided_by: 'reviewer' }); expect(c.canExecute(o)).toBeFalse(); actor = 'teller'; expect(c.canExecute(o)).toBeTrue(); permissions.clear(); expect(c.canExecute(o)).toBeFalse(); });
    it('vencidas y pendientes de regularización nunca ofrecen ejecución', () => { const c = setup().componentInstance; for (const status of ['EXPIRED', 'REJECTED', 'CANCELLED', 'REVIEW_REQUIRED']) {
        expect(c.canExecute(operation({ status }))).toBeFalse();
        expect(c.canDecide(operation({ status }))).toBeFalse();
    } });
    it('cancelación se limita al solicitante y a solicitudes no ejecutadas', () => { const c = setup().componentInstance; expect(c.canCancel(operation())).toBeTrue(); actor = 'other'; expect(c.canCancel(operation())).toBeFalse(); actor = 'maker'; expect(c.canCancel(operation({ status: 'EXECUTED' }))).toBeFalse(); expect(c.canCancel(operation({ status: 'REVIEW_REQUIRED', expired: true }))).toBeFalse(); });
    it('no presenta controles de decisión sin permiso', () => { actor = 'other'; permissions.clear(); const f = setup(); api.operations.and.returnValue(of({ items: [operation()] })); f.componentInstance.load(); f.detectChanges(); expect(f.nativeElement.textContent).not.toContain('Preparar en caja'); expect(f.nativeElement.textContent).not.toContain('Nueva solicitud'); });
    it('falta de plan o confirmación física impide registrar efectivo', () => {
        const c = setup().componentInstance;
        c.execution = operation({ status: 'APPROVED' });
        c.sessionId = 's';
        c.executionEvidence = 'Efectivo contado y firmado';
        c.quantities = { d: 1 };
        c.context = { commercialAvailable: false, accountingConfigured: true, denominations: [{ id: 'd', faceValue: '1000.00', kind: 'NOTE' }] } as DepositContext;
        c.confirmed = true;
        expect(c.executionReady).toBeFalse();
        c.context.commercialAvailable = true;
        c.confirmed = false;
        expect(c.executionReady).toBeFalse();
        c.execute();
        expect(api.executeOperation).not.toHaveBeenCalled();
    });
    it('fallo del servidor conserva clave idempotente y datos para reintentar', () => {
        const c = setup().componentInstance;
        c.execution = operation({ status: 'APPROVED' });
        c.sessionId = 's';
        c.executionEvidence = 'Efectivo contado y firmado';
        c.quantities = { d: 1 };
        c.confirmed = true;
        c.executionKey = 'same-key';
        c.context = { commercialAvailable: true, accountingConfigured: true, denominations: [{ id: 'd', faceValue: '1000.00', kind: 'NOTE' }] } as DepositContext;
        api.executeOperation.and.returnValue(throwError(() => ({ status: 409, error: { message: 'La reserva no está disponible.' } })));
        c.execute();
        expect(api.executeOperation).toHaveBeenCalled();
        expect(c.executionKey).toBe('same-key');
        expect(c.execution).not.toBeNull();
        expect(c.error).toContain('reserva');
    });
    it('lee comprobante y seguimiento sin recalcular ni ejecutar dinero', () => { const c = setup().componentInstance; const o = operation({ status: 'EXECUTED', voucher: { voucher_number: 'MOV-2026-000001', snapshot: { amount: '1000.00' }, snapshot_sha256: 'hash' }, events: [{ status: 'EXECUTED', reason: 'Confirmado', recorded_at: '2026-10-19T12:00:00Z' }] }); api.operation.and.returnValue(of(o)); c.review(o); expect(c.selected?.voucher?.snapshot['amount']).toBe('1000.00'); expect(api.executeOperation).not.toHaveBeenCalled(); });
});
