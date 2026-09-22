import { writeFileSync } from 'node:fs';
import { seedTenant } from './seed';

/**
 * Prepara el entorno una sola vez por ejecución: crea la empresa desechable
 * y deja sus datos donde las pruebas puedan leerlos.
 *
 * No guarda ninguna sesión. AlgoCredito rota el token de refresco en cada uso
 * y detecta la reutilización, así que un `storageState` reinyectado quedaría
 * inválido a la segunda prueba. Cada archivo abre su propia sesión y la
 * mantiene viva mientras dura.
 */
export default async function globalSetup(): Promise<void> {
  const tenant = await seedTenant();
  writeFileSync('e2e/.tenant.json', JSON.stringify(tenant, null, 2));
}
