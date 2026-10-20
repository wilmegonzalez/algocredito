import { startWorkerLoop, workersAreStopping, annotateWorkerContext, isShutdownNoise } from '../../shared/worker-lifecycle.js';
import { isDatabaseUnavailable } from '../../core/database/connection.js';
import { accountsRepository } from './accounts.repository.js';
import { expireAccountOperations } from './account-operation.service.js';
export async function processAccountExpirations() {
    const tenants = await accountsRepository.query<{
        id: string;
    }>('SELECT id FROM organizations WHERE is_active=true ORDER BY id');
    for (const tenant of tenants.rows) {
        if (workersAreStopping())
            break;
        annotateWorkerContext({ tenantId: tenant.id, operation: 'expire-requests' });
        try {
            await expireAccountOperations(tenant.id);
        }
        catch (error) {
            if (isShutdownNoise(error))
                break;
            if (isDatabaseUnavailable(error))
                throw error;
            console.error('No se pudieron registrar vencimientos de Cuentas.', { tenantId: tenant.id, code: (error as {
                    code?: string;
                }).code ?? 'UNKNOWN' });
        }
    }
}
export function startAccountOperationsWorker() {
    const loop = startWorkerLoop({ name: 'account-operations-expiry', intervalMs: 60000, run: processAccountExpirations });
    return () => loop.stop();
}
