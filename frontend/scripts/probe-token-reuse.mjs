// Diagnóstico manual para un entorno de desarrollo autorizado. No guarda credenciales.
import { chromium } from '@playwright/test';

const target = process.argv[2];
let address;
try { address = new URL(target); } catch { /* argumento inválido */ }
if (!address || !['http:', 'https:'].includes(address.protocol)
  || !['localhost', '127.0.0.1', 'safe.coopbueno.local'].includes(address.hostname)) {
  console.error('Uso: node scripts/probe-token-reuse.mjs https://safe.coopbueno.local');
  process.exit(2);
}

const origin = address.origin;
const browser = await chromium.launch({ headless: false });
const contextOptions = { ignoreHTTPSErrors: true };
const source = await browser.newContext(contextOptions);
const destination = await browser.newContext(contextOptions);
const page = await source.newPage();
let recentRequest;
let running = false;

page.on('request', (request) => {
  const url = new URL(request.url());
  const authorization = request.headers()['authorization'];
  const match = authorization?.match(/^(Bearer|DPoP)\s+(.+)$/iu);
  if (url.origin === origin && request.method() === 'GET'
    && ['fetch', 'xhr'].includes(request.resourceType()) && match) {
    recentRequest = { url: request.url(), scheme: match[1], token: match[2] };
  }
});

await page.exposeFunction('runTokenReuseProbe', async (tokens) => {
  if (running) return;
  running = true;
  try {
    const report = async (message) => page.evaluate((value) => {
      const output = document.querySelector('#token-reuse-result');
      if (output) output.textContent = value;
    }, message);
    if (!tokens.length) {
      await report('No se encontró un posible token de acceso en sessionStorage. No se envió ninguna solicitud.');
      return;
    }
    if (!recentRequest) {
      await report('Se encontró un posible token. Abre una sección que cargue datos y vuelve a pulsar el botón para identificar una petición autenticada de lectura.');
      return;
    }
    if (!tokens.includes(recentRequest.token)) {
      await report('El token de sessionStorage no coincide con el de la petición autenticada. No se envió ninguna solicitud.');
      return;
    }
    const otherPage = await destination.newPage();
    await otherPage.goto(origin);
    const result = await otherPage.evaluate(async ({ url, authorization }) => {
      const probe = async (headers) => {
        const response = await fetch(url, {
          method: 'GET', headers, credentials: 'omit',
          cache: 'no-store', redirect: 'manual'
        });
        return { status: response.status, redirected: response.type === 'opaqueredirect' };
      };
      return {
        baseline: await probe({}),
        copied: await probe({ Authorization: authorization })
      };
    }, {
      url: recentRequest.url,
      authorization: `${recentRequest.scheme} ${recentRequest.token}`
    });
    await otherPage.close();
    const baselineOpen = result.baseline.status >= 200 && result.baseline.status < 300;
    const copiedOpen = result.copied.status >= 200 && result.copied.status < 300;
    const verdict = baselineOpen
      ? `Resultado inconcluso: la misma ruta responde sin token (HTTP ${result.baseline.status}).`
      : copiedOpen
        ? `ALERTA: el token funcionó en el navegador aislado (HTTP ${result.copied.status}).`
        : `La petición con el token copiado no obtuvo acceso (HTTP ${result.copied.status}${result.copied.redirected ? ', redirección' : ''}).`;
    await report(`Token encontrado en sessionStorage y confirmado en una petición real. ${verdict}`);
  } catch {
    await page.evaluate(() => {
      const output = document.querySelector('#token-reuse-result');
      if (output) output.textContent = 'La prueba no se completó. Revisa la conexión local y vuelve a intentarlo.';
    });
  } finally {
    running = false;
  }
});

await page.addInitScript(() => {
  const mount = () => {
    if (document.querySelector('#token-reuse-probe')) return;
    const panel = document.createElement('div');
    panel.id = 'token-reuse-probe';
    panel.style.cssText = 'position:fixed;bottom:12px;right:12px;z-index:2147483647;background:#fff;color:#111;padding:12px;border:2px solid #333;max-width:330px;font:14px sans-serif';
    const button = document.createElement('button');
    button.textContent = 'Probar reutilización de token';
    button.onclick = () => {
      const tokens = [];
      try {
        const inspect = (value, key = '', depth = 0) => {
          if (depth > 4) return;
          if (typeof value === 'string') {
            if (/^(accessToken|access_token|authToken|auth_token|jwt|token)$/iu.test(key)
              && value.length > 20) tokens.push(value);
          } else if (value && typeof value === 'object') {
            for (const [childKey, childValue] of Object.entries(value)) {
              inspect(childValue, childKey, depth + 1);
            }
          }
        };
        for (let i = 0; i < sessionStorage.length; i += 1) {
          const key = sessionStorage.key(i);
          const value = sessionStorage.getItem(key);
          if (!value) continue;
          try { inspect(JSON.parse(value), key); }
          catch { inspect(value, key); }
        }
      } catch { /* almacenamiento deshabilitado */ }
      window.runTokenReuseProbe(tokens);
    };
    const result = document.createElement('p');
    result.id = 'token-reuse-result';
    result.textContent = 'Inicia sesión, abre una sección con datos y pulsa el botón. El token no se muestra ni guarda.';
    panel.append(button, result);
    document.body.append(panel);
  };
  document.addEventListener('DOMContentLoaded', mount, { once: true });
});

await page.goto(target);
console.log('Prueba abierta. Inicia sesión y usa el botón. Cierra la ventana para terminar.');
await new Promise((resolve) => browser.on('disconnected', resolve));
