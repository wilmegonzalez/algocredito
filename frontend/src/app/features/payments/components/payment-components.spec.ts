import { TestBed } from '@angular/core/testing';
import { createEmptyPaymentForm } from '../domain/payments-page.logic';
import type { Payment } from '../models/payments.models';
import { PaymentFormDialogComponent } from './payment-form-dialog.component';
import { PaymentReceiptDialogComponent } from './payment-receipt-dialog.component';
import { PaymentVoidDialogComponent } from './payment-void-dialog.component';
import { PaymentsOverviewComponent } from './payments-overview.component';

describe('componentes presentacionales de pagos', () => {
  it('presenta historial y emite búsqueda, recibo y anulación sin acceder a APIs', async () => {
    await TestBed.configureTestingModule({ imports: [PaymentsOverviewComponent] })
      .compileComponents();
    const fixture = TestBed.createComponent(PaymentsOverviewComponent);
    const search = jasmine.createSpy('search');
    const receipt = jasmine.createSpy('receipt');
    const voidPayment = jasmine.createSpy('voidPayment');
    configureOverview(fixture, [payment()]);
    fixture.componentInstance.searchChange.subscribe(search);
    fixture.componentInstance.receiptRequested.subscribe(receipt);
    fixture.componentInstance.voidRequested.subscribe(voidPayment);
    fixture.detectChanges();

    const searchInput = fixture.nativeElement.querySelector('.search-box input') as HTMLInputElement;
    searchInput.value = 'REC-001';
    searchInput.dispatchEvent(new Event('input'));
    const actions = fixture.nativeElement.querySelectorAll('.row-actions button') as NodeListOf<HTMLButtonElement>;
    actions[0].click();
    actions[1].click();

    expect(fixture.nativeElement.textContent).toContain('Ana Martínez');
    expect(fixture.nativeElement.textContent).toContain('Confirmado');
    expect(search).toHaveBeenCalledOnceWith('REC-001');
    expect(receipt).toHaveBeenCalledOnceWith(payment());
    expect(voidPayment).toHaveBeenCalledOnceWith(payment());
  });

  it('exige un conteo explícito de recibido y cambio, también en modo rápido', async () => {
    await TestBed.configureTestingModule({ imports: [PaymentFormDialogComponent] }).compileComponents();
    const fixture = TestBed.createComponent(PaymentFormDialogComponent);
    configurePaymentForm(fixture);
    const form = fixture.componentInstance.model;
    form.loanId = 'loan-1'; form.cashSessionId = 'session-1'; form.amount = 100;
    fixture.componentRef.setInput('mode', 'QUICK');
    fixture.componentRef.setInput('quickModeAvailable', true);
    fixture.componentRef.setInput('denominations', [
      { id: 'note100', currency: 'DOP', faceValue: 100, kind: 'BILL' },
      { id: 'note200', currency: 'DOP', faceValue: 200, kind: 'BILL' }
    ]);
    fixture.detectChanges(); await fixture.whenStable();
    const component = fixture.componentInstance;
    expect(component.physicalCashMatches).toBeFalse();
    expect(component.receivedCash.every(line => line.quantity === 0)).toBeTrue();
    expect(fixture.nativeElement.textContent).toContain('Cambio entregado');
    component.receivedCash[1].quantity = 1;
    component.changeCash[0].quantity = 1;
    component.physicalCashChanged(); fixture.detectChanges();
    expect(component.physicalCashMatches).toBeTrue();
    expect(form.receivedDenominationLines).toEqual([{ denominationId: 'note200', quantity: 1 }]);
    expect(form.changeDenominationLines).toEqual([{ denominationId: 'note100', quantity: 1 }]);
    component.changeCash[0].quantity = 0;
    expect(component.physicalCashMatches).toBeFalse();
    fixture.componentRef.setInput('model', { ...form, receivedDenominationLines: [], changeDenominationLines: [] });
    fixture.detectChanges();
    expect(component.receivedCash.every(line => line.quantity === 0)).toBeTrue();
    expect(component.physicalCashMatches).toBeFalse();
    fixture.componentRef.setInput('model', { ...form, method: 'TRANSFER' }); fixture.detectChanges();
    expect(component.physicalCashRequired).toBeFalse();
    expect(fixture.nativeElement.textContent).not.toContain('Cambio entregado');
  });

  it('mantiene formulario de pago accesible y emite intenciones al contenedor', async () => {
    await TestBed.configureTestingModule({ imports: [PaymentFormDialogComponent] })
      .compileComponents();
    const fixture = TestBed.createComponent(PaymentFormDialogComponent);
    const closed = jasmine.createSpy('closed');
    const loanChanged = jasmine.createSpy('loanChanged');
    configurePaymentForm(fixture);
    fixture.componentInstance.closed.subscribe(closed);
    fixture.componentInstance.loanChanged.subscribe(loanChanged);
    fixture.detectChanges();
    await fixture.whenStable();

    /*
     * El préstamo ya no se elige en un desplegable: los resultados de la
     * búsqueda se pulsan directamente, con el saldo a la vista.
     */
    const resultado = fixture.nativeElement
      .querySelector('.loan-results button') as HTMLButtonElement;
    resultado.click();
    fixture.detectChanges();
    const dialog = fixture.nativeElement.querySelector('[role="dialog"]') as HTMLElement;
    dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));

    expect(loanChanged).toHaveBeenCalledOnceWith('loan-1');
    expect(closed).toHaveBeenCalledTimes(1);
    expect(dialog.getAttribute('aria-labelledby')).toBe('payment-title');
  });

  /*
   * La fecha del cobro era un campo editable: se podía escribir el año pasado
   * y el recibo salía con esa fecha. Un instante que se puede escribir no
   * prueba cuándo se recibió el dinero.
   */
  /*
   * Dos liquidaciones con la misma palabra salían de distinto color según se
   * hubieran cobrado como cuota o como abono a capital: el color decía algo
   * que la etiqueta no decía.
   */
  it('pinta el tipo por su clasificación, no por cómo se cobró', async () => {
    await TestBed.configureTestingModule({ imports: [PaymentsOverviewComponent] })
      .compileComponents();
    const fixture = TestBed.createComponent(PaymentsOverviewComponent);
    configureOverview(fixture, [
      payment({
        id: 'pago-1', classification: 'PAYOFF', paymentType: 'PRINCIPAL'
      }),
      payment({
        id: 'pago-2', classification: 'PAYOFF', paymentType: 'INSTALLMENT'
      }),
      payment({
        id: 'pago-3', classification: 'PRINCIPAL_PREPAYMENT',
        paymentType: 'PRINCIPAL'
      })
    ]);
    fixture.detectChanges();
    const etiquetas = [...(fixture.nativeElement as HTMLElement)
      .querySelectorAll('.payment-kind')];

    // Las dos liquidaciones dicen lo mismo y se ven igual.
    expect(etiquetas[0]!.textContent?.trim()).toBe('Liquidación');
    expect(etiquetas[1]!.textContent?.trim()).toBe('Liquidación');
    expect(etiquetas[0]!.className).toBe(etiquetas[1]!.className);
    expect(etiquetas[0]!.classList).toContain('PAYOFF');
    // Y el abono a capital sigue distinguiéndose de ellas.
    expect(etiquetas[2]!.classList).toContain('PRINCIPAL');
  });

  /*
   * El mismo cobro, registrado desde el móvil, salía con un guion suelto donde
   * el de la web enseñaba un nombre. La causa estaba en el móvil —ofrecía «Yo»
   * y enviaba «nadie»—, pero la columna tampoco explicaba lo que pasaba.
   */
  it('la columna de cobrado por mantiene la misma forma en todas las filas', async () => {
    await TestBed.configureTestingModule({ imports: [PaymentsOverviewComponent] })
      .compileComponents();
    const fixture = TestBed.createComponent(PaymentsOverviewComponent);
    configureOverview(fixture, [
      payment({ id: 'pago-1', collectedBy: 'Wilme Demo', recordedBy: 'Wilme Demo' }),
      payment({
        id: 'pago-2', collectedBy: null, responsibleUser: null,
        recordedBy: 'Wilme Demo', attributionSource: 'UNASSIGNED'
      }),
      payment({
        id: 'pago-3', collectedBy: null, responsibleUser: 'Rosa Díaz',
        recordedBy: 'Wilme Demo', attributionSource: 'PORTFOLIO_HISTORY'
      })
    ] as Payment[]);
    fixture.detectChanges();
    const celdas = [...(fixture.nativeElement as HTMLElement)
      .querySelectorAll('td.attribution')];

    // Todas dicen algo en la línea principal: ninguna deja un guion suelto.
    for (const celda of celdas) {
      expect(celda.querySelector('strong')?.textContent?.trim()).toBeTruthy();
    }
    expect(celdas[0]!.querySelector('strong')?.textContent?.trim()).toBe('Wilme Demo');
    expect(celdas[1]!.querySelector('strong')?.textContent?.trim())
      .toBe('Sin cobrador confirmado');
    // Un responsable de cartera es una deducción del sistema, no una
    // declaración: se nombra como tal en vez de firmar el cobro con él.
    expect(celdas[2]!.querySelector('strong')?.textContent?.trim())
      .toBe('Sin cobrador confirmado');
    expect((celdas[2]!.textContent ?? '').replace(/\s+/g, ' '))
      .toContain('Cartera de Rosa Díaz');
  });

  it('no parte el importe ni el recibo en dos líneas', async () => {
    await TestBed.configureTestingModule({ imports: [PaymentsOverviewComponent] })
      .compileComponents();
    const fixture = TestBed.createComponent(PaymentsOverviewComponent);
    configureOverview(fixture, [payment({ amount: 111161.39 })]);
    fixture.detectChanges();
    const element = fixture.nativeElement as HTMLElement;
    document.body.appendChild(element);
    try {
      const importe = element.querySelector('td.money') as HTMLElement;
      const recibo = element.querySelector('.receipt') as HTMLElement;
      expect(getComputedStyle(importe).whiteSpace).toBe('nowrap');
      expect(getComputedStyle(recibo).whiteSpace).toBe('nowrap');
    } finally {
      element.remove();
    }
  });

  it('no deja escribir la fecha del cobro', async () => {
    await TestBed.configureTestingModule({ imports: [PaymentFormDialogComponent] })
      .compileComponents();
    const fixture = TestBed.createComponent(PaymentFormDialogComponent);
    configurePaymentForm(fixture);
    fixture.detectChanges();
    await fixture.whenStable();
    const element = fixture.nativeElement as HTMLElement;

    expect(element.querySelector('[name="paymentDate"]')).toBeNull();
    expect(element.querySelectorAll('input[type="datetime-local"]').length).toBe(0);
    expect((element.textContent ?? '').replace(/\s+/g, ' '))
      .toContain('Se establecerá automáticamente al registrar el pago');
  });

  /*
   * `9455.96` obligaba a contar las cifras para saber si eran nueve mil o
   * noventa y cuatro mil, justo donde equivocarse cuesta dinero.
   */
  it('escribe el importe con separador de miles', async () => {
    await TestBed.configureTestingModule({ imports: [PaymentFormDialogComponent] })
      .compileComponents();
    const fixture = TestBed.createComponent(PaymentFormDialogComponent);
    configurePaymentForm(fixture);
    fixture.detectChanges();
    await fixture.whenStable();
    const element = fixture.nativeElement as HTMLElement;
    const campo = element
      .querySelector('app-money-input input') as HTMLInputElement;

    campo.value = '9455.96';
    campo.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    expect(campo.value).toBe('9,455.96');
    // Y lo que queda en el formulario es el número, sin comas.
    expect(fixture.componentInstance.model.amount).toBe(9455.96);

    campo.value = '9999999';
    campo.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    expect(campo.value).toBe('9,999,999');
    expect(fixture.componentInstance.model.amount).toBe(9999999);
  });

  it('el importe no puede pasar del saldo del préstamo', async () => {
    await TestBed.configureTestingModule({ imports: [PaymentFormDialogComponent] })
      .compileComponents();
    const fixture = TestBed.createComponent(PaymentFormDialogComponent);
    configurePaymentForm(fixture);
    fixture.componentInstance.model.loanId = 'loan-1';
    fixture.detectChanges();
    await fixture.whenStable();
    const element = fixture.nativeElement as HTMLElement;
    const campo = element
      .querySelector('app-money-input input') as HTMLInputElement;

    // El saldo del préstamo de la prueba es 1,000.
    campo.value = '5000';
    campo.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    expect(fixture.componentInstance.amountExceedsLimit).toBeTrue();
    expect((element.textContent ?? '').replace(/\s+/g, ' '))
      .toContain('El máximo para este cobro es');
    const confirmar = [...element.querySelectorAll('button')]
      .find((boton) => boton.textContent?.includes('Confirmar pago'));
    expect(confirmar?.disabled).toBeTrue();
  });

  it('el préstamo se elige del resultado, no de un desplegable', async () => {
    await TestBed.configureTestingModule({ imports: [PaymentFormDialogComponent] })
      .compileComponents();
    const fixture = TestBed.createComponent(PaymentFormDialogComponent);
    configurePaymentForm(fixture);
    fixture.detectChanges();
    await fixture.whenStable();
    const element = fixture.nativeElement as HTMLElement;

    // El resultado enseña a quién se le cobra y cuánto debe, que es lo que se
    // mira para saber si es el préstamo correcto.
    const resultado = element.querySelector('.loan-results button')!;
    const texto = (resultado.textContent ?? '').replace(/\s+/g, ' ');
    expect(texto).toContain('Ana Martínez');
    expect(texto).toContain('PRE-001');
    expect(texto).toContain('RD$ 1,000.00');
    expect(element.querySelector('select[name="loanId"]')).toBeNull();

    (resultado as HTMLButtonElement).click();
    fixture.detectChanges();
    // Elegido: se enseña cuál es y se puede cambiar sin perder la búsqueda.
    expect(element.querySelector('.selected-loan')).not.toBeNull();
    expect(element.querySelector('.loan-results')).toBeNull();
  });

  it('muestra el documento del backend y emite imprimir y descargar', async () => {
    await TestBed.configureTestingModule({ imports: [PaymentReceiptDialogComponent] })
      .compileComponents();
    const fixture = TestBed.createComponent(PaymentReceiptDialogComponent);
    const download = jasmine.createSpy('download');
    const print = jasmine.createSpy('print');
    // El diálogo ya no maqueta el recibo: enseña el mismo HTML que se
    // imprime y que alimenta el PDF, compuesto por el backend.
    const documentHtml = '<html><body><h2>Detalle del pago</h2></body></html>';
    fixture.componentRef.setInput('receipt', receipt());
    fixture.componentRef.setInput('receiptHtml', documentHtml);
    fixture.componentRef.setInput('loading', false);
    fixture.componentRef.setInput('downloading', false);
    fixture.componentRef.setInput('error', '');
    fixture.componentInstance.downloadRequested.subscribe(download);
    fixture.componentInstance.printRequested.subscribe(print);
    fixture.detectChanges();

    const buttons = fixture.nativeElement.querySelectorAll('.modal-actions button') as NodeListOf<HTMLButtonElement>;
    buttons[0].click();
    buttons[1].click();

    const frame = fixture.nativeElement.querySelector('.receipt-frame') as HTMLIFrameElement;
    expect(fixture.nativeElement.textContent).toContain('REC-001');
    expect(frame).toBeTruthy();
    // En `srcdoc`, intacto: un `blob:` lo bloquea la CSP de producción (`frame-src 'self'`).
    expect(frame.getAttribute('src')).toBeNull();
    expect(frame.srcdoc).toBe(documentHtml);
    // Sandbox vacío: se ve, pero no ejecuta nada ni comparte el origen de la aplicación.
    expect(frame.getAttribute('sandbox')).toBe('');
    expect(print).toHaveBeenCalledTimes(1);
    expect(download).toHaveBeenCalledTimes(1);
  });

  it('sin documento no ofrece imprimir', async () => {
    await TestBed.configureTestingModule({ imports: [PaymentReceiptDialogComponent] })
      .compileComponents();
    const fixture = TestBed.createComponent(PaymentReceiptDialogComponent);
    fixture.componentRef.setInput('receipt', receipt());
    fixture.componentRef.setInput('receiptHtml', '');
    fixture.componentRef.setInput('loading', false);
    fixture.componentRef.setInput('downloading', false);
    fixture.componentRef.setInput('error', '');
    fixture.detectChanges();

    const buttons = fixture.nativeElement.querySelectorAll('.modal-actions button') as NodeListOf<HTMLButtonElement>;
    expect(buttons[0].disabled).toBeTrue();
    expect(fixture.nativeElement.querySelector('.receipt-frame')).toBeNull();
    // Nunca un visor vacío: se explica y el PDF sigue disponible.
    expect(fixture.nativeElement.querySelector('[role="alert"]')?.textContent).toContain('descargar el PDF');
    expect(buttons[1].disabled).toBeFalse();
  });

  it('el estilo del recibo llega intacto al visor', async () => {
    await TestBed.configureTestingModule({ imports: [PaymentReceiptDialogComponent] })
      .compileComponents();
    const fixture = TestBed.createComponent(PaymentReceiptDialogComponent);
    const documentHtml = '<html><head><style>.doc{color:#123456}</style></head><body><div class="doc">Recibo</div></body></html>';
    fixture.componentRef.setInput('receipt', receipt());
    fixture.componentRef.setInput('receiptHtml', documentHtml);
    fixture.componentRef.setInput('loading', false);
    fixture.componentRef.setInput('downloading', false);
    fixture.componentRef.setInput('error', '');
    fixture.detectChanges();
    expect((fixture.nativeElement.querySelector('.receipt-frame') as HTMLIFrameElement).srcdoc).toContain('<style>.doc{color:#123456}</style>');
  });

  it('valida motivo en diálogo de anulación antes de emitir confirmación', async () => {
    await TestBed.configureTestingModule({ imports: [PaymentVoidDialogComponent] })
      .compileComponents();
    const fixture = TestBed.createComponent(PaymentVoidDialogComponent);
    const reasonChange = jasmine.createSpy('reasonChange');
    const confirmed = jasmine.createSpy('confirmed');
    fixture.componentRef.setInput('payment', payment());
    fixture.componentRef.setInput('reason', '');
    fixture.componentRef.setInput('error', '');
    fixture.componentRef.setInput('saving', false);
    fixture.componentInstance.reasonChange.subscribe(reasonChange);
    fixture.componentInstance.confirmed.subscribe(confirmed);
    fixture.detectChanges();
    await fixture.whenStable();

    const textarea = fixture.nativeElement.querySelector('textarea') as HTMLTextAreaElement;
    textarea.value = 'Pago duplicado';
    textarea.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    const submit = fixture.nativeElement.querySelector('.button.danger') as HTMLButtonElement;
    submit.click();

    expect(reasonChange).toHaveBeenCalledWith('Pago duplicado');
    expect(confirmed).toHaveBeenCalledTimes(1);
  });
});

function configureOverview(
  fixture: ReturnType<typeof TestBed.createComponent<PaymentsOverviewComponent>>,
  payments: Payment[]
): void {
  fixture.componentRef.setInput('payments', payments);
  fixture.componentRef.setInput('loading', false);
  fixture.componentRef.setInput('loadError', '');
  fixture.componentRef.setInput('search', '');
  fixture.componentRef.setInput('canCreate', true);
  fixture.componentRef.setInput('canVoid', true);
  fixture.componentRef.setInput('totalByCurrency', [{ currency: 'DOP', amount: 1000 }]);
  fixture.componentRef.setInput('todayTotalByCurrency', [{ currency: 'DOP', amount: 1000 }]);
  fixture.componentRef.setInput('availableReceiptCount', 1);
  fixture.componentRef.setInput('defaultCurrency', 'DOP');
}

function configurePaymentForm(
  fixture: ReturnType<typeof TestBed.createComponent<PaymentFormDialogComponent>>
): void {
  fixture.componentRef.setInput('model', createEmptyPaymentForm({
    idempotencyKey: 'idem-1',
    deviceId: 'device-1'
  }));
  fixture.componentRef.setInput('loans', [{
    id: 'loan-1', loanNumber: 'PRE-001', clientId: 'client-1',
    clientName: 'Ana Martínez', currency: 'DOP', principal: 1000,
    annualInterestRate: 20, installmentCount: 2, frequency: 'MONTHLY',
    totalPayable: 1100, totalInterest: 100, amountPaid: 100,
    balance: 1000, status: 'DISBURSED'
  }]);
  fixture.componentRef.setInput('collectors', []);
  fixture.componentRef.setInput('selectedLoanDetail', null);
  fixture.componentRef.setInput('dueContext', null);
  fixture.componentRef.setInput('eligibleCash', null);
  fixture.componentRef.setInput('loadingLoanDetail', false);
  fixture.componentRef.setInput('loadingCashContext', false);
  fixture.componentRef.setInput('uploadingEvidence', false);
  fixture.componentRef.setInput('saving', false);
  fixture.componentRef.setInput('error', '');
  fixture.componentRef.setInput('allowPrincipalPrepayments', true);
  fixture.componentRef.setInput('principalBlockMessage', '');
  fixture.componentRef.setInput('defaultCurrency', 'DOP');
}

function payment(patch: Partial<Payment> = {}): Payment {
  return {
    id: 'payment-1', receiptNumber: 'REC-2026-8B269B20B4', amount: 1000,
    currency: 'DOP', paymentDate: '2026-08-01T14:00:00.000Z',
    method: 'CASH', paymentType: 'INSTALLMENT', loanId: 'loan-1',
    loanNumber: 'PRE-001', clientName: 'Ana Martínez', receivedBy: 'Owner',
    recordedBy: 'Owner', collectedBy: 'Owner', status: 'CONFIRMED',
    classification: 'INSTALLMENT_REGULAR', operationalDate: '2026-08-01',
    isOperationalToday: true, balanceBefore: 2000, balanceAfter: 1000,
    hasReceipt: true,
    ...patch
  };
}

function receipt() {
  return {
    receiptNumber: 'REC-001', paymentDate: '2026-08-01T14:00:00.000Z',
    operationalDate: '2026-08-01', status: 'CONFIRMED' as const,
    classification: 'INSTALLMENT_REGULAR' as const,
    company: { name: 'AlgoCredito Demo' },
    client: { name: 'Ana Martínez', documentNumber: '00100000001' },
    loan: { id: 'loan-1', number: 'PRE-001' }, currency: 'DOP', amount: 1000,
    allocation: { capital: 800, interest: 150, lateFee: 25, charges: 25, other: 0 },
    balanceBefore: 2000, balanceAfter: 1000, overdueInstallmentsAfter: 0,
    method: 'CASH', receivedBy: 'Owner'
  };
}
