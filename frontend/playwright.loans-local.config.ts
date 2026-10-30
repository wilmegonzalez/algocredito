import { defineConfig } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import base from './playwright.config';

/**
 * E2E de Préstamos (acceso, recibo de pago y pantallas de préstamos) contra el harness
 * desechable de navegador: compilación de producción, API real y PostgreSQL temporal.
 * Reutiliza las pruebas y la semilla por defecto, que nunca se ejecutan contra la base
 * persistente desde este config: la URL y la base vienen del harness.
 */
const work = process.env['ONBOARDING_E2E_WORK'];
if (!work?.startsWith('/tmp/algocredito-onboarding-e2e.')) throw new Error('Use el harness desechable.');
const ready = JSON.parse(readFileSync(resolve(work, 'ready.json'), 'utf8')) as { uiOrigin: string };
const database = process.env['APP_E2E_DISPOSABLE_DATABASE_URL'];
if (!database || !/^postgresql:\/\/[^@]+@127\.0\.0\.1:\d+\/onboarding_e2e_test$/.test(database)) throw new Error('Base desechable requerida.');
process.env['APP_E2E_DATABASE_URL'] = database;
process.env['APP_E2E_DATABASE_TCP'] = '1';
const webkit = process.env['UI_E2E_BROWSER'] === 'webkit';
export default defineConfig({
  ...base,
  testMatch: /(access|receipt|responsive)\.e2e\.ts$/,
  testIgnore: ['**/billing/**', '**/accounts/**', '**/accounts-integration/**', '**/cash158/**', '**/numbering/**',
    '**/onboarding/**', '**/design-system/**', '**/passkeys/**'],
  use: { ...base.use, baseURL: ready.uiOrigin, trace: 'off', screenshot: 'off', video: 'off' },
  projects: [webkit ? { name: 'webkit', use: { browserName: 'webkit' } } : { name: 'chromium', use: { browserName: 'chromium', channel: 'chromium' } }]
});
