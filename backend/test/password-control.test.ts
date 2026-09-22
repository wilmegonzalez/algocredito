import assert from 'node:assert/strict';
import test from 'node:test';
import type { NextFunction, Response } from 'express';
import { requirePasswordChangeResolved } from '../src/core/security/auth.middleware.js';
import type { AuthenticatedRequest, SessionUser } from '../src/shared/types.js';

function requestWith(requireChange: boolean): AuthenticatedRequest {
  const auth: SessionUser = {
    userId: 'a',
    tenantId: 'b',
    membershipId: 'c',
    sessionId: 'd9428888-122b-4a68-a7a1-472677b75e89',
    role: 'VIEWER',
    roleId: 'd',
    roleCode: 'VIEWER',
    roleName: 'Consulta',
    permissions: ['dashboard.view'],
    authVersion: 1,
    requiresPasswordChange: requireChange,
    email: 'user@example.com',
    sessionDurationMinutes: 240,
    cnf: { jkt: 'bound-key-thumbprint' }
  };
  return { auth } as AuthenticatedRequest;
}

test('blocks operational requests while password change is required', () => {
  let statusCode = 200;
  let body: unknown;
  let nextCalls = 0;
  const response = {
    status(code: number) {
      statusCode = code;
      return this;
    },
    json(value: unknown) {
      body = value;
      return this;
    }
  } as unknown as Response;
  const next = (() => { nextCalls += 1; }) as NextFunction;

  requirePasswordChangeResolved(requestWith(true), response, next);

  assert.equal(nextCalls, 0);
  assert.equal(statusCode, 403);
  assert.deepEqual(body, {
    code: 'PASSWORD_CHANGE_REQUIRED',
    message: 'Debes cambiar tu contraseña temporal antes de continuar.'
  });
});

test('allows operational requests after password change', () => {
  let nextCalls = 0;
  const next = (() => { nextCalls += 1; }) as NextFunction;

  requirePasswordChangeResolved(
    requestWith(false),
    {} as Response,
    next
  );

  assert.equal(nextCalls, 1);
});
