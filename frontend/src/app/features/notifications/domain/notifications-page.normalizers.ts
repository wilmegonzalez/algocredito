export function notificationApiErrorMessage(
  error: { error?: { message?: string } } | null | undefined,
  fallback: string
): string {
  return error?.error?.message ?? fallback;
}

export function notificationReadAt(
  currentReadAt: string | undefined,
  capturedAt: string
): string {
  return currentReadAt || capturedAt;
}
