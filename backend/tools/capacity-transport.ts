/** Test-only HTTP transport: separate TCP establishment from a simultaneous HTTP burst. */
import assert from 'node:assert/strict';
import { Agent, request } from 'node:http';
import { connect, type Socket } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';

export class PreparedCapacityTransport {
  private readonly sockets: Socket[] = [];
  private readonly agent: Agent;
  readonly connectionMs: number[] = [];
  preparationMs = 0;
  private constructor(private readonly base: URL, readonly connections: number) {
    this.agent = new Agent({ keepAlive: true, maxSockets: connections, maxFreeSockets: connections });
    const fallback = this.agent.createConnection.bind(this.agent);
    this.agent.createConnection = (options, callback) => this.sockets.shift() ?? fallback(options, callback);
  }
  static async open(origin: string, count: number) {
    const base = new URL(origin);
    assert.equal(base.hostname, '127.0.0.1'); assert.equal(base.protocol, 'http:');
    assert.ok(base.port && Number(base.port) !== 3000 && Number(base.port) !== 5432, 'Only an ephemeral isolated server');
    assert.ok(Number.isSafeInteger(count) && count > 0 && count <= 1000, 'Local cap: 1000');
    const transport = new PreparedCapacityTransport(base, count);
    const started = performance.now();
    try {
      for (let offset = 0; offset < count; offset += 16) {
        const batch = await Promise.allSettled(Array.from({ length: Math.min(16, count - offset) }, () => transport.prepare()));
        const failed = batch.find(r => r.status === 'rejected');
        if (failed?.status === 'rejected') throw failed.reason;
        await sleep(5);
      }
      transport.preparationMs = performance.now() - started;
      return transport;
    } catch (error) { transport.close(); throw error; }
  }
  private async prepare() {
    const started = performance.now();
    await new Promise<void>((resolve, reject) => {
      const socket = connect({ host: this.base.hostname, port: Number(this.base.port) });
      this.sockets.push(socket);
      const timer = setTimeout(() => { socket.destroy(); reject(new Error('CAPACITY_TCP_PREPARATION_TIMEOUT')); }, 5000);
      socket.once('error', error => { clearTimeout(timer); reject(error); });
      socket.once('connect', () => { clearTimeout(timer); this.connectionMs.push(performance.now() - started); resolve(); });
    });
  }
  send(uri: string, method: string, headers: Record<string, string>, body?: string): Promise<{ status: number; text: string }> {
    const target = new URL(uri); assert.equal(target.origin, this.base.origin);
    return new Promise((resolve, reject) => {
      const req = request(target, { method, headers, agent: this.agent }, res => {
        const chunks: Buffer[] = [];
        res.on('data', chunk => chunks.push(Buffer.from(chunk)));
        res.on('error', reject);
        res.on('end', () => resolve({ status: res.statusCode ?? 0, text: Buffer.concat(chunks).toString('utf8') }));
      });
      const timer = setTimeout(() => req.destroy(Object.assign(new Error('Capacity HTTP timeout'), { code: 'CAPACITY_HTTP_TIMEOUT' })), 20000);
      req.once('close', () => clearTimeout(timer)); req.once('error', reject);
      req.end(body);
    });
  }
  close() { this.agent.destroy(); for (const socket of this.sockets.splice(0)) socket.destroy(); }
}
