import {
  auditActionLabel,
  codeLabel,
  displayValue,
  fieldLabel,
  requirementLabel,
  shortMonthLabel,
  statusLabel
} from './ui-language';

describe('capa de lenguaje de interfaz', () => {
  it('traduce estados internos sin modificar su valor', () => {
    expect(statusLabel('PENDING_APPROVAL')).toBe('Pendiente de aprobación');
    expect(statusLabel('APPROVED_PENDING_DOCUMENTS')).toBe('Aprobado, pendiente de documentos');
  });

  it('traduce acciones y campos de auditoría', () => {
    expect(auditActionLabel('PAYMENT_REVERSED')).toBe('Pago revertido');
    expect(auditActionLabel('GEOLOCATION_CAPTURED')).toBe('Ubicación registrada');
    expect(auditActionLabel('GEOLOCATION_RETENTION_PURGED')).toBe('Ubicaciones vencidas eliminadas');
    expect(auditActionLabel('CASH_SESSION_OWNER_DIRECT_CLOSED'))
      .toBe('Jornada cerrada directamente por el propietario');
    expect(fieldLabel('previousStatus')).toBe('Estado anterior');
    expect(fieldLabel('accuracyMeters')).toBe('Precisión informada (metros)');
  });

  it('presenta valores compuestos sin JSON técnico', () => {
    expect(displayValue({ previousStatus: 'PENDING_APPROVAL', newStatus: 'APPROVED' }))
      .toBe('Estado anterior: Pendiente de aprobación · Estado nuevo: Aprobado');
  });

  it('traduce requisitos y códigos operativos', () => {
    expect(requirementLabel('PRODUCT_DOCUMENTS')).toBe('Documentos requeridos por el producto');
    expect(codeLabel('CALL')).toBe('Llamada');
    expect(statusLabel('READY_TO_APPLY')).toBe('Listo para aplicar');
  });

  it('presenta abreviaturas mensuales del servidor en español', () => {
    expect(shortMonthLabel('Apr')).toBe('abr');
    expect(shortMonthLabel('Dec')).toBe('dic');
  });
});
