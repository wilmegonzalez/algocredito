import { DenominationsApiService } from '../../../shared/data-access/denominations-api.service';
import { ComponentFixture, TestBed, fakeAsync, flush, tick } from '@angular/core/testing';
import { HttpErrorResponse } from '@angular/common/http';
import { ActivatedRoute, Router, provideRouter } from '@angular/router';
import { Subject, of, throwError } from 'rxjs';
import { PaymentsPage } from './payments.page';
import { PaymentsApiService } from '../data-access/payments-api.service';
import { LoansApiService } from '../../loans/data-access/loans-api.service';
import { CashApiService } from '../../cash/data-access/cash-api.service';
import { CollectionGoalsApiService } from '../../collection-goals/data-access/collection-goals-api.service';
import { ConfirmationService, type ConfirmationOptions } from '../../../core/confirmation.service';
import { SessionService } from '../../../core/session.service';
import { ToastService } from '../../../core/toast.service';
import { PaymentReceiptPrinterService } from '../application/payment-receipt-printer.service';
import { OperationalContextService } from '../../../core/operational-context.service';
import { presentHttpError } from '../../../shared/utils/ui-error';
import type { Payment, PaymentPreview } from '../models/payments.models';

/**
 * El flujo de cobro del cajero, de punta a punta y sin servidor: entrar por
 * «Registrar pago», encontrar el préstamo con el teclado, leer el resumen,
 * confirmar con el importe en el botón y salir con el recibo y un siguiente
 * paso. Y lo que no debe pasar: un doble clic o un reintento no crean dos
 * pagos; una jornada cerrada o un préstamo inválido se explican, no se
 * enseñan como «Invalid state».
 */
describe('PaymentsPage · registrar pago', () => {
  const loan = {
    id: 'loan-1', loanNumber: 'PR-000123', clientId: 'client-1', clientName: 'Juan Pérez',
    currency: 'DOP', principal: 10000, annualInterestRate: 20, installmentCount: 4, frequency: 'MONTHLY',
    totalPayable: 12000, totalInterest: 2000, amountPaid: 0, balance: 12000, status: 'DISBURSED'
  };
  const loanDetail = {
    ...loan, phone: '8095550101', plannedFirstPaymentDate: '2026-09-01', guarantees: [], charges: [],
    termsRevision: 1, principalRemaining: 10000, operationalDate: '2026-09-18',
    installments: [
      { id: 'i1', installmentNumber: 1, dueDate: '2026-09-18', principalAmount: 2500, interestAmount: 1500, totalAmount: 4000, paidAmount: 0, balanceAfter: 8000, status: 'PENDING' }
    ]
  };
  const dueContext = {
    loanId: 'loan-1', currency: 'DOP', loanStatus: 'DISBURSED', operationalDate: '2026-09-18', balance: 12000,
    kind: 'DUE_TODAY', amount: 4000, breakdown: { installmentsAmount: 4000, lateFeeAmount: 0, chargesAmount: 0 },
    installments: [{ id: 'i1', installmentNumber: 1, dueDate: '2026-09-18', outstandingAmount: 4000, lateFeeAmount: 0 }]
  };
  const preview: PaymentPreview = {
    loanId: 'loan-1', loanNumber: 'PR-000123', clientName: 'Juan Pérez', currency: 'DOP', operationalDate: '2026-09-18',
    amount: 4000, paymentType: 'INSTALLMENT', allocation: { capital: 2500, interest: 1500, lateFee: 0, charges: 0, other: 0 },
    balanceBefore: 12000, balanceAfter: 8000, balanceAfterFinal: true, installmentsSettled: 1, installmentsTouched: 1,
    overdueInstallmentsAfter: 0, nextPaymentDate: '2026-10-18', nextPaymentAmount: 4000, reschedules: false, blockers: [],
    // Cierre 2H: la previsualización del servidor trae la huella de la intención que se confirma.
    intentToken: 'a'.repeat(64), intentTargets: [{ installmentNumber: 1, amount: '4000.00', newStatus: 'PAID' }]
  };
  const eligibleCash = {
    items: [{ id: 's1', cashRegisterId: 'r1', cashRegisterName: 'Caja 02', branchId: 'b1', branchName: 'Sucursal Principal', currency: 'DOP', operationalDate: '2026-09-18', status: 'OPEN' }],
    sessionRequired: true, canOperateDirect: false,
    method: { code: 'CASH', name: 'Efectivo', requiresReference: false, requiresEvidence: false, producesPhysicalCash: true, requiresBankReconciliation: false, isActive: true }
  };
  const created: Payment = {
    id: 'p1', receiptNumber: 'REC-000425', amount: 4000, currency: 'DOP', paymentDate: '2026-09-18T14:34:00.000Z',
    method: 'CASH', paymentType: 'INSTALLMENT', loanId: 'loan-1', loanNumber: 'PR-000123', clientName: 'Juan Pérez',
    receivedBy: 'María Pérez', recordedBy: 'María Pérez', collectedBy: 'María Pérez', status: 'CONFIRMED',
    classification: 'INSTALLMENT_REGULAR', operationalDate: '2026-09-18', isOperationalToday: true,
    balanceBefore: 12000, balanceAfter: 8000, hasReceipt: true
  };

  let createPayment: jasmine.Spy;
  let listPayments: jasmine.Spy;
  let functionCode = 'GENERAL';
  let askOptions: ConfirmationOptions[];
  let confirmAnswer: () => Promise<boolean>;
  let toast: { success: jasmine.Spy; info: jasmine.Spy; error: jasmine.Spy };
  let printer: { print: jasmine.Spy };
  let router: Router;

  async function mount(query: Record<string, string> = { accion: 'nuevo' }, listed: Payment[] = []): Promise<ComponentFixture<PaymentsPage>> {
    askOptions = [];
    listPayments = jasmine.createSpy('payments').and.returnValue(of({ items: listed, pagination: { page: 1, limit: 25, total: listed.length, totalPages: 1 } }));
    confirmAnswer = () => Promise.resolve(true);
    createPayment = jasmine.createSpy('createPayment').and.returnValue(of(created));
    toast = { success: jasmine.createSpy(), info: jasmine.createSpy(), error: jasmine.createSpy() };
    printer = { print: jasmine.createSpy().and.returnValue(true) };
    await TestBed.configureTestingModule({
      imports: [PaymentsPage],
      providers: [
        { provide: DenominationsApiService, useValue: { forCurrency: () => of([{ id: 'note100', currency: 'DOP', faceValue: 100, kind: 'BILL' }]) } },
        provideRouter([]),
        { provide: ActivatedRoute, useValue: { snapshot: { queryParamMap: { get: (key: string) => query[key] ?? null } } } },
        {
          provide: PaymentsApiService,
          useValue: {
            payments: (...args: unknown[]) => listPayments(...args),
            // El servidor resume el importe pedido; la huella acompaña ese resumen (cierre 2H).
            previewPayment: (body: { loanId: string; amount: number; paymentType: 'INSTALLMENT' | 'PRINCIPAL' }) =>
              of({ ...preview, loanId: body.loanId, amount: body.amount, paymentType: body.paymentType }),
            dueContext: () => of(dueContext),
            createPayment: (body: Record<string, unknown>) => createPayment(body),
            paymentReceipt: () => of({ receiptNumber: 'REC-000425', amount: 4000, currency: 'DOP' }),
            paymentReceiptHtml: () => of('<html><body>Recibo REC-000425</body></html>'),
            paymentReceiptPdf: () => of(new Blob()),
            exportPayments: () => of(new Blob())
          }
        },
        {
          provide: LoansApiService,
          useValue: {
            loans: (_status: string, term: string) => of({
              items: term && !'juan pérez 8095550101 pr-000123 rec-000400'.includes(term.toLowerCase()) ? [] : [loan],
              pagination: { page: 1, limit: 50, total: 1, totalPages: 1 }
            }),
            loanDetail: () => of(loanDetail)
          }
        },
        { provide: CashApiService, useValue: { eligibleCashSessions: () => of(eligibleCash), uploadCashEvidence: () => of({ id: 'e1' }) } },
        { provide: CollectionGoalsApiService, useValue: { paymentCollectors: () => of([]) } },
        {
          provide: ConfirmationService,
          useValue: { ask: (options: ConfirmationOptions) => { askOptions.push(options); return confirmAnswer(); } }
        },
        {
          provide: SessionService,
          useValue: {
            session: () => ({ user: { id: 'u1', name: 'María Pérez' }, organization: { currency: 'DOP', timezone: 'America/Santo_Domingo', policies: { allowPrincipalPrepayments: true } } }),
            hasPermission: (permission: string) => ['payments.create', 'payments.view'].includes(permission)
          }
        },
        { provide: ToastService, useValue: toast },
        { provide: PaymentReceiptPrinterService, useValue: printer },
        { provide: OperationalContextService, useValue: { functionCode: () => functionCode, context: () => ({ operationalDate: '2026-09-18' }) } }
      ]
    }).compileComponents();
    router = TestBed.inject(Router);
    spyOn(router, 'navigate').and.resolveTo(true);
    const fixture = TestBed.createComponent(PaymentsPage);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    return fixture;
  }

  const host = (fixture: ComponentFixture<PaymentsPage>) => fixture.nativeElement as HTMLElement;

  // 2H-09: al salir de Pagos, las consultas en vuelo se cancelan sin registrar un error; si una consulta de
  // préstamos falla de verdad, la pantalla lo dice en lugar de dejar un error sin manejar en la consola.
  it('2H-09: una búsqueda de préstamos que falla se informa y no deja un error sin manejar', fakeAsync(async () => {
    const fixture = await mount({});
    const loansApi = TestBed.inject(LoansApiService) as unknown as { loans: unknown };
    loansApi.loans = () => throwError(() => new HttpErrorResponse({ status: 0, error: { code: 'OPERATION_UNCERTAIN', message: 'Sin respuesta.' } }));
    fixture.componentInstance.loadLoans('pr-000123');
    flush();
    expect(toast.error).toHaveBeenCalled();
  }));

  it('2H-09: salir de Pagos cancela las consultas de la lista en vuelo', async () => {
    const fixture = await mount({});
    const pending = new Subject<never>();
    listPayments.and.returnValue(pending);
    const loansPending = new Subject<never>();
    const loansApi = TestBed.inject(LoansApiService) as unknown as { loans: unknown };
    loansApi.loans = () => loansPending;
    fixture.componentInstance.load();
    fixture.componentInstance.loadLoans('pr');
    expect(pending.observed).toBeTrue();
    expect(loansPending.observed).toBeTrue();
    fixture.destroy();
    expect(pending.observed).toBeFalse();
    expect(loansPending.observed).toBeFalse();
  });

  const text = (fixture: ComponentFixture<PaymentsPage>) => host(fixture).textContent ?? '';

  /** Elegir el préstamo y teclear el monto, como lo hace el cajero. */
  function fillPayment(fixture: ComponentFixture<PaymentsPage>, amount = '4000'): void {
    (host(fixture).querySelector('.loan-results button') as HTMLButtonElement).click();
    fixture.detectChanges();
    tick(100);
    fixture.detectChanges();
    const amountInput = host(fixture).querySelector('app-money-input input') as HTMLInputElement;
    amountInput.value = amount;
    amountInput.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    tick(350);
    fixture.detectChanges();
  }

  function submit(fixture: ComponentFixture<PaymentsPage>): void {
    const form = host(fixture).querySelector('app-payment-form-dialog form') as HTMLFormElement;
    form.dispatchEvent(new Event('submit'));
    fixture.detectChanges();
    flush();
    fixture.detectChanges();
  }

  it('«Registrar pago» desde Inicio abre el formulario ya enfocado en el buscador', fakeAsync(async () => {
    const fixture = await mount();
    tick(10);
    const search = host(fixture).querySelector('input[name="loanSearch"]') as HTMLInputElement;
    expect(search).toBeTruthy();
    expect(document.activeElement).toBe(search);
    expect(search.placeholder).toContain('cédula/RNC');
    expect(search.placeholder).toContain('recibo');
    flush();
  }));

  it('pago normal: Enter elige el préstamo, el resumen se lee antes y el recibo llega con siguiente paso', fakeAsync(async () => {
    const fixture = await mount();
    tick(10);
    // Teclado: Enter con un solo resultado lo elige y pasa al monto.
    const search = host(fixture).querySelector('input[name="loanSearch"]') as HTMLInputElement;
    search.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    fixture.detectChanges();
    tick(100);
    fixture.detectChanges();
    expect(text(fixture)).toContain('PRÉSTAMO ELEGIDO');
    expect(text(fixture)).toContain('Juan Pérez');
    const amountInput = host(fixture).querySelector('app-money-input input') as HTMLInputElement;
    expect(document.activeElement).toBe(amountInput);
    amountInput.value = '4000';
    amountInput.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    tick(350);
    fixture.detectChanges();
    // Resumen antes de cobrar, en la misma pantalla: cómo se aplica y con qué forma de pago.
    expect(text(fixture)).toContain('ASÍ SE APLICARÁ EL PAGO · EFECTIVO');
    expect(text(fixture)).toContain('Capital');
    expect(text(fixture)).toContain('2,500.00');
    expect(text(fixture)).toContain('Saldo después');

    submit(fixture);

    // Confirmación con nombre y apellido, no «¿Está seguro?».
    expect(askOptions.length).toBe(1);
    const ask = askOptions[0];
    expect(ask.title).toBe('Registrar pago');
    expect(ask.confirmLabel).toBe('Registrar RD$ 4,000.00');
    const rows = Object.fromEntries((ask.summary ?? []).map((row) => [row.label, row.value]));
    expect(rows['Cliente']).toBe('Juan Pérez');
    expect(rows['Préstamo']).toBe('PR-000123');
    expect(rows['Cuota']).toContain('#1');
    expect(rows['Capital']).toBe('RD$ 2,500.00');
    expect(rows['Interés']).toBe('RD$ 1,500.00');
    expect(rows['Total a recibir']).toBe('RD$ 4,000.00');
    expect(rows['Forma de pago']).toBe('Efectivo');
    expect(rows['Jornada']).toBe('Caja 02 · Sucursal Principal');
    expect((ask.summary ?? []).find((row) => row.label === 'Total a recibir')?.emphasis).toBeTrue();

    // Un solo envío, con la jornada elegida sola porque era la única.
    expect(createPayment).toHaveBeenCalledTimes(1);
    const body = createPayment.calls.mostRecent().args[0] as Record<string, unknown>;
    expect(body['cashSessionId']).toBe('s1');
    expect(body['amount']).toBe(4000);
    expect(typeof body['idempotencyKey']).toBe('string');
    expect(body['expectedIntent']).toBe('a'.repeat(64), 'el cobro viaja con la huella del resumen que se confirmó');

    // Resultado con siguiente acción.
    const content = text(fixture);
    expect(content).toContain('PAGO REGISTRADO CORRECTAMENTE');
    expect(content).toContain('REC-000425 · RD$ 4,000.00');
    const labels = Array.from(host(fixture).querySelectorAll('.result-actions button')).map((b) => b.textContent?.trim());
    expect(labels).toEqual(['Imprimir recibo', 'Ver recibo', 'PDF', 'Registrar otro pago', 'Volver al inicio']);
    expect(host(fixture).querySelector('.receipt-frame')).toBeTruthy();

    (host(fixture).querySelectorAll('.result-actions button')[0] as HTMLButtonElement).click();
    expect(printer.print).toHaveBeenCalledWith('<html><body>Recibo REC-000425</body></html>');

    // «Registrar otro pago»: formulario limpio, sin recibo abierto.
    (host(fixture).querySelectorAll('.result-actions button')[3] as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(host(fixture).querySelector('app-payment-receipt-dialog')).toBeNull();
    expect(host(fixture).querySelector('input[name="loanSearch"]')).toBeTruthy();
    flush();
  }));

  it('«Volver al inicio» cierra el recibo y navega', fakeAsync(async () => {
    const fixture = await mount();
    tick(10);
    fillPayment(fixture);
    submit(fixture);
    (host(fixture).querySelectorAll('.result-actions button')[4] as HTMLButtonElement).click();
    expect(router.navigate).toHaveBeenCalledWith(['/inicio']);
    flush();
  }));

  it('doble clic: el segundo envío no abre otra confirmación ni crea otro pago', fakeAsync(async () => {
    const fixture = await mount();
    tick(10);
    fillPayment(fixture);
    let resolveAsk: (value: boolean) => void = () => undefined;
    confirmAnswer = () => new Promise<boolean>((resolve) => { resolveAsk = resolve; });
    const form = host(fixture).querySelector('app-payment-form-dialog form') as HTMLFormElement;
    form.dispatchEvent(new Event('submit'));
    form.dispatchEvent(new Event('submit'));
    fixture.detectChanges();
    expect(askOptions.length).toBe(1);
    resolveAsk(true);
    flush();
    fixture.detectChanges();
    // Con la petición en curso el botón está bloqueado y otro envío no pasa.
    expect(createPayment).toHaveBeenCalledTimes(1);
    flush();
  }));

  it('mientras se registra, el botón queda bloqueado y un tercer envío no duplica', fakeAsync(async () => {
    const fixture = await mount();
    tick(10);
    fillPayment(fixture);
    const pending = new Subject<Payment>();
    createPayment.and.returnValue(pending.asObservable());
    const form = host(fixture).querySelector('app-payment-form-dialog form') as HTMLFormElement;
    form.dispatchEvent(new Event('submit'));
    flush();
    fixture.detectChanges();
    const button = host(fixture).querySelector('app-payment-form-dialog .modal-actions .button.primary') as HTMLButtonElement;
    expect(button.disabled).toBeTrue();
    expect(button.textContent?.trim()).toBe('Registrando…');
    form.dispatchEvent(new Event('submit'));
    flush();
    expect(createPayment).toHaveBeenCalledTimes(1);
    expect(askOptions.length).toBe(1);
    pending.next(created);
    pending.complete();
    fixture.detectChanges();
    expect(text(fixture)).toContain('PAGO REGISTRADO CORRECTAMENTE');
    flush();
  }));

  it('retry: tras perder la conexión, el reintento manda la misma clave de idempotencia', fakeAsync(async () => {
    const fixture = await mount();
    tick(10);
    fillPayment(fixture);
    createPayment.and.returnValue(throwError(() => presentHttpError(new HttpErrorResponse({ status: 0, error: null }))));
    submit(fixture);
    expect(text(fixture)).toContain('No pudimos comunicarnos con el servidor');
    const firstKey = (createPayment.calls.mostRecent().args[0] as Record<string, unknown>)['idempotencyKey'];
    createPayment.and.returnValue(of(created));
    submit(fixture);
    expect(createPayment).toHaveBeenCalledTimes(2);
    expect((createPayment.calls.mostRecent().args[0] as Record<string, unknown>)['idempotencyKey']).toBe(firstKey);
    expect(text(fixture)).toContain('PAGO REGISTRADO CORRECTAMENTE');
    flush();
  }));

  it('si el servidor responde que ya lo tenía, se avisa y no se duplica', fakeAsync(async () => {
    const fixture = await mount();
    tick(10);
    fillPayment(fixture);
    createPayment.and.returnValue(of({ ...created, idempotentReplay: true }));
    submit(fixture);
    expect(toast.info).toHaveBeenCalledWith('El pago REC-000425 ya estaba registrado; no se duplicó.');
    expect(fixture.componentInstance.payments.length).toBe(1);
    flush();
  }));

  it('jornada cerrada: el error dice por qué y a dónde ir, con el código estable del servidor', fakeAsync(async () => {
    const fixture = await mount();
    tick(10);
    fillPayment(fixture);
    createPayment.and.returnValue(throwError(() => presentHttpError(new HttpErrorResponse({
      status: 409, error: { code: 'CASH_SESSION_CLOSED', message: 'La jornada ya fue enviada o cerrada. El cobro requiere revisión.' }
    }))));
    submit(fixture);
    const content = text(fixture);
    expect(content).toContain('No puedes registrar el pago porque tu jornada de Caja está cerrada.');
    expect(content).toContain('Ver mi jornada');
    expect(content).not.toContain('Invalid');
    expect(host(fixture).querySelector('app-payment-receipt-dialog')).toBeNull();
    flush();
  }));

  it('préstamo inválido y monto fuera de rango se explican con el mensaje del servidor', fakeAsync(async () => {
    const fixture = await mount();
    tick(10);
    fillPayment(fixture);
    createPayment.and.returnValue(throwError(() => presentHttpError(new HttpErrorResponse({
      status: 409, error: { code: 'LOAN_NOT_ACTIVE', message: 'El préstamo está pagado y no admite nuevos pagos.' }
    }))));
    submit(fixture);
    expect(text(fixture)).toContain('Este préstamo no admite pagos en su estado actual.');
    // Tras un 409 se vuelven a pedir los importes: la siguiente confirmación espera el resumen nuevo (cierre 2H).
    tick(400);

    createPayment.and.returnValue(throwError(() => presentHttpError(new HttpErrorResponse({
      status: 400, error: { code: 'INVALID_AMOUNT', message: 'El pago supera el saldo pendiente de 12000.00.' }
    }))));
    submit(fixture);
    expect(text(fixture)).toContain('El pago supera el saldo pendiente de 12000.00.');
    tick(400);

    // Un error de validación por campo se traduce a qué hacer, no a «Required».
    createPayment.and.returnValue(throwError(() => new HttpErrorResponse({
      status: 400, error: { code: 'VALIDATION_ERROR', message: 'Datos inválidos', errors: { amount: ['Required'] } }
    })));
    submit(fixture);
    expect(text(fixture)).toContain('Indica el monto recibido: debe ser mayor que cero.');
    expect(text(fixture)).not.toContain('Required');
    flush();
  }));

  it('un préstamo que no aparece no se puede cobrar: sin resultados no hay Enter que valga', fakeAsync(async () => {
    const fixture = await mount();
    tick(10);
    const search = host(fixture).querySelector('input[name="loanSearch"]') as HTMLInputElement;
    search.value = 'nadie';
    search.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    tick(400);
    fixture.detectChanges();
    expect(text(fixture)).toContain('Ningún préstamo activo coincide con «nadie».');
    search.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    fixture.detectChanges();
    expect(text(fixture)).not.toContain('PRÉSTAMO ELEGIDO');
    const submitButton = host(fixture).querySelector('app-payment-form-dialog .modal-actions .button.primary') as HTMLButtonElement;
    expect(submitButton.disabled).toBeTrue();
    flush();
  }));

  it('cancelar en la confirmación no manda nada y deja el formulario como estaba', fakeAsync(async () => {
    const fixture = await mount();
    tick(10);
    fillPayment(fixture);
    confirmAnswer = () => Promise.resolve(false);
    submit(fixture);
    expect(createPayment).not.toHaveBeenCalled();
    expect(host(fixture).querySelector('app-payment-form-dialog')).toBeTruthy();
    flush();
  }));

  it('el resultado se acomoda a pantallas estrechas: las acciones se envuelven', fakeAsync(async () => {
    const fixture = await mount();
    tick(10);
    fillPayment(fixture);
    submit(fixture);
    const actions = host(fixture).querySelector('.result-actions') as HTMLElement;
    expect(getComputedStyle(actions).flexWrap).toBe('wrap');
    flush();
  }));

  it('«Mis recibos»: el cajero entra a lo suyo de hoy, con Ver e Imprimir por fila', fakeAsync(async () => {
    functionCode = 'CASHIER';
    const fixture = await mount({}, [created, { ...created, id: 'p2', receiptNumber: 'REC-000426', amount: 1500, status: 'VOIDED' }]);
    tick(10);
    // El servidor recibe el alcance y el día; no se filtra en el navegador.
    const args = listPayments.calls.mostRecent().args;
    expect(args[4]).toEqual({ date: '2026-09-18', mine: true });
    const host = fixture.nativeElement as HTMLElement;
    const text = host.textContent ?? '';
    expect(text).toContain('Mis recibos');
    expect(text).toContain('Lo que atendiste hoy');
    const headers = Array.from(host.querySelectorAll('.my-receipts thead th')).map((th) => th.textContent?.trim());
    expect(headers).toEqual(['NÚMERO', 'CLIENTE', 'IMPORTE', 'HORA', 'ESTADO', '']);
    expect(text).toContain('REC-000425');
    expect(text).toContain('Juan Pérez');
    expect(text).toContain('RD$ 4,000.00');
    expect(text).toContain('Anulado');
    // Sin columnas de atribución ni UUID.
    expect(text).not.toContain('COBRADO POR');
    expect(text).not.toContain('p1');
    // Imprimir desde la lista: mismo documento, sin abrir el diálogo.
    const printButtons = Array.from(host.querySelectorAll<HTMLButtonElement>('.receipt-actions button')).filter((b) => b.textContent?.includes('Imprimir'));
    expect(printButtons.length).toBe(2);
    printButtons[0].click();
    flush();
    expect(printer.print).toHaveBeenCalledWith('<html><body>Recibo REC-000425</body></html>');
    expect(host.querySelector('app-payment-receipt-dialog')).toBeNull();
    // «Ver» abre la vista previa del comprobante.
    const viewButton = Array.from(host.querySelectorAll<HTMLButtonElement>('.receipt-actions button')).find((b) => b.textContent?.includes('Ver'))!;
    viewButton.click();
    fixture.detectChanges();
    flush();
    fixture.detectChanges();
    expect(host.querySelector('app-payment-receipt-dialog')).toBeTruthy();
    expect(host.textContent).toContain('Recibo REC-000425');
    functionCode = 'GENERAL';
  }));

  it('«Mis recibos» filtra por fecha y número, y «Todos» vuelve al historial completo', fakeAsync(async () => {
    functionCode = 'CASHIER';
    const fixture = await mount({}, [created]);
    tick(10);
    const host = fixture.nativeElement as HTMLElement;
    // Quitar «Hoy» deja todos los días, siempre de quien entra.
    const today = Array.from(host.querySelectorAll<HTMLButtonElement>('.date-filter button')).find((b) => b.textContent?.trim() === 'Hoy')!;
    expect(today.classList).toContain('primary');
    today.click();
    fixture.detectChanges();
    expect(listPayments.calls.mostRecent().args[4]).toEqual({ date: '', mine: true });
    // Una fecha concreta.
    fixture.componentInstance.updateDate('2026-09-10');
    expect(listPayments.calls.mostRecent().args[4]).toEqual({ date: '2026-09-10', mine: true });
    // Por número (búsqueda al servidor).
    fixture.componentInstance.updateSearch('REC-000425');
    tick(400);
    expect(listPayments.calls.mostRecent().args[0]).toBe('REC-000425');
    // «Todos»: historial completo del alcance autorizado.
    const all = Array.from(host.querySelectorAll<HTMLButtonElement>('.scope-tabs button')).find((b) => b.textContent?.trim() === 'Todos')!;
    all.click();
    fixture.detectChanges();
    expect(listPayments.calls.mostRecent().args[4]).toEqual({ date: '2026-09-10', mine: false });
    expect(host.textContent).toContain('Historial de pagos');
    functionCode = 'GENERAL';
    flush();
  }));

  it('quien no es cajero entra al historial completo, sin filtro de «mío»', fakeAsync(async () => {
    const fixture = await mount({}, [created]);
    tick(10);
    expect(listPayments.calls.mostRecent().args[4]).toEqual({ date: '', mine: false });
    expect(fixture.nativeElement.textContent).toContain('Historial de pagos');
    flush();
  }));
});
