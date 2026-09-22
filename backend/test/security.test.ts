import assert from 'node:assert/strict';
import test from 'node:test';
import type { NextFunction, Request, Response } from 'express';
import {
  browserOriginAllowed,
  rateLimit,
  readCookie
} from '../src/core/security/http-security.middleware.js';

test('allows only configured frontend origin with separate API FQDN', () => {
  const allowed = new Set(['https://credito.algoback.com']);
  assert.equal(browserOriginAllowed(
    'https://credito.algoback.com', 'cross-site', allowed
  ), true);
  assert.equal(browserOriginAllowed(
    'https://malicioso.example', 'cross-site', allowed
  ), false);
  assert.equal(browserOriginAllowed(undefined, 'cross-site', allowed), false);
  assert.equal(browserOriginAllowed(undefined, 'same-origin', allowed), true);
});

test('reads only the requested cookie', () => {
  const request = {
    headers: {
      cookie: 'theme=dark; app_session=header.payload.signature; other=value'
    }
  } as Request;

  assert.equal(readCookie(request, 'app_session'), 'header.payload.signature');
  assert.equal(readCookie(request, 'missing'), undefined);
});

test('blocks requests after the configured rate limit', () => {
  const middleware = rateLimit({ windowMs: 60_000, max: 2, scope: 'test' });
  const request = {
    ip: '127.0.0.1',
    socket: {}
  } as Request;
  const headers = new Map<string, string>();
  let statusCode = 200;
  let responseBody: unknown;
  let nextCalls = 0;
  const response = {
    setHeader(name: string, value: string) {
      headers.set(name, value);
    },
    status(code: number) {
      statusCode = code;
      return this;
    },
    json(body: unknown) {
      responseBody = body;
      return this;
    }
  } as unknown as Response;
  const next = (() => {
    nextCalls += 1;
  }) as NextFunction;

  middleware(request, response, next);
  middleware(request, response, next);
  middleware(request, response, next);

  assert.equal(nextCalls, 2);
  assert.equal(statusCode, 429);
  assert.equal(headers.get('Retry-After'), '60');
  assert.deepEqual(responseBody, {
    message: 'Demasiadas solicitudes. Espera un momento e intenta nuevamente.'
  });
});
