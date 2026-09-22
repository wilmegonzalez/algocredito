import {
  CONTRACT_PLACEHOLDERS,
  PREVIEW_VALUES,
  renderTemplatePreview,
  STARTER_TEMPLATE,
  TEMPLATE_MINIMUM_LENGTH,
  unknownPlaceholders,
  usedPlaceholders
} from './contract-template';

describe('contract-template', () => {
  it('detecta marcadores que el backend nunca rellenará', () => {
    expect(unknownPlaceholders('Hola {{clientName}} y {{noExiste}}'))
      .toEqual(['noExiste']);
  });

  it('no repite el mismo marcador desconocido', () => {
    expect(unknownPlaceholders('{{malo}} y otra vez {{malo}}'))
      .toEqual(['malo']);
  });

  it('acepta un texto sin marcadores', () => {
    expect(unknownPlaceholders('Contrato sin campos variables')).toEqual([]);
  });

  it('informa de los marcadores realmente usados', () => {
    const used = usedPlaceholders('{{clientName}} debe {{totalPayable}}');
    expect(used).toEqual(['clientName', 'totalPayable']);
  });

  /**
   * Si el texto de ejemplo trajera un marcador inexistente, el primer
   * contrato de cada empresa nueva saldría con un hueco en mitad de una
   * cláusula.
   */
  it('el texto de ejemplo solo usa marcadores válidos', () => {
    expect(unknownPlaceholders(STARTER_TEMPLATE)).toEqual([]);
  });

  it('el texto de ejemplo aprovecha todos los campos del crédito', () => {
    expect(usedPlaceholders(STARTER_TEMPLATE).length)
      .toBe(CONTRACT_PLACEHOLDERS.length);
  });

  it('el texto de ejemplo supera el mínimo que exige el backend', () => {
    expect(STARTER_TEMPLATE.trim().length)
      .toBeGreaterThan(TEMPLATE_MINIMUM_LENGTH);
  });
});

describe('vista previa del contrato', () => {
  it('sustituye los marcadores igual que el backend', () => {
    expect(renderTemplatePreview('Cliente: {{clientName}}'))
      .toBe('Cliente: Ana Martínez Peralta');
  });

  /**
   * El backend sustituye un marcador desconocido por cadena vacía, sin
   * error. La vista previa tiene que enseñar ese hueco, no disimularlo: es
   * exactamente lo que saldrá impreso.
   */
  it('deja vacío el marcador que no existe, igual que el contrato real', () => {
    expect(renderTemplatePreview('Hola {{noExiste}}.')).toBe('Hola .');
  });

  it('no toca el texto sin marcadores', () => {
    expect(renderTemplatePreview('Cláusula sin campos.'))
      .toBe('Cláusula sin campos.');
  });

  it('sustituye todas las apariciones del mismo marcador', () => {
    expect(renderTemplatePreview('{{currency}} 10 y {{currency}} 20'))
      .toBe('DOP 10 y DOP 20');
  });

  it('el texto de ejemplo se previsualiza sin dejar marcadores sueltos', () => {
    expect(renderTemplatePreview(STARTER_TEMPLATE)).not.toContain('{{');
  });

  it('hay un valor de ejemplo para cada marcador declarado', () => {
    for (const field of CONTRACT_PLACEHOLDERS) {
      expect(PREVIEW_VALUES[field.key]).toBeDefined();
    }
  });

  it('admite valores propios para la vista previa', () => {
    expect(renderTemplatePreview('{{clientName}}', { clientName: 'Otro' }))
      .toBe('Otro');
  });
});
