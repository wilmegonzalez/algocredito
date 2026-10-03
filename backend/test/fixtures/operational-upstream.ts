/** Loopback-only fixture for Nginx operational tests; no external adapters. */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { writeFileSync } from 'node:fs';
import { createApp } from '../../src/app.js';
import { pool } from '../../src/core/database/database.js';

assert.equal(process.env.NODE_ENV, 'test');
assert.equal(process.env.APP_OPERATIONAL_SELFTEST, '1');
assert.ok(process.env.OPS_READY);
const app = createApp();
const server = createServer((req, res) => {
  // Synthetic document with the current receipt CSP. This tests transparent
  // proxying, not receipt authorization or financial rendering.
  if (req.url === '/api/document-fixture') {
    res.setHeader('Content-Type', 'text/html');
    res.setHeader('Content-Security-Policy', "default-src 'none'; img-src https: data:; style-src 'unsafe-inline'");
    res.setHeader('Cache-Control', 'private, no-store');
    res.end('<html>' + 'synthetic document '.repeat(300) + '</html>');
    return;
  }
  app(req, res);
});
server.listen(0, '127.0.0.1', () => writeFileSync(process.env.OPS_READY!,
  JSON.stringify({ port: (server.address() as { port: number }).port })));
process.on('SIGTERM', () => server.close(() => { void pool.end().then(() => process.exit()); }));
