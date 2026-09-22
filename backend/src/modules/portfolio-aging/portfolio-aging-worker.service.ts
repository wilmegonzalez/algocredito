import {
  annotateWorkerContext,
  isShutdownNoise,
  startWorkerLoop,
  workersAreStopping
} from '../../shared/worker-lifecycle.js';
import { isDatabaseUnavailable } from '../../core/database/connection.js';
import { portfolioAgingRepository } from './portfolio-aging.repository.js';
import { captureTenantDailySnapshot } from './portfolio-aging.service.js';

async function captureDailySnapshots(): Promise<void> {
  const tenants = await portfolioAgingRepository.query<{ id: string }>(
    'SELECT id FROM organizations WHERE is_active = true ORDER BY id'
  );
  for (const tenant of tenants.rows) {
    // El cierre corta el bucle aquí, antes de pedirle nada al pool.
    if (workersAreStopping()) break;
    annotateWorkerContext({ tenantId: tenant.id });
    try {
      await captureTenantDailySnapshot(tenant.id);
    } catch (error) {
      // Durante el cierre, una consulta en vuelo puede llegar cuando el
      // pool acaba de cerrarse. Eso no es un incidente.
      if (isShutdownNoise(error)) break;
      // Si la base no responde, seguir con la siguiente empresa solo suma
      // esperas: se corta la pasada y el bucle vuelve más tarde.
      if (isDatabaseUnavailable(error)) throw error;
      const message = error instanceof Error ? error.message : 'Error desconocido';
      console.error(
        `No se pudo crear el snapshot diario de cartera para ${tenant.id}: ${message}`
      );
    }
  }
}

export function startPortfolioAgingWorker(): () => Promise<void> {
  const loop = startWorkerLoop({ name: 'portfolio-aging', intervalMs: 60 * 60_000, run: captureDailySnapshots });
  return () => loop.stop();
}
