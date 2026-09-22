import { formatDate } from '@angular/common';
import { DATE } from '../../../shared/format/date-format';
import type { AuthSession } from '../../auth/models/auth.models';

const ACCESS_DAY_LABELS: Readonly<Record<number, string>> = {
  1: 'Lun',
  2: 'Mar',
  3: 'Mié',
  4: 'Jue',
  5: 'Vie',
  6: 'Sáb',
  7: 'Dom'
};

export function profileInitials(name: string | null | undefined): string {
  return (name ?? 'U').split(' ').slice(0, 2)
    .map((part) => part[0])
    .join('')
    .toUpperCase();
}

export function profileAccessDaysLabel(days: readonly number[]): string {
  return days
    .map((day) => ACCESS_DAY_LABELS[day])
    .filter(Boolean)
    .join(', ');
}

export function sessionDurationOptions(maximum = 240): number[] {
  const values = [15, 30, 45];
  for (let minutes = 60; minutes <= maximum; minutes += 60) values.push(minutes);
  values.push(maximum);
  return [...new Set(values.filter((minutes) => minutes <= maximum))]
    .sort((left, right) => left - right);
}

export function sessionDurationLabel(minutes: number): string {
  if (minutes < 60) return `${minutes} minutos`;
  if (minutes % 60 === 0) {
    const hours = minutes / 60;
    return `${hours} ${hours === 1 ? 'hora' : 'horas'}`;
  }
  return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

export function otherSessionCount(
  sessions: readonly Pick<AuthSession, 'isCurrent'>[]
): number {
  return sessions.filter((session) => !session.isCurrent).length;
}

export function sessionBrowserLabel(userAgent?: string): string {
  if (!userAgent) return 'Cliente desconocido';
  if (userAgent.includes('Edg/')) return 'Microsoft Edge';
  if (userAgent.includes('Firefox/')) return 'Firefox';
  if (userAgent.includes('Chrome/')) return 'Google Chrome';
  if (userAgent.includes('Safari/')) return 'Safari';
  return 'Cliente API';
}

export function sessionDeviceLabel(userAgent?: string): string {
  if (!userAgent) return 'Dispositivo no identificado';
  if (/iPhone|iPad|Android/i.test(userAgent)) return 'Dispositivo móvil';
  if (/Macintosh|Mac OS X/i.test(userAgent)) return 'Mac';
  if (/Windows/i.test(userAgent)) return 'Windows';
  if (/Linux/i.test(userAgent)) return 'Linux';
  return 'Dispositivo no identificado';
}

export function sessionRevocationMessage(
  session: Pick<AuthSession, 'userAgent'>
): string {
  return `${sessionBrowserLabel(session.userAgent)} perderá el acceso inmediatamente.`;
}

export function sessionRevocationDetail(
  session: Pick<AuthSession, 'lastSeenAt'>
): string {
  // Mismo formato que el resto de la aplicación. `toLocaleString` escribía
  // `26/8/2026, 15:40:00`: año corto, sin ceros y con segundos.
  const cuando = formatDate(session.lastSeenAt, DATE.dateTime, 'es-DO');
  return `Última actividad: ${cuando}. Sus tokens y pruebas dejarán de ser válidos.`;
}

export function sessionPreferenceConfirmationMessage(
  sessionDurationMinutes: number
): string {
  return `Tus sesiones podrán durar hasta ${sessionDurationLabel(sessionDurationMinutes)}.`;
}

export function revokedOtherSessionsMessage(revokedCount: number): string {
  return revokedCount === 1
    ? 'Se cerró una sesión adicional.'
    : `Se cerraron ${revokedCount} sesiones adicionales.`;
}

export function mfaRecoveryCodesClipboard(codes: readonly string[]): string {
  return codes.join('\n');
}

export function mfaRecoveryCodesDocument(
  codes: readonly string[],
  appName: string
): string {
  return `${appName} · Códigos de recuperación MFA\n\n${codes.join('\n')}\n`;
}
