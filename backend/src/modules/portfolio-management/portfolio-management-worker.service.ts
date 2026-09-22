import {
  annotateWorkerContext,
  isShutdownNoise,
  startWorkerLoop,
  workersAreStopping
} from '../../shared/worker-lifecycle.js';
import { isDatabaseUnavailable } from '../../core/database/connection.js';
import { portfolioManagementRepository } from './portfolio-management.repository.js';
import { processTenantQueue } from './portfolio-management.service.js';

export async function processQueues(): Promise<void> {
  const tenants = await portfolioManagementRepository.query<{ id: string }>(
    `SELECT organization.id
     FROM organizations organization
     WHERE organization.is_active = true
       AND (
         EXISTS (
           SELECT 1
           FROM portfolio_assignment_jobs job
           WHERE job.tenant_id = organization.id
             AND job.status IN ('PENDING', 'PROCESSING')
         )
         OR EXISTS (
           SELECT 1
           FROM loan_portfolio_assignments assignment
           WHERE assignment.tenant_id = organization.id
             AND (
               (
                 assignment.status = 'SCHEDULED'
                 AND assignment.starts_on <=
                   (CURRENT_TIMESTAMP AT TIME ZONE organization.timezone)::date
               )
               OR (
                 assignment.status = 'ACTIVE'
                 AND assignment.ends_on IS NOT NULL
                 AND assignment.ends_on <
                   (CURRENT_TIMESTAMP AT TIME ZONE organization.timezone)::date
               )
             )
         )
       )
     ORDER BY organization.id`
  );
  for (const tenant of tenants.rows) {
    // El cierre corta el bucle aquí, antes de pedirle nada al pool.
    if (workersAreStopping()) break;
    annotateWorkerContext({ tenantId: tenant.id });
    try {
      await processTenantQueue(tenant.id);
    } catch (error) {
      // Durante el cierre, una consulta en vuelo puede llegar cuando el
      // pool acaba de cerrarse. Eso no es un incidente.
      if (isShutdownNoise(error)) break;
      // Si la base no responde, seguir con la siguiente empresa solo suma
      // esperas: se corta la pasada y el bucle vuelve más tarde.
      if (isDatabaseUnavailable(error)) throw error;
      const message = error instanceof Error ? error.message : 'Error desconocido';
      console.error(
        `No se pudo procesar la asignación de cartera para ${tenant.id}: ${message}`
      );
    }
  }
}

export function startPortfolioManagementWorker(): () => Promise<void> {
  const loop = startWorkerLoop({ name: 'portfolio-management', intervalMs: 2_000, run: processQueues });
  return () => loop.stop();
}
