import { environment } from './environments/environment';
import { loadRuntimeConfig, normalizeApiBaseUrl } from './runtime-config';

describe('runtime API configuration', () => {
  const originalApiUrl = environment.apiUrl;

  afterEach(() => { environment.apiUrl = originalApiUrl; });

  it('normaliza un FQDN del API hacia /api', () => {
    expect(normalizeApiBaseUrl(
      'https://api-credito.algoback.com', 'https:'
    )).toBe('https://api-credito.algoback.com/api');
  });

  it('rechaza HTTP cuando frontend usa HTTPS', () => {
    expect(() => normalizeApiBaseUrl(
      'http://api-credito.algoback.com', 'https:'
    )).toThrowError(/HTTPS/);
  });

  it('cambia FQDN del API sin recompilar Angular', async () => {
    const firstFetch = jasmine.createSpy('firstFetch').and.resolveTo(
      new Response(JSON.stringify({ apiBaseUrl: 'https://api-a.algoback.com' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      })
    );
    await loadRuntimeConfig(firstFetch, 'https:');
    expect(environment.apiUrl).toBe('https://api-a.algoback.com/api');

    const secondFetch = jasmine.createSpy('secondFetch').and.resolveTo(
      new Response(JSON.stringify({ apiBaseUrl: 'https://api-b.algoback.com' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      })
    );
    await loadRuntimeConfig(secondFetch, 'https:');
    expect(environment.apiUrl).toBe('https://api-b.algoback.com/api');
  });
});
