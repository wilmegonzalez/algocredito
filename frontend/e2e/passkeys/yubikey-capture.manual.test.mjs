import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';

const script = readFileSync(new URL('./yubikey-capture.manual.js', import.meta.url), 'utf8');
const path = '/api/auth/passkeys/registration/options';
const hidden = 'SYNTHETIC_PRIVATE_METADATA_MUST_NOT_APPEAR';
function options(binary = false) {
  const data = new Uint8Array(32).fill(7).buffer;
  return { rp: { id: 'localhost', name: 'AlgoCrédito' },
    user: { id: binary ? data.slice(0, 16) : Buffer.alloc(16, 7).toString('base64url'), name: hidden },
    challenge: binary ? data : Buffer.alloc(32, 7).toString('base64url'),
    pubKeyCredParams: [{type: 'public-key', alg: -7}, {type: 'public-key', alg: -257}],
    authenticatorSelection: {residentKey: 'required', userVerification: 'required'},
    attestation: 'none', timeout: 60000,
    excludeCredentials: [{id: binary ? data : Buffer.alloc(32, 7).toString('base64url'), type: 'public-key', transports: ['internal', 'hybrid']}],
    hints: [], extensions: {credProps: true, prf: {eval: {first: hidden}}} };
}
function harness({ origin = 'http://localhost:4200', create = async () => null } = {}) {
  class XHR {
    listeners = [];
    open(...args) { this.args = args; }
    addEventListener(name, callback) { if(name === 'load') this.listeners.push(callback); }
    load(body) { this.status = 200; this.responseType = 'json'; this.response = body; this.listeners.forEach(fn => fn()); }
  }
  const fetch = async () => ({status: 200, clone: () => ({json: async () => ({options: options(), challengeId: hidden, token: hidden})})});
  const context = vm.createContext({ location: {origin, href: `${origin}/perfil`}, URL, ArrayBuffer, Uint8Array,
    atob, performance, console: {info() {}}, XMLHttpRequest: XHR, navigator: {credentials: {create}}, fetch });
  context.window = context;
  const originalOpen = XHR.prototype.open;
  vm.runInContext(script, context);
  return {context, fetch, create, originalOpen, XHR, report: () => JSON.parse(context.__algoYubiCapture.report())};
}

test('observer forwards original creation options and original credential unchanged', async () => {
  let input, receiver;
  const data = new Uint8Array(37); data[32] = 4;
  const credential = {rawId: new ArrayBuffer(32), authenticatorAttachment: 'cross-platform', response: {
    getTransports: () => ['usb', 'nfc'], getAuthenticatorData: () => data.buffer }};
  const h = harness({create: function(value) {input = value; receiver = this; return Promise.resolve(credential);}});
  const request = {publicKey: options(true), signal: new AbortController().signal};
  const before = structuredClone(request.publicKey);
  assert.equal(await h.context.navigator.credentials.create(request), credential);
  assert.equal(input, request); assert.equal(receiver, h.context.navigator.credentials);
  assert.deepEqual(request.publicKey, before);
  const response = h.report().records.find(r => r.stage === 'BROWSER_RESPONSE');
  assert.equal(response.browserReportedUV, true); assert.equal(response.browserReportedBE, false);
  assert.equal(response.browserReportedBS, false);
});
test('backend fetch capture emits metadata only, never IDs, user names or response secrets', async () => {
  const h = harness(); await h.context.fetch(path); await new Promise(resolve => setImmediate(resolve));
  const text = h.context.__algoYubiCapture.report();
  assert.ok(!text.includes(hidden)); assert.ok(!text.includes(options().challenge));
  const r = h.report().records.find(r => r.stage === 'BACKEND_OPTIONS');
  assert.equal(r.userId.bytes, 16); assert.equal(r.challenge.bytes, 32);
  assert.deepEqual(r.excludeCredentials.descriptors[0].transports.values, ['internal', 'hybrid']);
  assert.equal(r.extensions.otherCount, 1);
});
test('XHR capture observes options without modifying open arguments or response', () => {
  const h = harness(); const xhr = new h.XHR(); xhr.open('POST', path, true);
  const body = {options: options(), secret: hidden}; xhr.load(body);
  assert.deepEqual(xhr.args, ['POST', path, true]); assert.equal(xhr.response, body);
  assert.equal(h.report().records.filter(r => r.stage === 'BACKEND_OPTIONS').length, 1);
  assert.ok(!h.context.__algoYubiCapture.report().includes(hidden));
});
test('WebAuthn rejection preserves original error without exposing its message', async () => {
  const error = new DOMException(hidden, 'NotAllowedError');
  const h = harness({create: async () => {throw error;}});
  await assert.rejects(h.context.navigator.credentials.create({publicKey: options(true)}), e => e === error);
  const report = h.report(); assert.equal(report.records.at(-1).exceptionName, 'NotAllowedError');
  assert.ok(!JSON.stringify(report).includes(hidden));
});
test('stop restores hooks and unrelated requests are not observed', async () => {
  const h = harness(); await h.context.fetch('/api/auth/session');
  assert.equal(h.report().records.length, 1);
  h.context.__algoYubiCapture.stop();
  assert.equal(h.context.fetch, h.fetch); assert.equal(h.context.navigator.credentials.create, h.create);
  assert.equal(h.XHR.prototype.open, h.originalOpen); assert.equal(h.context.__algoYubiCapture, undefined);
});
test('non-localhost origin is rejected before hooks are installed', () => {
  assert.throws(() => harness({origin: 'https://credito.algoback.com'}), /solo permite/);
});
test('unknown or duplicate transports are counted, not fabricated or changed', async () => {
  const h = harness(); const o = options(true); o.excludeCredentials[0].transports = ['usb', 'usb', null, hidden];
  await h.context.navigator.credentials.create({publicKey: o});
  assert.deepEqual(o.excludeCredentials[0].transports, ['usb', 'usb', null, hidden]);
  const r = h.report().records.find(r => r.stage === 'BROWSER_CREATE');
  assert.equal(r.excludeCredentials.descriptors[0].transports.invalidCount, 2);
  assert.equal(r.excludeCredentials.descriptors[0].transports.duplicateCount, 1);
  assert.ok(!h.context.__algoYubiCapture.report().includes(hidden));
});
test('explicit one-shot A/B omits only exclusion transports and preserves duplicate prevention and security', async () => {
  const forwarded = [];
  const h = harness({create: async request => {forwarded.push(request); return null;}});
  const request = {publicKey: options(true), signal: new AbortController().signal};
  h.context.__algoYubiCapture.omitTransportsOnce();
  await h.context.navigator.credentials.create(request);
  const trial = forwarded[0];
  assert.notEqual(trial, request); assert.equal(trial.signal, request.signal);
  assert.equal(trial.publicKey.excludeCredentials.length, request.publicKey.excludeCredentials.length);
  assert.equal(trial.publicKey.excludeCredentials[0].id, request.publicKey.excludeCredentials[0].id);
  assert.equal(trial.publicKey.excludeCredentials[0].type, 'public-key');
  assert.ok(!Object.hasOwn(trial.publicKey.excludeCredentials[0], 'transports'));
  assert.deepEqual(request.publicKey.excludeCredentials[0].transports, ['internal', 'hybrid']);
  for (const key of ['rp','user','challenge','pubKeyCredParams','authenticatorSelection','attestation','hints','extensions','timeout']) {
    assert.equal(trial.publicKey[key], request.publicKey[key]);
  }
  assert.equal(trial.publicKey.authenticatorSelection.userVerification, 'required');
  assert.equal(trial.publicKey.authenticatorSelection.residentKey, 'required');
  await h.context.navigator.credentials.create(request);
  assert.equal(forwarded[1], request, 'next ceremony automatically returns to CURRENT');
  assert.deepEqual(h.report().records.filter(r => r.stage === 'BROWSER_CREATE').map(r => r.trial), ['WITHOUT_EXCLUSION_TRANSPORTS','CURRENT']);
});
test('one-shot A/B refuses to proceed if UV/residentKey/attestation security policy differs', async () => {
  let calls = 0;
  const h = harness({create: async () => {calls++; return null;}});
  for (const field of ['userVerification', 'residentKey']) {
    const o = options(true); o.authenticatorSelection[field] = 'preferred';
    h.context.__algoYubiCapture.omitTransportsOnce();
    await assert.rejects(h.context.navigator.credentials.create({publicKey:o}), /required/);
  }
  const o = options(true); o.attestation = 'direct';
  h.context.__algoYubiCapture.omitTransportsOnce();
  await assert.rejects(h.context.navigator.credentials.create({publicKey:o}), /attestation none/);
  assert.equal(calls, 0);
});
