import {
  annotateWorkerContext,
  isShutdownNoise,
  startWorkerLoop,
  workersAreStopping
} from '../../shared/worker-lifecycle.js';
import { isDatabaseUnavailable } from '../../core/database/connection.js';
import { portfolioRatesRepository } from './portfolio-rates.repository.js';
import { captureTenantRateSnapshot } from './portfolio-rates.service.js';

async function captureSnapshots(): Promise<void> {
  const tenants = await portfolioRatesRepository.query<{ id: string }>(
    'SELECT id FROM organizations WHERE is_active = true ORDER BY id'
  );
  for (const tenant of tenants.rows) {
    // El cierre corta el bucle aquí, antes de pedirle nada al pool.
    if (workersAreStopping()) break;
    annotateWorkerContext({ tenantId: tenant.id });
    try {
      await captureTenantRateSnapshot(tenant.id);
    } catch (error) {
      // Durante el cierre, una consulta en vuelo puede llegar cuando el
      // pool acaba de cerrarse. Eso no es un incidente.
      if (isShutdownNoise(error)) break;
      // Si la base no responde, seguir con la siguiente empresa solo suma
      // esperas: se corta la pasada y el bucle vuelve más tarde.
      if (isDatabaseUnavailable(error)) throw error;
      const message = error instanceof Error ? error.message : 'Error desconocido';
      console.error(
        `No se pudo crear el snapshot de tasa para ${tenant.id}: ${message}`
      );
    }
  }
}

export function startPortfolioRatesWorker(): () => Promise<void> {
  const loop = startWorkerLoop({ name: 'portfolio-rates', intervalMs: 60 * 60_000, run: captureSnapshots });
  return () => loop.stop();
}
