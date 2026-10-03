import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import type { Request, Response } from 'express';
import { registerSchema, loginSchema } from '../src/modules/auth/auth-flow.service.js';
import { errorHandler } from '../src/core/http/error.middleware.js';
import { clientSchema } from '../src/shared/http/request-helpers.js';
import {
  evaluateLoanCreationLimit
} from '../src/modules/loans/loan-limit.service.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const workspace = path.resolve(root, '..');
const publicJwk = {
  kty: 'EC' as const,
  crv: 'P-256' as const,
  x: 'A'.repeat(43),
  y: 'B'.repeat(43)
};

test('registration normalizes global email and username case and whitespace', () => {
  const parsed = registerSchema.parse({
    organizationName: 'Empresa Prueba',
    name: 'Ana Pérez',
    customerType: 'COMPANY',
    documentType: 'RNC',
    documentNumber: '130-86234-6',
    legalName: 'Empresa Prueba SRL',
    username: '  Ana.PEREZ  ',
    email: '  ANA@EXAMPLE.COM  ',
    password: 'Una-clave-segura-123',
    dpopPublicJwk: publicJwk
  });
  assert.equal(parsed.username, 'ana.perez');
  assert.equal(parsed.email, 'ana@example.com');
});

test('login accepts username or email through one non-enumerating identifier', () => {
  const username = loginSchema.parse({
    identifier: '  ANA.PEREZ ',
    password: 'incorrecta-o-correcta',
    dpopPublicJwk: publicJwk
  });
  const legacyEmail = loginSchema.parse({
    email: ' ANA@EXAMPLE.COM ',
    password: 'incorrecta-o-correcta',
    dpopPublicJwk: publicJwk
  });
  assert.equal(username.identifier, 'ana.perez');
  assert.equal(legacyEmail.identifier, 'ana@example.com');

  const source = readFileSync(
    path.join(root, 'src/modules/auth/login.service.ts'),
    'utf8'
  );
  assert.match(source, /Credenciales inválidas\./);
  assert.doesNotMatch(source, /Correo o contraseña incorrectos/);
});

test('client document validation distinguishes cedula and passport', () => {
  const common = {
    firstName: 'Ana',
    lastName: 'Pérez',
    phone: '8095550101',
    email: ' ANA@CLIENTE.COM ',
    address: '',
    occupation: '',
    notes: ''
  };
  assert.equal(clientSchema.parse({
    ...common,
    documentType: 'CEDULA',
    documentNumber: '001-1234567-8'
  }).email, 'ana@cliente.com');
  assert.throws(() => clientSchema.parse({
    ...common,
    documentType: 'CEDULA',
    documentNumber: 'AB123456'
  }));
  assert.deepEqual(
    clientSchema.parse({
      ...common,
      documentType: 'PASSPORT',
      documentNumber: 'ab-123 456',
      issuingCountry: 'do'
    }).issuingCountry,
    'DO'
  );
  assert.throws(() => clientSchema.parse({
    ...common,
    documentType: 'PASSPORT',
    documentNumber: 'AB123456'
  }));
});

/*
 * El cupo de la prueba cuenta préstamos ACTIVOS, no originados.
 *
 * Antes contaba el histórico de trial_loan_usage: una empresa que originaba
 * cinco y los cobraba los cinco se quedaba sin poder crear ninguno más, con
 * la cartera vacía y sin nada que hubiera hecho mal. El registro histórico se
 * sigue escribiendo, pero ya no decide.
 */
test('el cupo de la prueba cuenta préstamos activos, no originados', () => {
  assert.deepEqual(evaluateLoanCreationLimit({
    subscriptionStatus: 'TRIALING',
    activeLoans: 4,
    trialLoanLimit: 5,
    maxActiveLoans: 100
  }), { allowed: true });

  assert.deepEqual(evaluateLoanCreationLimit({
    subscriptionStatus: 'TRIALING',
    activeLoans: 5,
    trialLoanLimit: 5,
    maxActiveLoans: 100
  }), {
    allowed: false,
    reason: 'TRIAL_ACTIVE_LIMIT',
    used: 5,
    limit: 5
  });

  // Cero activos con la prueba al tope de originados: liquidar libera sitio.
  assert.deepEqual(evaluateLoanCreationLimit({
    subscriptionStatus: 'TRIALING',
    activeLoans: 0,
    trialLoanLimit: 5,
    maxActiveLoans: 100
  }), { allowed: true });
});

test('fuera de la prueba el techo es el del plan, y null es sin límite', () => {
  assert.deepEqual(evaluateLoanCreationLimit({
    subscriptionStatus: 'ACTIVE',
    activeLoans: 499,
    trialLoanLimit: 5,
    maxActiveLoans: 500
  }), { allowed: true });

  assert.deepEqual(evaluateLoanCreationLimit({
    subscriptionStatus: 'ACTIVE',
    activeLoans: 500,
    trialLoanLimit: 5,
    maxActiveLoans: 500
  }), {
    allowed: false,
    reason: 'PLAN_ACTIVE_LIMIT',
    used: 500,
    limit: 500
  });

  assert.deepEqual(evaluateLoanCreationLimit({
    subscriptionStatus: 'ACTIVE',
    activeLoans: 50_000,
    trialLoanLimit: 5,
    maxActiveLoans: null
  }), { allowed: true });
});

test('PostgreSQL migration has normalized unique indexes and immutable usage ledger semantics', () => {
  const migration = readFileSync(
    path.join(
      workspace,
      'database/algocredito_upgrade_022_identity_clients_trial_limits.sql'
    ),
    'utf8'
  );
  assert.match(migration, /users_normalized_email_key[\s\S]*lower\(btrim\(email\)\)/);
  assert.match(migration, /users_normalized_username_key[\s\S]*lower\(btrim\(username\)\)/);
  assert.match(migration, /clients_tenant_normalized_email_key/);
  assert.match(migration, /clients_tenant_document_key/);
  assert.match(migration, /clients_tenant_passport_key/);
  assert.match(migration, /CREATE TABLE IF NOT EXISTS trial_loan_usage/);
  assert.doesNotMatch(migration, /ON DELETE CASCADE/);

  const loanSource = readFileSync(
    path.join(root, 'src/modules/loans/loans.service.ts'),
    'utf8'
  );
  assert.match(loanSource, /SELECT id FROM subscriptions WHERE tenant_id=\$1 FOR UPDATE/);
  // El registro histórico se sigue escribiendo: dice cuántos originó una
  // empresa durante la prueba, que es otra pregunta.
  assert.match(loanSource, /INSERT INTO trial_loan_usage/);
  /*
   * Pero ya no decide el cupo. Si volviera a aparecer en una consulta de
   * conteo, el cupo dejaría de liberarse al liquidar un préstamo.
   */
  assert.doesNotMatch(loanSource, /FROM trial_loan_usage/);
});

test('unique constraint errors return precise 409 messages', () => {
  function responseFor(constraint: string) {
    let status = 0;
    let body: any;
    const response = {
      locals: {},
      status(value: number) {
        status = value;
        return this;
      },
      json(value: unknown) {
        body = value;
        return this;
      }
    } as unknown as Response;
    errorHandler(
      { code: '23505', constraint },
      {} as Request,
      response,
      () => undefined
    );
    return { status, body };
  }

  assert.deepEqual(responseFor('users_normalized_email_key'), {
    status: 409,
    body: {
      code: 'EMAIL_ALREADY_REGISTERED',
      message: 'Este correo electrónico ya está registrado.'
    }
  });
  assert.equal(
    responseFor('users_normalized_username_key').body.message,
    'Este nombre de usuario ya está registrado.'
  );
  assert.equal(
    responseFor('clients_tenant_normalized_email_key').body.message,
    'Ya existe un cliente con este correo electrónico.'
  );
  assert.equal(
    responseFor('clients_tenant_passport_key').body.message,
    'Ya existe un cliente con este número de documento.'
  );
});
