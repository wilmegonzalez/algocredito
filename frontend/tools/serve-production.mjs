// Sirve el build de producción con proxy a la API.
//
// `ng serve` no vale para medir rendimiento: no minifica igual, no aplica el
// mismo troceado y añade su propio código de recarga en caliente. Las cifras
// que da no son las que verá nadie.
import { createServer, request as httpRequest } from 'node:http';
import { createReadStream, existsSync, statSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import { createGzip } from 'node:zlib';

const ROOT = new URL('../dist/algocredito-frontend/', import.meta.url).pathname;
const PORT = Number(process.env.PORT || 4310);
const API = { host: '127.0.0.1', port: Number(process.env.API_PORT || 3000) };
// Para medir cuánto aporta comprimir: SIN_GZIP=1 sirve los mismos bytes en
// crudo, que es lo que hacía el Nginx de producción antes de la corrección.
const SIN_GZIP = process.env.SIN_GZIP === '1';

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.ico': 'image/x-icon',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.json': 'application/json; charset=utf-8'
};

createServer((incoming, response) => {
  const url = incoming.url ?? '/';
  if (url.startsWith('/api')) {
    const proxied = httpRequest(
      { ...API, path: url, method: incoming.method, headers: incoming.headers },
      (upstream) => {
        response.writeHead(upstream.statusCode ?? 502, upstream.headers);
        upstream.pipe(response);
      }
    );
    proxied.on('error', () => response.writeHead(502).end('API no disponible'));
    incoming.pipe(proxied);
    return;
  }
  const clean = normalize(url.split('?')[0]).replace(/^(\.\.[/\\])+/, '');
  let file = join(ROOT, clean);
  if (!existsSync(file) || statSync(file).isDirectory()) file = join(ROOT, 'index.html');
  const type = TYPES[extname(file)] ?? 'application/octet-stream';
  // Igual que un despliegue real: los archivos con huella se cachean para
  // siempre, el index nunca. Sin esto, la segunda visita mediría de menos.
  const immutable = /-[A-Z0-9]{8}\.(js|css)$/i.test(file);
  // Y comprime lo mismo que comprime Nginx: JavaScript, CSS y SVG, nunca las
  // respuestas de /api/ (ver el comentario sobre BREACH en el .conf.j2). Sin
  // esto la medición del arranque contaba 711 KB donde el navegador real
  // recibe 154 KB, y el arranque parecía peor de lo que es.
  const compressible = /^(text\/|image\/svg)/.test(type);
  const accepts = /\bgzip\b/.test(incoming.headers['accept-encoding'] ?? '');
  const size = statSync(file).size;
  const gzip = !SIN_GZIP && compressible && accepts && size >= 1024;
  response.writeHead(200, {
    'Content-Type': type,
    'Cache-Control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
    ...(gzip ? { 'Content-Encoding': 'gzip', Vary: 'Accept-Encoding' } : {})
  });
  const source = createReadStream(file);
  if (gzip) source.pipe(createGzip({ level: 6 })).pipe(response);
  else source.pipe(response);
}).listen(PORT, () => {
  console.log(`Producción en http://localhost:${PORT} (API -> :${API.port})`);
});
