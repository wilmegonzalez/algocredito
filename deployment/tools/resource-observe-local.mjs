// Read-only, local-only sampler. No SQL text, identities, tokens or row data leave PG.
// node deployment/tools/resource-observe-local.mjs --seconds 60 --pids 123,456 --out /tmp/...
import { createRequire } from 'node:module';
import { readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
const root = resolve(import.meta.dirname, '../..');
const require = createRequire(resolve(root, 'backend/package.json'));
const args = process.argv.slice(2);
const option = name => args[args.indexOf(name) + 1];
if (!args.includes('--out') || !args.includes('--pids')) throw new Error('Specify --pids and --out.');
const seconds = Number(args.includes('--seconds') ? option('--seconds') : 60);
const pids = option('--pids').split(',').map(Number);
if (!Number.isInteger(seconds) || seconds < 10 || seconds > 300 || pids.some(p => !Number.isInteger(p) || p < 1)) throw new Error('Invalid bounded sample.');
const env = require('dotenv').parse(readFileSync(resolve(root, 'backend/.env')));
const url = new URL(env.DATABASE_URL);
if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || url.pathname !== '/algocredito'
    || (url.port && url.port !== '5432') || env.NODE_ENV === 'production') throw new Error('Local development database required.');
const pg = new (require('pg').Client)({ connectionString: env.DATABASE_URL,
  application_name: 'resource-observer-readonly', options: '-c default_transaction_read_only=on', connectionTimeoutMillis: 5000 });
const cpuSeconds = value => value.split(':').reduce((n, part) => n * 60 + Number(part), 0);
function processes() {
  const rows = execFileSync('ps', ['-axo', 'pid=,ppid=,rss=,time='], { encoding: 'utf8' }).trim().split('\n').map(line => {
    const [pid, parent, rss, cpu] = line.trim().split(/\s+/);
    return { pid: Number(pid), parent: Number(parent), rssMb: Number(rss) / 1024, cpuSeconds: cpuSeconds(cpu) };
  });
  return pids.map(pid => {
    const members = new Set([pid]);
    let changed = true;
    while (changed) { changed = false; for (const row of rows) if (members.has(row.parent) && !members.has(row.pid)) { members.add(row.pid); changed = true; } }
    const selected = rows.filter(row => members.has(row.pid));
    return { pid, members: selected, summedRssMb: selected.reduce((n, row) => n + row.rssMb, 0), cpuSeconds: selected.reduce((n, row) => n + row.cpuSeconds, 0) };
  });
}
await pg.connect();
try {
  const identity = (await pg.query(`SELECT current_database() AS database, host(inet_server_addr()) AS address,
    inet_server_port() AS port, current_setting('server_version') AS postgres,
    (SELECT max(version) FROM schema_migrations) AS schema`)).rows[0];
  if (!['127.0.0.1', '::1'].includes(identity.address)) throw new Error('Server is not loopback.');
  const settings = (await pg.query(`SELECT name, setting, unit FROM pg_settings WHERE name IN
    ('max_connections','shared_buffers','work_mem','effective_cache_size','log_statement','track_io_timing') ORDER BY name`)).rows;
  const samples = [];
  for (let i = 0; i <= seconds / 5; i++) {
    if (i) await pause(5000);
    const stats = (await pg.query(`SELECT numbackends, xact_commit, xact_rollback, blks_read, blks_hit, tup_returned,
      tup_fetched, temp_files, temp_bytes, deadlocks FROM pg_stat_database WHERE datname=current_database()`)).rows[0];
    const connections = (await pg.query(`SELECT state, wait_event_type AS wait_type, count(*)::int AS count
      FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid() GROUP BY state, wait_event_type`)).rows;
    samples.push({ at: new Date().toISOString(), processes: processes(), stats, connections });
  }
  const processSummary = pids.map((pid, index) => {
    const first = samples[0].processes[index], last = samples.at(-1).processes[index];
    const initialMembers = first.members.map(m => m.pid).sort().join(',');
    const stableMembers = samples.every(s => s.processes[index].members.map(m => m.pid).sort().join(',') === initialMembers);
    return { pid, stableMembers, medianSummedRssMb: samples.map(s => s.processes[index].summedRssMb).sort((a,b) => a-b)[Math.floor(samples.length / 2)],
      // Summed lifetime counters cannot be differenced if a child exited/restarted.
      averageCpuPercent: stableMembers ? (last.cpuSeconds - first.cpuSeconds) / seconds * 100 : null };
  });
  writeFileSync(option('--out'), JSON.stringify({ scope: 'local shared host; ps RSS is not PSS or heap; PG cumulative includes other clients',
    identity, settings, pgStatStatements: (await pg.query("SELECT EXISTS(SELECT FROM pg_extension WHERE extname='pg_stat_statements') AS available")).rows[0].available,
    seconds, processSummary, samples }, null, 2), { mode: 0o600 });
  console.log(`Read-only samples: ${samples.length}; schema ${identity.schema}; ${seconds}s.`);
} finally { await pg.end(); }
