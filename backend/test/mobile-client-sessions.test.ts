import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Request, Response } from 'express';
import { sendSession } from '../src/modules/auth/auth-flow.service.js';
import { resolveRawRefreshToken } from '../src/modules/auth/token-refresh.service.js';
import { config } from '../src/core/config/environment.js';

/*
 * El nombre de la cookie sale de la configuración, no de un literal.
 *
 * Estaba escrito «app_refresh» a mano, así que la prueba solo pasaba
 * en una máquina con ese valor en su `.env`. El área de compilación del
 * servidor no lleva `.env` a propósito, tomaba el valor por defecto y las
 * tres pruebas fallaban: el despliegue se detenía sin que nada estuviera mal.
 *
 * Lo que hay que comprobar es que la cookie use el nombre configurado, no
 * cuál es ese nombre en la máquina de quien desarrolla.
 */
const COOKIE = config.REFRESH_COOKIE_NAME;

interface FakeResponse {
  cookies: Array<{ name: string; value: string; options: Record<string, unknown>; }>;
  cleared: Array<{ name: string; options: Record<string, unknown>; }>;
  headers: Record<string, string>;
  body: unknown;
  statusCode?: number;
}

function fakeResponse(): { res: Response; state: FakeResponse; } {
  const state: FakeResponse = { cookies: [], cleared: [], headers: {}, body: undefined };
  const res = {
    cookie(name: string, value: string, options: Record<string, unknown>) {
      state.cookies.push({ name, value, options });
      return res;
    },
    clearCookie(name: string, options: Record<string, unknown>) {
      state.cleared.push({ name, options });
      return res;
    },
    setHeader(name: string, value: string) {
      state.headers[name] = value;
      return res;
    },
    status(code: number) {
      state.statusCode = code;
      return res;
    },
    json(payload: unknown) {
      state.body = payload;
      return res;
    }
  } as unknown as Response;
  return { res, state };
}

const baseSession = {
  accessToken: 'access-token',
  refreshToken: 'rt1.tenant.session.secret',
  accessTokenExpiresAt: new Date(Date.now() + 5 * 60 * 1000).toISOString(),
  sessionExpiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
  dpopNonce: 'nonce-value',
  currentSessionId: 'session-id'
};

test('sendSession sends the refresh token via cookie for web clients (default)', () => {
  const { res, state } = fakeResponse();
  sendSession(res, { ...baseSession });
  assert.equal(state.cookies.length, 1);
  assert.equal(state.cookies[0]!.name, COOKIE);
  assert.equal(state.cookies[0]!.value, baseSession.refreshToken);
  assert.equal((state.cookies[0]!.options as { httpOnly?: boolean; }).httpOnly, true);
  assert.equal((state.body as Record<string, unknown>).refreshToken, undefined);
});

test('sendSession sends the refresh token via cookie when clientType is explicitly web', () => {
  const { res, state } = fakeResponse();
  sendSession(res, { ...baseSession, clientType: 'web' as const });
  assert.equal(state.cookies.length, 1);
  assert.equal((state.body as Record<string, unknown>).refreshToken, undefined);
});

test('sendSession omits the cookie and returns the refresh token in the body for mobile clients', () => {
  const { res, state } = fakeResponse();
  sendSession(res, { ...baseSession, clientType: 'mobile' as const });
  assert.equal(state.cookies.length, 0);
  assert.ok(state.cleared.some((entry) => entry.name === COOKIE));
  assert.equal((state.body as Record<string, unknown>).refreshToken, baseSession.refreshToken);
});

function fakeRequest(options: { cookieHeader?: string; body?: unknown; }): Request {
  return {
    headers: options.cookieHeader ? { cookie: options.cookieHeader } : {},
    body: options.body
  } as unknown as Request;
}

test('resolveRawRefreshToken prefers the cookie when present (web)', () => {
  const req = fakeRequest({
    cookieHeader: `${COOKIE}=from-cookie; other=1`,
    body: { refreshToken: 'from-body' }
  });
  assert.equal(resolveRawRefreshToken(req), 'from-cookie');
});

test('resolveRawRefreshToken falls back to the JSON body when there is no cookie (mobile)', () => {
  const req = fakeRequest({ body: { refreshToken: 'from-body' } });
  assert.equal(resolveRawRefreshToken(req), 'from-body');
});

test('resolveRawRefreshToken returns undefined when neither channel has a token', () => {
  const req = fakeRequest({ body: {} });
  assert.equal(resolveRawRefreshToken(req), undefined);
});

test('resolveRawRefreshToken ignores a non-string refreshToken in the body', () => {
  const req = fakeRequest({ body: { refreshToken: 12345 } });
  assert.equal(resolveRawRefreshToken(req), undefined);
});
