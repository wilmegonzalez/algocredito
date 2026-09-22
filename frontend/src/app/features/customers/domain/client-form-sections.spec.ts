import type { ClientForm } from './clients-page.types';
import {
  OPTIONAL_CLIENT_FIELDS,
  alwaysVisibleFields,
  detailsToggleLabel,
  filledOptionalCount,
  isFieldAlwaysVisible,
  shouldExpandDetails
} from './client-form-sections';

const EMPTY: Partial<ClientForm> = {
  address: '',
  province: '',
  municipality: '',
  sector: '',
  occupation: '',
  notes: ''
};

describe('client-form-sections', () => {
  it('nunca pliega un campo obligatorio', () => {
    expect(
      isFieldAlwaysVisible('address', { requireClientAddress: true })
    ).toBeTrue();
    expect(alwaysVisibleFields({ requireClientAddress: true })).toEqual([
      'address'
    ]);
    expect(alwaysVisibleFields({ requireClientAddress: false })).toEqual([]);
  });

  it('mantiene plegado un alta nueva y vacía', () => {
    expect(
      shouldExpandDetails({
        model: EMPTY,
        editing: false,
        requirements: { requireClientAddress: false }
      })
    ).toBeFalse();
  });

  it('abre el bloque al editar una ficha existente', () => {
    expect(
      shouldExpandDetails({
        model: EMPTY,
        editing: true,
        requirements: { requireClientAddress: false }
      })
    ).toBeTrue();
  });

  it('abre el bloque cuando un borrador recuperado ya traía datos', () => {
    expect(
      shouldExpandDetails({
        model: { ...EMPTY, sector: 'Los Prados' },
        editing: false,
        requirements: { requireClientAddress: false }
      })
    ).toBeTrue();
  });

  it('no cuenta la dirección obligatoria, que ya se ve arriba', () => {
    const model = { ...EMPTY, address: 'Calle 1' };
    expect(
      filledOptionalCount(model, { requireClientAddress: true })
    ).toBe(0);
    expect(
      filledOptionalCount(model, { requireClientAddress: false })
    ).toBe(1);
  });

  it('no abre el bloque solo porque la dirección obligatoria tenga valor', () => {
    expect(
      shouldExpandDetails({
        model: { ...EMPTY, address: 'Calle 1' },
        editing: false,
        requirements: { requireClientAddress: true }
      })
    ).toBeFalse();
  });

  it('ignora el espacio en blanco al contar campos con datos', () => {
    expect(
      filledOptionalCount(
        { ...EMPTY, notes: '   ' },
        { requireClientAddress: false }
      )
    ).toBe(0);
  });

  it('anuncia cuántos campos ocultos llevan datos', () => {
    expect(detailsToggleLabel({ expanded: false, filledCount: 0 }))
      .toBe('Añadir información adicional');
    expect(detailsToggleLabel({ expanded: false, filledCount: 2 }))
      .toBe('Información adicional (2 con datos)');
    expect(detailsToggleLabel({ expanded: true, filledCount: 2 }))
      .toBe('Ocultar información adicional');
  });

  it('cubre todos los campos opcionales declarados', () => {
    const full = OPTIONAL_CLIENT_FIELDS.reduce<Partial<ClientForm>>(
      (accumulator, field) => ({ ...accumulator, [field]: 'x' }),
      {}
    );
    expect(
      filledOptionalCount(full, { requireClientAddress: false })
    ).toBe(OPTIONAL_CLIENT_FIELDS.length);
  });
});
