import {
  DRAFT_TTL_MS,
  DRAFT_VERSION,
  draftAgeLabel,
  draftKey,
  isUsableDraft,
  parseDraft,
  worthSaving,
  type StoredDraft
} from './draft-storage.logic';

function draft(overrides: Partial<StoredDraft<unknown>> = {}): StoredDraft<unknown> {
  return {
    version: DRAFT_VERSION,
    draftId: 'd1',
    savedAt: Date.now(),
    value: { firstName: 'Ana' },
    ...overrides
  };
}

describe('borradores de formularios largos', () => {
  it('la clave separa empresa y usuario', () => {
    // Un ordenador compartido, o alguien que atiende dos empresas: el
    // borrador de uno no puede salir en la pantalla del otro.
    const mio = draftKey({ kind: 'client', tenantId: 't1', userId: 'u1' });
    const deOtro = draftKey({ kind: 'client', tenantId: 't1', userId: 'u2' });
    const deOtraEmpresa = draftKey({ kind: 'client', tenantId: 't2', userId: 'u1' });
    const deOtroFormulario = draftKey({ kind: 'loan', tenantId: 't1', userId: 'u1' });

    expect(new Set([mio, deOtro, deOtraEmpresa, deOtroFormulario]).size).toBe(4);
  });

  it('un borrador de otra versión del formulario no se recupera', () => {
    // Meter datos viejos en campos que ya no significan lo mismo es peor
    // que perder el borrador.
    expect(isUsableDraft(draft({ version: DRAFT_VERSION - 1 }))).toBeFalse();
  });

  it('un borrador caducado no se ofrece', () => {
    const ahora = Date.now();
    expect(isUsableDraft(draft({ savedAt: ahora - DRAFT_TTL_MS + 1000 }), ahora)).toBeTrue();
    expect(isUsableDraft(draft({ savedAt: ahora - DRAFT_TTL_MS - 1000 }), ahora)).toBeFalse();
  });

  it('un borrador sin identificador o con fecha inválida se descarta', () => {
    // Sin `draftId` no hay forma de ligarlo a una clave de idempotencia.
    expect(isUsableDraft(draft({ draftId: '' }))).toBeFalse();
    expect(isUsableDraft(draft({ savedAt: Number.NaN }))).toBeFalse();
    expect(isUsableDraft(null)).toBeFalse();
  });

  it('un borrador ilegible nunca impide abrir el formulario', () => {
    expect(parseDraft('{esto no es json')).toBeNull();
    expect(parseDraft(null)).toBeNull();
    expect(parseDraft('"una cadena"')).toBeNull();
    expect(parseDraft('[1,2,3]')).not.toBeNull();
  });

  it('solo se guarda lo que es trabajo de verdad', () => {
    // Un formulario recién abierto no es trabajo que perder.
    expect(worthSaving({})).toBeFalse();
    expect(worthSaving({ firstName: 'A' })).toBeFalse();
    expect(worthSaving({ firstName: 'Ana' })).toBeFalse();
    expect(worthSaving({ firstName: 'Ana', lastName: 'Peña' })).toBeTrue();
    // Los vacíos y los booleanos por defecto no cuentan como contenido.
    expect(worthSaving({
      firstName: 'Ana', lastName: '', notes: null, active: true
    })).toBeFalse();
    expect(worthSaving({ amount: 5000, loanId: 'l1' })).toBeTrue();
    expect(worthSaving({ tags: ['uno'], firstName: 'Ana' })).toBeTrue();
  });

  it('la antigüedad se explica en palabras al ofrecer la recuperación', () => {
    const ahora = Date.now();
    expect(draftAgeLabel(ahora, ahora)).toBe('hace unos segundos');
    expect(draftAgeLabel(ahora - 60_000, ahora)).toBe('hace 1 minuto');
    expect(draftAgeLabel(ahora - 25 * 60_000, ahora)).toBe('hace 25 minutos');
    expect(draftAgeLabel(ahora - 2 * 3_600_000, ahora)).toBe('hace 2 horas');
    expect(draftAgeLabel(ahora - 3 * 86_400_000, ahora)).toBe('hace 3 días');
  });
});
