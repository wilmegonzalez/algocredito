import { defineConfig } from '@playwright/test';

/**
 * Pruebas de extremo a extremo contra la aplicación real.
 *
 * Usan la API y la base de datos de un entorno controlado, no simulaciones:
 * un `mock` aquí escondería justo los fallos de integración que estas pruebas
 * existen para encontrar.
 *
 * El escenario lo monta `e2e/seed.ts`, que crea una empresa desechable con
 * una contraseña generada al vuelo y la borra al terminar.
 */
export default defineConfig({
  testDir: './e2e',
  testMatch: /.*\.e2e\.ts/,
  // Billing con simulador contractual usa su harness y configuración aislados.
  testIgnore: '**/billing/**',
  // En serie: comparten la misma base y el mismo servidor.
  workers: 1,
  fullyParallel: false,
  timeout: 60_000,
  expect: { timeout: 15_000 },
  reporter: [['list']],
  globalSetup: './e2e/global-setup.ts',
  globalTeardown: './e2e/global-teardown.ts',
  use: {
    baseURL: process.env.APP_E2E_URL ?? 'http://localhost:4200',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure'
  },
  projects: [
    { name: 'chromium', use: { browserName: 'chromium' } }
  ]
});
