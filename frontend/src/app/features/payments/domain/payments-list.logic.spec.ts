import {
  PAYMENT_LIST_VIEWS,
  PAYMENT_PAGE_SIZES,
  PAYMENT_STATUS_FILTERS,
  readPaymentListView,
  readPaymentPageSize,
  readPaymentStatusFilter
} from './payments-list.logic';

describe('listado de pagos y cobros', () => {
  it('abre en la tabla, que es donde se comparan recibos', () => {
    expect(readPaymentListView('CARDS')).toBe('CARDS');
    expect(readPaymentListView('GALERIA')).toBe('TABLE');
    expect(readPaymentListView(null)).toBe('TABLE');
    expect(PAYMENT_LIST_VIEWS.map((view) => view.value))
      .toEqual(['CARDS', 'TABLE', 'COMPACT']);
  });

  /*
   * Los valores son los que entiende el servidor. Uno inventado se ignora y se
   * enseña el historial entero, nunca una lista vacía sin explicación.
   */
  it('solo acepta estados que el servidor entiende', () => {
    expect(PAYMENT_STATUS_FILTERS.map((item) => item.value))
      .toEqual(['', 'CONFIRMED', 'VOIDED']);
    expect(readPaymentStatusFilter('VOIDED')).toBe('VOIDED');
    expect(readPaymentStatusFilter('ANULADO')).toBe('');
    expect(readPaymentStatusFilter(null)).toBe('');
  });

  it('solo acepta tamaños de página que el servidor admite', () => {
    expect(PAYMENT_PAGE_SIZES).toEqual([25, 50, 100]);
    expect(readPaymentPageSize('100')).toBe(100);
    // 500 supera el máximo del backend; 0 y la basura no son un tamaño.
    expect(readPaymentPageSize('500')).toBe(25);
    expect(readPaymentPageSize('muchos')).toBe(25);
  });
});
