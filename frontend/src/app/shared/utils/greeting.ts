/**
 * Saludo según la hora real, resuelta en la zona horaria de la empresa y no
 * en la del navegador: quien abre el panel desde otro huso ve la hora del
 * negocio, que es la que rige la operación.
 */
export function greeting(timezone?: string | null, now: Date = new Date()): string {
  const hour = hourIn(timezone, now);
  if (hour < 12) return 'Buenos días';
  if (hour < 19) return 'Buenas tardes';
  return 'Buenas noches';
}

function hourIn(timezone: string | null | undefined, now: Date): number {
  if (!timezone) return now.getHours();
  try {
    const formatted = new Intl.DateTimeFormat('en-US', {
      hour: 'numeric',
      hour12: false,
      timeZone: timezone
    }).format(now);
    const hour = Number(formatted);
    // `hour12: false` devuelve 24 a medianoche en algunos motores.
    return Number.isFinite(hour) ? hour % 24 : now.getHours();
  } catch {
    // Una zona horaria inválida no debe romper el encabezado.
    return now.getHours();
  }
}
