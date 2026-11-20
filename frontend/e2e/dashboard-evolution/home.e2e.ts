import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { formatMoney } from '../../src/app/shared/utils/currency';
import type { DashboardData } from '../../src/app/features/dashboard/models/dashboard.models';

const work = process.env['ONBOARDING_E2E_WORK'];
if (!work?.startsWith('/tmp/algocredito-onboarding-e2e.')) throw new Error('Usa el arnés local desechable.');
const ready = JSON.parse(readFileSync(resolve(work, 'ready.json'), 'utf8')) as {
  uiOrigin: string;
  accounts: Record<string, {username: string; password: string}>;
};

async function login(page: Page) {
  await page.goto(ready.uiOrigin + '/acceso');
  await page.getByLabel(/Correo electrónico o usuario/i).fill(ready.accounts['desktop'].username);
  await page.locator('input[name=password]').fill(ready.accounts['desktop'].password);
  await page.getByRole('button', {name: /Iniciar sesión/i}).click();
  await expect(page).toHaveURL(/\/inicio$/);
}

test.beforeEach(async ({page}) => {
  await page.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1'
    ? route.continue() : route.abort());
});

test('inicio real sin cobros y enlace al filtro de atrasos', async ({page}) => {
  const readyMetrics = page.waitForResponse(response => new URL(response.url()).pathname === '/api/dashboard' && response.ok());
  await login(page);
  const data: DashboardData = await (await readyMetrics).json();
  const summary = page.getByRole('region', {name:'Resumen de cartera y cobros'});
  const balance = data.metrics.portfolioByCurrency[0];
  await expect(summary).toContainText(balance ? formatMoney(balance.amount, balance.currency) : formatMoney(0, 'DOP'));
  expect(data.monthlyCollections.every(month => month.amount === 0)).toBe(true);
  await expect(page.getByText('Sin cobros confirmados', {exact:true})).toBeVisible();
  await summary.getByRole('link', {name:'Ver atrasos'}).click();
  await expect(page).toHaveURL(/\/cobranza\?filtro=vencidas$/);
  await expect(page.getByRole('button', {name:'Vencidos', exact:true})).toHaveAttribute('aria-pressed', 'true');
});

test('serie sintética por moneda, importes exactos y cambio de ventana sin nueva consulta', async ({page}) => {
  let requests = 0;
  await page.route('**/api/dashboard', async route => {
    requests++;
    const response = await route.fetch();
    const data: DashboardData = await response.json();
    await route.fulfill({response, json: {
      ...data,
      monthlyCollectionsCurrency: 'USD',
      monthlyCollections: [
        {label:'Jun', amount:0}, {label:'Jul', amount:100}, {label:'Aug', amount:90},
        {label:'Sep', amount:40}, {label:'Oct', amount:31.01}, {label:'Nov', amount:24.05}
      ],
    }});
  });
  await login(page);
  const chart = page.getByRole('region', {name:'Cobros por mes'});
  await expect(chart.getByRole('listitem')).toHaveCount(6);
  await expect(chart.getByRole('listitem').last()).toContainText(formatMoney(24.05, 'USD'));
  await expect(chart.getByRole('listitem').last()).toContainText('En curso');
  await expect(chart.getByRole('listitem').first()).toContainText(formatMoney(0, 'USD'));
  await chart.getByRole('button', {name:'3 meses', exact:true}).press('Space');
  await expect(chart.getByRole('listitem')).toHaveCount(3);
  await chart.getByRole('button', {name:'6 meses', exact:true}).click();
  await expect(chart.getByRole('listitem')).toHaveCount(6);
  expect(requests).toBe(1);
  for (const width of [320, 390, 768, 1440]) {
    await page.setViewportSize({width, height:900});
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await expect(chart.getByRole('listitem').last()).toBeVisible();
  }
});
