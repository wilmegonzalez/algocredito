import { startWorkerLoop, workersAreStopping, annotateWorkerContext, isShutdownNoise, reportWorkerIssue, workerErrorCode } from '../../shared/worker-lifecycle.js';
import { isDatabaseUnavailable } from '../../core/database/connection.js';
import { accountsRepository } from './accounts.repository.js';
import { expireAccountOperations } from './account-operation.service.js';
import { expireAccountTransfers } from './account-transfer.service.js';
import { expireAccountLoanPayments } from './account-loan-payment.service.js';
import { runAutoDebits } from './account-autodebit-runner.service.js';
import { runInterest } from './account-interest-runner.service.js';
import { runFees } from './account-fee-runner.service.js';
import { expireAccountBankDeposits } from './account-bank-deposit.service.js';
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
            await expireAccountTransfers(tenant.id);
            await expireAccountLoanPayments(tenant.id);
            await expireAccountBankDeposits(tenant.id);
        }
        catch (error) {
            if (isShutdownNoise(error))
                break;
            if (isDatabaseUnavailable(error))
                throw error;
            reportWorkerIssue(error);
            console.error('No se pudieron registrar vencimientos de Cuentas.', { tenantId: tenant.id, code: workerErrorCode(error) });
        }
    }
}
/**
 * 171: débitos automáticos de cuotas. Cada pasada planifica las obligaciones
 * exigibles y, dentro de la ventana local de cada empresa, las cobra; reclamar
 * con SKIP LOCKED permite varias instancias sin cobrar dos veces.
 */
export async function processAutoDebits() {
    annotateWorkerContext({ operation: 'autodebit' });
    try {
        await runAutoDebits();
    }
    catch (error) {
        if (isShutdownNoise(error))
            return;
        if (isDatabaseUnavailable(error))
            throw error;
        reportWorkerIssue(error);
        console.error('No se pudieron procesar los débitos automáticos.', { code: workerErrorCode(error) });
    }
}
/**
 * 173: devengo y acreditación de intereses de ahorro. Cada pasada confirma el
 * schema antes de escribir y procesa los meses cerrados y períodos vencidos; la
 * base impide devengar o acreditar dos veces el mismo tramo.
 */
export async function processSavingsInterest() {
    annotateWorkerContext({ operation: 'savings-interest' });
    try {
        await runInterest();
    }
    catch (error) {
        if (isShutdownNoise(error))
            return;
        if (isDatabaseUnavailable(error))
            throw error;
        reportWorkerIssue(error);
        console.error('No se pudieron procesar los intereses de ahorro.', { code: workerErrorCode(error) });
    }
}
/**
 * 188: comisión de mantenimiento mensual. Cada pasada confirma el schema antes de escribir y
 * registra los meses cerrados; la base impide registrar dos veces el mismo mes de una cuenta.
 */
export async function processAccountFees() {
    annotateWorkerContext({ operation: 'account-fees' });
    try {
        await runFees();
    }
    catch (error) {
        if (isShutdownNoise(error))
            return;
        if (isDatabaseUnavailable(error))
            throw error;
        reportWorkerIssue(error);
        console.error('No se pudieron procesar las comisiones de cuentas.', { code: workerErrorCode(error) });
    }
}
export function startAccountOperationsWorker() {
    const loop = startWorkerLoop({ name: 'account-operations-expiry', intervalMs: 60000, run: processAccountExpirations });
    const autodebit = startWorkerLoop({ name: 'account-autodebit', intervalMs: 5 * 60000, run: processAutoDebits });
    const interest = startWorkerLoop({ name: 'account-interest', intervalMs: 30 * 60000, run: processSavingsInterest });
    const fees = startWorkerLoop({ name: 'account-fees', intervalMs: 60 * 60000, run: processAccountFees });
    return () => Promise.all([loop.stop(), autodebit.stop(), interest.stop(), fees.stop()]).then(() => undefined);
}
