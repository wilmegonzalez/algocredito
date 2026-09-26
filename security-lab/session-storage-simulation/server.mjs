import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';

const host = process.env.SIM_HOST || '0.0.0.0';
const port = Number(process.env.SIM_PORT || 8765);

const files = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/probe.js', ['probe.js', 'text/javascript; charset=utf-8']]
]);

createServer(async (request, response) => {
  const pathname = new URL(request.url, `http://${host}:${port}`).pathname;

  if (pathname === '/saludo' && request.method === 'POST') {
    let body = '';

    try {
      for await (const chunk of request) {
        body += chunk;

        if (body.length > 4096) {
          response.writeHead(413).end();
          return;
        }
      }

      const data = JSON.parse(body);

      if (typeof data.accesstoken !== 'string' || typeof data.accesstokensaf !== 'string') {
        response.writeHead(400).end();
        return;
      }

      console.log('ACCESS TOKEN:', data.accesstoken);
      console.log(' ');
      console.log(' ');
      console.log('ACCESS TOKEN 2:', data.accesstokensaf);
      response.writeHead(204).end();
    } catch (error) {
      console.error('No se pudo recibir el saludo:', error);
      response.writeHead(400).end();
    }

    return;
  }

  const entry = files.get(pathname);

  if (!entry || request.method !== 'GET') {
    response.writeHead(404).end();
    return;
  }

  try {
    const data = await readFile(new URL(entry[0], import.meta.url));

    response.writeHead(200, {
      'Content-Type': entry[1],
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff'
    }).end(data);
  } catch (error) {
    console.error('Error al servir el archivo:', error);
    response.writeHead(500).end();
  }
}).listen(port, host, () => {
  console.log(`Simulación disponible en http://${host}:${port}`);
});
