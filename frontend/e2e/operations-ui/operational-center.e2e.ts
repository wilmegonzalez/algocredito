import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { OperationalDay } from '../../src/app/features/operations/models/operations.models';

const work = process.env['ONBOARDING_E2E_WORK'];
if (!work?.startsWith('/tmp/algocredito-onboarding-e2e.')) throw new Error('Use el arnés desechable.');
const ready = JSON.parse(readFileSync(resolve(work, 'ready.json'), 'utf8')) as {
  uiOrigin: string;
  accounts: { desktop: { username: string; password: string } };
};

const day: OperationalDay = {
  operationalDate: '2026-11-19',
  capabilities: { canClose: true, canReopen: true },
  activity: {
    confirmedPayments: 24, collectedAmount: null, collectedCurrency: null,
    collectedAmounts: [{ currency: 'DOP', amount: '2500.25', payments: 21 }, { currency: 'USD', amount: '42.75', payments: 3 }],
    voidedPayments: 2, confirmedDisbursements: 3, cashSessions: 4, openCashSessions: 1,
    pendingReviewSessions: 0, unresolvedDifferences: 0, criticalFindings: 0
  },
  closure: null,
  blockers: [{ code: 'CASH_SESSIONS_OPEN', message: 'Una jornada de caja sigue abierta.' }]
};

test('Centro operativo alinea indicadores y Observaciones y conserva las guardas de cierre', async ({ page }) => {
  await page.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1'
    ? route.continue() : route.abort());
  await page.route('**/api/operational-day', route => route.fulfill({ json: day }));
  let attempts = 0;
  await page.route('**/api/operational-day/close', route => {
    attempts++;
    return route.abort();
  });

  await page.goto(ready.uiOrigin + '/acceso');
  await page.getByLabel(/Correo electrónico o usuario/i).fill(ready.accounts.desktop.username);
  await page.locator('input[name="password"]').fill(ready.accounts.desktop.password);
  await page.getByRole('button', { name: /Iniciar sesión/i }).click();
  await page.waitForURL(/\/inicio/);
  await page.goto(ready.uiOrigin + '/operaciones');

  const tabs = page.getByRole('tablist', { name: 'Secciones del centro operativo' });
  const today = tabs.getByRole('tab', { name: /^Hoy/ });
  await expect(today).toHaveAttribute('tabindex', '0');
  await today.focus();
  await page.keyboard.press('ArrowRight');
  await expect(tabs.getByRole('tab', { name: /^Conciliación/ })).toBeFocused();
  await page.keyboard.press('ArrowRight');
  const date = tabs.getByRole('tab', { name: /^Fecha operativa/ });
  await expect(date).toBeFocused();
  await expect(date).toHaveAttribute('aria-selected', 'true');
  await expect(today).toHaveAttribute('tabindex', '-1');
  const panel = page.getByRole('tabpanel', { name: /^Fecha operativa/ });
  const facts = panel.locator('.day-activity');
  for (const caption of ['Pagos confirmados', 'Cobros por moneda', 'Reversos', 'Desembolsos', 'Jornadas de caja']) {
    await expect(facts.getByText(caption, { exact: true })).toBeVisible();
  }
  await expect(facts).toContainText('DOP 2500.25');
  await expect(facts).toContainText('USD 42.75');
  await expect(panel.locator('time')).toHaveAttribute('datetime', day.operationalDate);

  const notes = panel.getByRole('textbox', { name: 'Observaciones', exact: true });
  await notes.fill('Observación sintética para revisión.');
  const labelBox = await panel.locator('label[for="operations-closing-notes"]').boundingBox();
  const inputBox = await notes.boundingBox();
  expect(labelBox!.y + labelBox!.height).toBeLessThan(inputBox!.y);
  expect(Math.abs(labelBox!.x - inputBox!.x)).toBeLessThan(2);

  const close = panel.getByRole('button', { name: 'Cerrar fecha operativa', exact: true });
  const area = await panel.locator('.day-control').boundingBox();
  expect((await close.boundingBox())!.width).toBeLessThan(area!.width);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
  await expect(close).toBeDisabled();
  await panel.getByRole('checkbox', { name: /Cerrar de todos modos/ }).check();
  await close.click();
  const confirmation = page.getByRole('alertdialog', { name: 'Confirmar cierre del día' });
  await expect(confirmation).toBeVisible();
  await confirmation.getByRole('button', { name: 'Cancelar', exact: true }).click();
  await expect(confirmation).toHaveCount(0);
  await expect(notes).toHaveValue('Observación sintética para revisión.');
  expect(attempts).toBe(0);
});
