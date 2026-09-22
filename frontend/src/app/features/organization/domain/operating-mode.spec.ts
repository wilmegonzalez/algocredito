import {
  COMPLETE_MODE,
  SIMPLE_MODE,
  detectMode,
  modeDescription,
  modeLabel,
  policiesForMode,
  type DocumentaryPolicies
} from './operating-mode';

describe('operating-mode', () => {
  it('reconoce el registro simple', () => {
    expect(detectMode(SIMPLE_MODE)).toBe('SIMPLE');
  });

  it('reconoce el expediente completo', () => {
    expect(detectMode(COMPLETE_MODE)).toBe('COMPLETE');
  });

  it('llama personalizado a cualquier mezcla', () => {
    const mixed: DocumentaryPolicies = {
      ...COMPLETE_MODE,
      requireSignedContractForDisbursement: false
    };
    expect(detectMode(mixed)).toBe('CUSTOM');
  });

  it('el registro simple no exige ningún documento ni aprobación', () => {
    expect(Object.values(SIMPLE_MODE).every((value) => value === false))
      .toBeTrue();
    expect(SIMPLE_MODE.requireClientDocument).toBeFalse();
    expect(SIMPLE_MODE.requireClientEmail).toBeFalse();
    expect(SIMPLE_MODE.requireClientAddress).toBeFalse();
  });

  /**
   * Escanear cada contrato firmado es trabajo extra que muchas empresas con
   * expediente completo no hacen. Si el preajuste lo encendiera, elegir
   * «Expediente completo» bloquearía desembolsos sin avisar.
   */
  it('el expediente completo no obliga a adjuntar la copia escaneada', () => {
    expect(COMPLETE_MODE.requireSignedContractCopyForDisbursement).toBeFalse();
  });

  it('devuelve una copia, no el preajuste compartido', () => {
    const first = policiesForMode('SIMPLE');
    first!.requireLoanApproval = true;
    expect(SIMPLE_MODE.requireLoanApproval).toBeFalse();
  });

  it('personalizado no es algo que se aplique', () => {
    expect(policiesForMode('CUSTOM')).toBeNull();
  });

  it('cada modo se explica con su nombre y su alcance', () => {
    expect(modeLabel('SIMPLE')).toBe('Registro simple');
    expect(modeLabel('COMPLETE')).toBe('Expediente completo');
    expect(modeLabel('CUSTOM')).toBe('Personalizado');
    expect(modeDescription('SIMPLE')).toContain('sin aprobaciones');
    expect(modeDescription('COMPLETE')).toContain('contrato firmado');
  });
});
