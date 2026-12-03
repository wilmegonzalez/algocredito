#!/usr/bin/env bash
# Prerequisites for certification. No existing database or external services.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
for tool in node initdb pg_ctl psql; do
  command -v "$tool" >/dev/null || { echo "BLOQUEADO: falta $tool" >&2; exit 1; }
done
if [[ "$(id -u)" == 0 ]]; then echo 'Usa un usuario sin privilegios.' >&2; exit 1; fi

WORK="$(mktemp -d /tmp/ac-r41b.XXXXXX)"
cleanup() {
  if [[ -f "$WORK/pg/postmaster.pid" ]]; then
    pg_ctl -D "$WORK/pg" -m immediate -w stop >/dev/null || return
  fi
  rm -rf -- "$WORK"
}
trap cleanup EXIT
trap 'exit 130' INT TERM
status=0

if ! (cd "$ROOT/frontend" && node --input-type=module - "$WORK" <<'JS'
import { once } from 'node:events';
import http from 'node:http';
import net from 'node:net';
import { join } from 'node:path';
import { chromium, webkit } from '@playwright/test';

async function probe(name, run) {
  try {
    await run();
    console.log(`PASS ${name}`);
  } catch (error) {
    process.exitCode = 1;
    console.error(`FAIL ${name}`, error);
  }
}

await probe('socket Unix', async () => {
  const path = join(process.argv[2], 'probe.sock');
  const server = net.createServer(socket => socket.end('r41b'));
  try {
    await once(server.listen(path), 'listening');
    const socket = net.createConnection(path);
    let received = '';
    for await (const chunk of socket) received += chunk;
    if (received !== 'r41b') throw new Error('Respuesta inesperada del socket.');
  } finally {
    server.close();
  }
});

const httpServer = http.createServer((_req, res) => res.end('r41b'));
try {
  await probe('HTTP loopback', async () => {
    await once(httpServer.listen(0, '127.0.0.1'), 'listening');
    const { port } = httpServer.address();
    const response = await fetch(`http://127.0.0.1:${port}`, { signal: AbortSignal.timeout(5_000) });
    if (!response.ok || await response.text() !== 'r41b') throw new Error('Respuesta HTTP inesperada.');
  });
  for (const engine of [chromium, webkit]) {
    await probe(engine.name(), async () => {
      const browser = await engine.launch({ timeout: 15_000 });
      try {
        const page = await browser.newPage();
        await page.goto('data:text/html,<title>r41b</title>', { timeout: 5_000 });
        if (await page.title() !== 'r41b') throw new Error('Navegación inesperada.');
      } finally {
        await browser.close();
      }
    });
  }
} finally {
  httpServer.close();
}
JS
); then status=1; fi

PORT="$((57000 + RANDOM % 1000))"
unset PGHOST PGHOSTADDR PGPORT PGUSER PGDATABASE PGSERVICE PGSERVICEFILE PGOPTIONS
export PGCONNECT_TIMEOUT=5 PGGSSENCMODE=disable
if initdb -D "$WORK/pg" -U r41b_probe --auth=trust --no-locale -E UTF8 >"$WORK/pg.log" 2>&1 &&
   pg_ctl -D "$WORK/pg" -o "-p $PORT -h 127.0.0.1 -k $WORK" -l "$WORK/pg.log" -w start >>"$WORK/pg.log" 2>&1 &&
   [[ "$(psql -XAtq -h "$WORK" -p "$PORT" -U r41b_probe -d postgres -c 'SELECT 1')" == 1 ]] &&
   [[ "$(psql -XAtq -h 127.0.0.1 -p "$PORT" -U r41b_probe -d postgres -c 'SELECT 1')" == 1 ]]; then
  echo 'PASS PostgreSQL desechable por socket Unix y TCP loopback'
else
  echo 'FAIL PostgreSQL desechable' >&2
  tail -30 "$WORK/pg.log" >&2
  status=1
fi
exit "$status"
