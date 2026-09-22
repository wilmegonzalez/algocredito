export type InputFilterMode =
  | 'integer'
  | 'decimal'
  | 'document'
  | 'passport'
  | 'phone';

export function sanitizeFilteredInput(value: string, mode: InputFilterMode): string {
  if (mode === 'integer') return value.replace(/\D/g, '');
  if (mode === 'document') return value.replace(/[^0-9 -]/g, '');
  if (mode === 'passport') return value.replace(/[^A-Za-z0-9 -]/g, '');
  if (mode === 'phone') return value.replace(/[^0-9+() .-]/g, '');

  const normalized = value.replace(',', '.').replace(/[^0-9.]/g, '');
  const dot = normalized.indexOf('.');
  if (dot < 0) return normalized;
  return `${normalized.slice(0, dot + 1)}${normalized.slice(dot + 1).replace(/\./g, '')}`;
}
