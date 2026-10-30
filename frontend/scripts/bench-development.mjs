// Disposable Angular workspace; never stops an existing server or contacts an API.
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { createServer } from 'node:net';
import { setTimeout as pause } from 'node:timers/promises';
const root = resolve(import.meta.dirname, '..');
const work = mkdtempSync(resolve(tmpdir(), 'algocredito-angular-resource-'));
const results = [];
let server;
async function stop() {
  if (!server || server.exitCode !== null) return;
  const exited = new Promise(done => server.once('exit', done));
  server.kill('SIGTERM');
  const timeout = setTimeout(() => server.kill('SIGKILL'), 10000);
  await exited; clearTimeout(timeout); server = undefined;
}
try {
  for (const file of ['src', 'public', 'package.json', 'angular.json', 'tsconfig.json', 'tsconfig.app.json', 'tsconfig.spec.json'])
    cpSync(resolve(root, file), resolve(work, file), { recursive: true });
  symlinkSync(resolve(root, 'node_modules'), resolve(work, 'node_modules'));
  const original = JSON.parse(readFileSync(resolve(work, 'angular.json'), 'utf8'));
  // Keep the port stable: it is part of Vite's prebundle configuration/cache key.
  const socket = createServer(); await new Promise(done => socket.listen(0, '127.0.0.1', done));
  const port = socket.address().port; await new Promise(done => socket.close(done));
  for (const mode of ['off', 'on']) {
    const config = structuredClone(original);
    config.cli.cache = { enabled: mode === 'on', environment: 'local' };
    config.projects['algocredito-frontend'].architect.serve.options.prebundle = mode === 'on';
    writeFileSync(resolve(work, 'angular.json'), JSON.stringify(config));
    for (let round = 0; round < 3; round++) {
      let output = '', peakRssMb = 0;
      const start = performance.now();
      server = spawn(process.execPath, [resolve(root, 'node_modules/@angular/cli/bin/ng.js'), 'serve', '--host', '127.0.0.1', '--port', String(port)], {
        cwd: work, env: { ...process.env, CI: 'false', NG_CLI_ANALYTICS: 'false' }, stdio: ['ignore', 'pipe', 'pipe']
      });
      server.stdout.on('data', data => { output += data; });
      server.stderr.on('data', data => { output += data; });
      const deadline = Date.now() + 90000;
      while (!output.includes('Local:') && Date.now() < deadline) {
        if (server.exitCode !== null) throw new Error(output.slice(-3000));
        const rss = execFileSync('ps', ['-o', 'rss=', '-p', String(server.pid)], { encoding: 'utf8' }).trim();
        peakRssMb = Math.max(peakRssMb, Number(rss) / 1024); await pause(250);
      }
      if (!output.includes('Local:')) throw new Error('Angular startup timeout');
      const startupMs = performance.now() - start;
      const response = await fetch(`http://127.0.0.1:${port}/`);
      if (!response.ok) throw new Error('Dev HTML unavailable');
      const html = await response.text();
      const main = /src="([^"]*main[^"]*\.js)"/.exec(html)?.[1];
      if (!main) throw new Error('Dev entry point missing');
      const js = await fetch(new URL(main, `http://127.0.0.1:${port}/`));
      if (!js.ok) throw new Error('Dev JavaScript unavailable');
      const jsBytes = (await js.arrayBuffer()).byteLength;
      await pause(2000);
      const idleSamples = [];
      for (let sample = 0; sample <= 10; sample++) {
        if (sample) await pause(1000);
        const [rss, cpu] = execFileSync('ps', ['-o', 'rss=,time=', '-p', String(server.pid)], { encoding: 'utf8' }).trim().split(/\s+/);
        idleSamples.push({ rssMb: Number(rss) / 1024, cpuSeconds: cpu.split(':').reduce((n,p) => n*60+Number(p), 0) });
      }
      await stop();
      const cacheKb = existsSync(resolve(work, '.angular')) ? Number(execFileSync('du', ['-sk', resolve(work, '.angular')], { encoding: 'utf8' }).split(/\s+/)[0]) : 0;
      results.push({ mode, round, startupMs, peakParentRssMb: peakRssMb, jsBytes, cacheKb,
        idleParentRssMb: idleSamples.map(s => s.rssMb).sort((a,b) => a-b)[5],
        idleParentCpuPercent: (idleSamples.at(-1).cpuSeconds - idleSamples[0].cpuSeconds) / 10 * 100,
        sourceMaps: config.projects['algocredito-frontend'].architect.build.configurations.development.sourceMap });
    }
  }
  const report = { scope: 'temporary Angular workspace; HTTP entry only, no API; RSS of CLI parent, not entire tree', results };
  if (process.env.DEV_BENCH_OUT) writeFileSync(process.env.DEV_BENCH_OUT, JSON.stringify(report, null, 2), { mode: 0o600 });
  console.log(JSON.stringify(report));
} finally { await stop(); rmSync(work, { recursive: true, force: true }); }
