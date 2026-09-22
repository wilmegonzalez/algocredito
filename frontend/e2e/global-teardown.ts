import { existsSync, readFileSync, rmSync } from 'node:fs';
import { purgeTenant } from './seed';

/** Retira la empresa de prueba y el estado de sesión. */
export default async function globalTeardown(): Promise<void> {
  if (existsSync('e2e/.tenant.json')) {
    const tenant = JSON.parse(readFileSync('e2e/.tenant.json', 'utf8'));
    await purgeTenant(tenant.tenantId);
    rmSync('e2e/.tenant.json', { force: true });
  }
  rmSync('e2e/.session.json', { force: true });
}
