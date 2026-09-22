import {
  annotateWorkerContext,
  isShutdownNoise,
  startWorkerLoop,
  workersAreStopping
} from '../../shared/worker-lifecycle.js';
import { isDatabaseUnavailable } from '../../core/database/connection.js';
import { collectionGoalsRepository } from './collection-goals.repository.js';
import { captureTenantProgress } from './collection-goals.service.js';

async function captureProgress(): Promise<void> {
  const tenants = await collectionGoalsRepository.query<{ id: string }>(
    `SELECT organization.id
     FROM organizations organization
     WHERE organization.is_active = true
       AND EXISTS (
         SELECT 1
         FROM collection_goals goal
         WHERE goal.tenant_id = organization.id
           AND goal.status = 'ACTIVE'
       )
     ORDER BY organization.id`
  );
  for (const tenant of tenants.rows) {
    // El cierre corta el bucle aquí, antes de pedirle nada al pool.
    if (workersAreStopping()) break;
    annotateWorkerContext({ tenantId: tenant.id });
    try {
      await captureTenantProgress(tenant.id);
    } catch (error) {
      // Durante el cierre, una consulta en vuelo puede llegar cuando el
      // pool acaba de cerrarse. Eso no es un incidente.
      if (isShutdownNoise(error)) break;
      // Si la base no responde, seguir con la siguiente empresa solo suma
      // esperas: se corta la pasada y el bucle vuelve más tarde.
      if (isDatabaseUnavailable(error)) throw error;
      const message = error instanceof Error
        ? error.message
        : 'Error desconocido';
      console.error(
        `No se pudo actualizar el progreso de metas para ${tenant.id}: ${message}`
      );
    }
  }
}

export function startCollectionGoalsWorker(): () => Promise<void> {
  const loop = startWorkerLoop({ name: 'collection-goals', intervalMs: 60 * 60_000, run: captureProgress });
  return () => loop.stop();
}
