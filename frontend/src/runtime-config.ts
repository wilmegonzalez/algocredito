import { environment } from './environments/environment';

export interface FrontendRuntimeConfig {
  apiBaseUrl: string;
}

export function normalizeApiBaseUrl(value: unknown, pageProtocol: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error('runtime-config.json requiere apiBaseUrl.');
  }
  const input = value.trim().replace(/\/+$/, '');
  if (input.startsWith('/')) {
    if (input !== '/api') throw new Error('apiBaseUrl relativo debe ser /api.');
    return input;
  }

  const parsed = new URL(input);
  if (!['http:', 'https:'].includes(parsed.protocol)
      || parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new Error('apiBaseUrl no es un origen HTTP válido.');
  }
  if (pageProtocol === 'https:' && parsed.protocol !== 'https:') {
    throw new Error('apiBaseUrl debe usar HTTPS cuando frontend usa HTTPS.');
  }
  if (parsed.pathname !== '/' && parsed.pathname !== '/api') {
    throw new Error('apiBaseUrl solo admite origen o ruta /api.');
  }
  return `${parsed.origin}/api`;
}

export async function loadRuntimeConfig(
  fetchConfig: typeof fetch = fetch,
  pageProtocol: string = window.location.protocol
): Promise<void> {
  const response = await fetchConfig('/runtime-config.json', {
    cache: 'no-store',
    credentials: 'same-origin',
    headers: { Accept: 'application/json' }
  });
  if (!response.ok) {
    throw new Error(`No se pudo cargar runtime-config.json (${response.status}).`);
  }
  const payload = await response.json() as Partial<FrontendRuntimeConfig>;
  environment.apiUrl = normalizeApiBaseUrl(payload.apiBaseUrl, pageProtocol);
}
