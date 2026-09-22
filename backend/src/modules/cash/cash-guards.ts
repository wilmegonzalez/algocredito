import type { PoolClient } from 'pg';
import * as repository from './cash.repository.js';

/**
 * Guardas que comparten todos los servicios de Caja.
 *
 * Viven aparte para que cualquier servicio pueda importarlas sin que
 * cash.service, differences.service y fund-delivery.service se importen
 * en círculo.
 */

function controlled(status: number, code: string, message: string) {
  return { status, code, message };
}

/**
 * Caja es capacidad de empresa, no solo permiso. El router HTTP ya la exige
 * para todo /cash; esto la exige también a quien llama al servicio desde
 * otro módulo (desembolsos, cobros) o desde una prueba.
 */
export async function assertCashModuleEnabled(
  client: PoolClient,
  tenantId: string
): Promise<void> {
  if (!await repository.cashModuleEnabled(client, tenantId)) {
    throw controlled(
      409,
      'CASH_MODULE_DISABLED',
      'El módulo de Caja está deshabilitado. Registra el cobro como pago manual.'
    );
  }
}

/**
 * La fecha de una operación de caja tiene que estar viva en los dos cortes:
 * el día de bóveda de la sucursal no cerrado y la fecha operativa no cerrada
 * por conciliación. La base repite la comprobación al insertar (118); aquí
 * se hace antes para responder con un código y no con un error de trigger.
 */
export async function assertBusinessDayOpen(
  client: PoolClient,
  input: { tenantId: string; branchId: string; currency: string; operationalDate: string }
): Promise<void> {
  const estado = await client.query(
    `SELECT
       operational_day_is_closed_067($1, $4::date) AS "operationalClosed",
       EXISTS (
         SELECT 1 FROM cash_vault_days dia
         JOIN cash_branch_vaults boveda
           ON boveda.tenant_id = dia.tenant_id AND boveda.id = dia.vault_id
        WHERE dia.tenant_id = $1 AND boveda.branch_id = $2
          AND boveda.currency = $3 AND dia.business_date = $4::date
          AND dia.status = 'CLOSED'
       ) AS "vaultDayClosed"`,
    [input.tenantId, input.branchId, input.currency, input.operationalDate]
  );
  if (estado.rows[0]?.vaultDayClosed) {
    throw controlled(
      409,
      'CASH_VAULT_DAY_CLOSED',
      `El día de bóveda ${input.operationalDate} ya fue cerrado: no admite movimientos.`
    );
  }
  if (estado.rows[0]?.operationalClosed) {
    throw controlled(
      409,
      'CASH_OPERATIONAL_DAY_CLOSED',
      `La fecha operativa ${input.operationalDate} está cerrada.`
    );
  }
}
