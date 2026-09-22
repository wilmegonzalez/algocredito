import {
  CLIENT_APPROVAL_FILTERS,
  CLIENT_LIST_VIEWS,
  CLIENT_PAGE_SIZES,
  readClientApprovalFilter,
  readClientListView,
  readClientPageSize
} from './clients-list.logic';

describe('listado de clientes', () => {
  it('vuelve a la tabla cuando lo guardado no es una vista', () => {
    expect(readClientListView('CARDS')).toBe('CARDS');
    expect(readClientListView('COMPACT')).toBe('COMPACT');
    expect(readClientListView('GALERIA')).toBe('TABLE');
    expect(readClientListView(null)).toBe('TABLE');
  });

  it('ofrece las mismas tres vistas que los demás listados', () => {
    expect(CLIENT_LIST_VIEWS.map((view) => view.value))
      .toEqual(['CARDS', 'TABLE', 'COMPACT']);
  });

  /*
   * Los valores del filtro son los que entiende el backend. Uno inventado se
   * ignora y se enseña el directorio entero, nunca una lista vacía sin motivo.
   */
  it('solo acepta estados de aprobación que el servidor entiende', () => {
    expect(CLIENT_APPROVAL_FILTERS.map((item) => item.value)).toEqual([
      '', 'PENDING_APPROVAL', 'RETURNED_FOR_CORRECTION', 'APPROVED', 'REJECTED'
    ]);
    expect(readClientApprovalFilter('PENDING_APPROVAL')).toBe('PENDING_APPROVAL');
    expect(readClientApprovalFilter('CUALQUIER_COSA')).toBe('');
    expect(readClientApprovalFilter(null)).toBe('');
  });

  it('solo acepta tamaños de página que el servidor admite', () => {
    expect(CLIENT_PAGE_SIZES).toEqual([25, 50, 100]);
    expect(readClientPageSize('100')).toBe(100);
    // 500 supera el máximo del backend; 0 y la basura no son un tamaño.
    expect(readClientPageSize('500')).toBe(25);
    expect(readClientPageSize('0')).toBe(25);
    expect(readClientPageSize('muchos')).toBe(25);
  });
});
