export function normalizeClientLocationName(value: string): string {
  return value.trim().replace(/\s+/g, ' ').toLocaleLowerCase('es');
}

export function normalizeClientDetailReason(value: string): string {
  return value.trim();
}

export function clientDetailApiErrorMessage(
  errorResponse: unknown,
  fallback: string
): string {
  const response = errorResponse as { error?: { message?: string } };
  return response?.error?.message ?? fallback;
}
