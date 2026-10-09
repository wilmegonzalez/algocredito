/* Local Safari diagnostic only. Paste into DevTools; never import into the app.
 * Default: observe unchanged options. Optional, explicitly armed one-shot A/B:
 * omit descriptor transports while preserving every exclusion ID and security flag.
 * Never changes verification, storage, or the application source.
 */
(() => {
  'use strict';
  if (location.origin !== 'http://localhost:4200') {
    throw new Error('Esta captura solo permite http://localhost:4200.');
  }
  if (window.__algoYubiCapture) throw new Error('La captura ya está instalada.');
  const records = [];
  let active = true;
  let omitTransportsOnce = false;
  const now = () => performance.now();
  const transports = ['usb', 'nfc', 'ble', 'internal', 'hybrid'];
  const hints = ['client-device', 'security-key', 'hybrid'];
  const enums = (value, allowed) => Array.isArray(value)
    ? { values: value.filter(v => allowed.includes(v)),
      invalidCount: value.filter(v => !allowed.includes(v)).length,
      duplicateCount: value.length - new Set(value).size }
    : { omitted: value === undefined, invalidType: value !== undefined };
  const bytes = value => {
    if (typeof value === 'string') {
      try {
        const s = value.replace(/-/g, '+').replace(/_/g, '/');
        return { type: 'base64url', bytes: atob(s.padEnd(Math.ceil(s.length / 4) * 4, '=')).length };
      } catch { return { type: 'invalid-base64url' }; }
    }
    if (value instanceof ArrayBuffer) return { type: 'ArrayBuffer', bytes: value.byteLength };
    if (ArrayBuffer.isView(value)) return { type: 'BufferSource view', bytes: value.byteLength };
    return { type: 'invalid-BufferSource' };
  };
  const optionsMetadata = o => ({
    rp: { id: o.rp?.id, name: o.rp?.name },
    userId: bytes(o.user?.id), challenge: bytes(o.challenge),
    pubKeyCredParams: o.pubKeyCredParams?.map(p => ({ type: p.type === 'public-key' ? p.type : 'invalid', alg: p.alg })),
    authenticatorSelection: {
      residentKey: o.authenticatorSelection?.residentKey,
      requireResidentKey: o.authenticatorSelection?.requireResidentKey,
      userVerification: o.authenticatorSelection?.userVerification,
      authenticatorAttachment: o.authenticatorSelection?.authenticatorAttachment ?? 'OMITTED'
    },
    attestation: o.attestation, timeout: o.timeout,
    excludeCredentials: {
      count: o.excludeCredentials?.length ?? 0,
      descriptors: o.excludeCredentials?.map(c => ({ id: bytes(c.id),
        type: c.type === 'public-key' ? c.type : 'invalid', transports: enums(c.transports, transports) })) ?? []
    },
    hints: enums(o.hints, hints),
    // Only the known non-sensitive boolean is emitted. Other extensions: count only.
    extensions: { credProps: typeof o.extensions?.credProps === 'boolean' ? o.extensions.credProps : 'OMITTED',
      otherCount: Object.keys(o.extensions ?? {}).filter(k => k !== 'credProps').length }
  });
  const record = (stage, metadata = {}) => {
    if (!active || records.length >= 100) return;
    const item = JSON.parse(JSON.stringify({ stage, elapsedMs: Math.round(now() - started), ...metadata }));
    records.push(item);
    console.info('[AlgoCrédito WebAuthn metadata]', JSON.stringify(item));
  };
  const started = now();
  const endpoint = input => {
    try {
      const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url, location.href);
      if (url.origin === location.origin && /^\/api\/auth\/passkeys\/registration\/(options|verify)$/.test(url.pathname)) return url.pathname;
    } catch { /* Unrelated request. */ }
    return null;
  };
  const bodyMetadata = (path, body) => {
    try {
      if (path.endsWith('/options') && body?.options) record('BACKEND_OPTIONS', optionsMetadata(body.options));
    } catch { record('BACKEND_METADATA_UNAVAILABLE'); }
  };
  const originalFetch = window.fetch;
  function capturedFetch(...args) {
    const path = endpoint(args[0]);
    if (path) record('HTTP_REQUEST', { path });
    return originalFetch.apply(this, args).then(response => {
      if (path) {
        record('HTTP_RESPONSE', { path, status: response.status });
        if (path.endsWith('/options')) response.clone().json().then(body => bodyMetadata(path, body)).catch(() => record('BACKEND_METADATA_UNAVAILABLE'));
      }
      return response;
    }, error => {
      if (path) record('HTTP_NETWORK_FAILURE', { path });
      throw error;
    });
  }
  const xhrOpen = XMLHttpRequest.prototype.open;
  function capturedOpen(method, url, ...rest) {
    const path = endpoint(url);
    if (path) {
      record('HTTP_XHR_OPEN', { path });
      this.addEventListener('load', () => {
        record('HTTP_RESPONSE', { path, status: this.status });
        try { bodyMetadata(path, this.responseType === 'json' ? this.response : JSON.parse(this.responseText)); }
        catch { record('BACKEND_METADATA_UNAVAILABLE'); }
      }, { once: true });
    }
    return xhrOpen.call(this, method, url, ...rest);
  }
  const originalCreate = navigator.credentials.create;
  function capturedCreate(options) {
    if (!options?.publicKey) return originalCreate.call(this, options);
    const begin = now();
    const trial = omitTransportsOnce ? 'WITHOUT_EXCLUSION_TRANSPORTS' : 'CURRENT';
    omitTransportsOnce = false;
    let effective = options;
    if (trial !== 'CURRENT') {
      const pk = options.publicKey;
      if (pk.authenticatorSelection?.residentKey !== 'required'
        || pk.authenticatorSelection?.userVerification !== 'required' || pk.attestation !== 'none') {
        return Promise.reject(new Error('La prueba requiere residentKey/UV required y attestation none.'));
      }
      effective = { ...options, publicKey: { ...pk,
        excludeCredentials: pk.excludeCredentials?.map(descriptor => {
          const copy = { ...descriptor };
          delete copy.transports;
          return copy;
        })
      } };
    }
    record('BROWSER_CREATE', { trial, ...optionsMetadata(effective.publicKey) });
    // No new async work before WebAuthn. Default forwards the exact original object.
    return originalCreate.call(this, effective).then(credential => {
      const response = credential?.response;
      const metadata = { durationMs: Math.round(now() - begin), credentialReturned: !!credential,
        rawId: bytes(credential?.rawId), authenticatorAttachment: credential?.authenticatorAttachment ?? 'UNAVAILABLE' };
      try {
        metadata.transports = enums(response?.getTransports?.(), transports);
        const data = response?.getAuthenticatorData?.();
        if (data && data.byteLength >= 37) {
          const flags = new Uint8Array(data)[32];
          metadata.browserReportedUV = !!(flags & 4);
          metadata.browserReportedBE = !!(flags & 8);
          metadata.browserReportedBS = !!(flags & 16);
        }
      } catch { metadata.authenticatorMetadataUnavailable = true; }
      record('BROWSER_RESPONSE', metadata);
      return credential;
    }, error => {
      const names = ['NotAllowedError', 'InvalidStateError', 'NotSupportedError', 'SecurityError', 'AbortError', 'ConstraintError', 'UnknownError'];
      record('BROWSER_FAILURE', { durationMs: Math.round(now() - begin),
        exceptionName: names.includes(error?.name) ? error.name : 'OTHER_ERROR' });
      throw error;
    });
  }
  window.fetch = capturedFetch;
  XMLHttpRequest.prototype.open = capturedOpen;
  navigator.credentials.create = capturedCreate;
  window.__algoYubiCapture = Object.freeze({
    report: () => JSON.stringify({ origin: location.origin, records }, null, 2),
    omitTransportsOnce: () => {
      omitTransportsOnce = true;
      record('TRIAL_ARMED', { trial: 'WITHOUT_EXCLUSION_TRANSPORTS' });
    },
    stop: () => {
      active = false;
      if (window.fetch === capturedFetch) window.fetch = originalFetch;
      if (XMLHttpRequest.prototype.open === capturedOpen) XMLHttpRequest.prototype.open = xhrOpen;
      if (navigator.credentials.create === capturedCreate) navigator.credentials.create = originalCreate;
      delete window.__algoYubiCapture;
    }
  });
  record('CAPTURE_INSTALLED', { origin: location.origin });
})();
