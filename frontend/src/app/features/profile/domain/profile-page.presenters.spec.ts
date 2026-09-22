import { formatDate, registerLocaleData } from '@angular/common';
import localeEsDo from '@angular/common/locales/es-DO';
import { DATE } from '../../../shared/format/date-format';
registerLocaleData(localeEsDo);
import {
  mfaRecoveryCodesClipboard,
  mfaRecoveryCodesDocument,
  otherSessionCount,
  profileAccessDaysLabel,
  profileInitials,
  revokedOtherSessionsMessage,
  sessionBrowserLabel,
  sessionDeviceLabel,
  sessionDurationOptions,
  sessionPreferenceConfirmationMessage,
  sessionRevocationDetail,
  sessionRevocationMessage
} from './profile-page.presenters';

describe('profile page presenters', () => {
  it('presenta iniciales y días de acceso sin cambiar sus etiquetas', () => {
    expect(profileInitials('Ana María Pérez')).toBe('AM');
    expect(profileInitials(null)).toBe('U');
    expect(profileInitials('')).toBe('');
    expect(profileAccessDaysLabel([1, 3, 7, 8])).toBe('Lun, Mié, Dom');
  });

  it('construye opciones desde quince minutos hasta el máximo exacto', () => {
    expect(sessionDurationOptions()).toEqual([15, 30, 45, 60, 120, 180, 240]);
    expect(sessionDurationOptions(180)).toEqual([15, 30, 45, 60, 120, 180]);
    expect(sessionDurationOptions(30)).toEqual([15, 30]);
    expect(sessionDurationOptions(90)).toEqual([15, 30, 45, 60, 90]);
    expect(sessionPreferenceConfirmationMessage(240))
      .toBe('Tus sesiones podrán durar hasta 4 horas.');
  });

  it('cuenta únicamente las sesiones adicionales', () => {
    expect(otherSessionCount([
      { isCurrent: true },
      { isCurrent: false },
      { isCurrent: false }
    ])).toBe(2);
  });

  it('identifica navegador y dispositivo respetando la prioridad actual', () => {
    expect(sessionBrowserLabel()).toBe('Cliente desconocido');
    expect(sessionBrowserLabel('Chrome/120 Safari/537 Edg/120'))
      .toBe('Microsoft Edge');
    expect(sessionBrowserLabel('Firefox/123')).toBe('Firefox');
    expect(sessionBrowserLabel('Chrome/123 Safari/537')).toBe('Google Chrome');
    expect(sessionBrowserLabel('Safari/617')).toBe('Safari');
    expect(sessionBrowserLabel('curl/8')).toBe('Cliente API');

    expect(sessionDeviceLabel()).toBe('Dispositivo no identificado');
    expect(sessionDeviceLabel('iPad Macintosh')).toBe('Dispositivo móvil');
    expect(sessionDeviceLabel('Macintosh')).toBe('Mac');
    expect(sessionDeviceLabel('Windows NT')).toBe('Windows');
    expect(sessionDeviceLabel('X11 Linux')).toBe('Linux');
  });

  it('presenta la confirmación y el resultado de revocar sesiones', () => {
    const lastSeenAt = '2026-07-30T18:05:00.000Z';

    expect(sessionRevocationMessage({ userAgent: 'Firefox/123' }))
      .toBe('Firefox perderá el acceso inmediatamente.');
    expect(sessionRevocationDetail({ lastSeenAt })).toBe(
      `Última actividad: ${formatDate(lastSeenAt, DATE.dateTime, 'es-DO')}. Sus tokens y pruebas dejarán de ser válidos.`
    );
    expect(revokedOtherSessionsMessage(1))
      .toBe('Se cerró una sesión adicional.');
    expect(revokedOtherSessionsMessage(2))
      .toBe('Se cerraron 2 sesiones adicionales.');
  });

  it('prepara códigos MFA para copiar y descargar exactamente', () => {
    const codes = ['AAAA-BBBB', 'CCCC-DDDD'];

    expect(mfaRecoveryCodesClipboard(codes))
      .toBe('AAAA-BBBB\nCCCC-DDDD');
    expect(mfaRecoveryCodesDocument(codes, 'AlgoCredito')).toBe(
      'AlgoCredito · Códigos de recuperación MFA\n\nAAAA-BBBB\nCCCC-DDDD\n'
    );
  });
});
