export function initials(name: string, fallback = 'U'): string {
  const value = name.trim();
  if (!value) return fallback.slice(0, 2).toUpperCase();
  return value
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0] ?? '')
    .join('')
    .toUpperCase();
}

export function accessRoleLabel(role: string): string {
  return {
    OWNER: 'Propietario',
    ADMIN: 'Administrador',
    COLLECTOR: 'Cobrador',
    VIEWER: 'Consulta'
  }[role] ?? role;
}
