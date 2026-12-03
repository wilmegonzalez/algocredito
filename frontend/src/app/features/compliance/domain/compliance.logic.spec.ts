import { applicability, availabilityLabel, datesValid, eventLabel, recordState, sectionFrom } from './compliance.logic';
import type { ComplianceObligation } from './compliance.models';

describe('Cumplimiento: lógica de presentación', () => {
  it('sección desconocida vuelve al resumen', () => {
    expect(sectionFrom('gobierno')).toBe('gobierno');
    expect(sectionFrom('casos')).toBe('resumen');
    expect(sectionFrom(null)).toBe('resumen');
  });

  it('cada estado tiene etiqueta legible y tono, sin códigos internos', () => {
    for (const status of ['PROPOSED', 'DRAFT', 'APPROVED', 'ACTIVE', 'REJECTED', 'WITHDRAWN', 'SUPERSEDED', 'REPLACED', 'REVOKED']) {
      expect(recordState(status).label).not.toBe(status);
    }
    expect(recordState('ACTIVE').tone).toBe('POSITIVE');
  });

  it('lo pendiente de confirmar se presenta como pendiente, no como aplicable', () => {
    const base = { code: 'X', title: '', legalReference: '', kind: 'LEGAL', verificationStatus: 'PENDING_CONFIRMATION', plannedPhase: 'C6' } as const;
    const pending = { ...base, applicability: 'PENDING_CONFIRMATION', availability: 'PLANNED' } as ComplianceObligation;
    expect(applicability(pending).tone).toBe('WARNING');
    expect(availabilityLabel(pending)).toContain('C6');
  });

  it('valida la vigencia y nombra los eventos sin código', () => {
    expect(datesValid('2026-01-01', '')).toBeTrue();
    expect(datesValid('2026-02-01', '2026-01-01')).toBeFalse();
    expect(eventLabel('OFFICER_CONFIRMED')).toBe('Designación de oficial confirmada');
    expect(eventLabel('ALGO_NUEVO')).toBe('Evento de cumplimiento');
  });
});
