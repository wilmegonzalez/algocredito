import type { PoolClient } from 'pg';

/**
 * Base de efectivo para una empresa de prueba (140).
 *
 * Desde la 140 la política por defecto devenga interés y mora y reconoce los
 * cargos al desembolsar. Las pruebas que especifican el reparto de un cobro,
 * la condonación sin efecto en el mayor o el cargo reconocido al cobrarse
 * describen la base de efectivo, que sigue siendo una política soportada: la
 * publican aquí, como lo haría la empresa, en vez de reescribir lo que
 * verifican. La base devengada la cubre `postgres-loan-accounting.test.ts`.
 */
export async function useCashRecognition(client: PoolClient, tenantId: string, actorId: string) {
  await client.query(`SELECT set_config('app.tenant_id', $1, false)`, [tenantId]);
  await client.query(
    `INSERT INTO accounting_loan_policies (
       tenant_id, version, recognition_basis, interest_accrual_method, change_reason, created_by
     ) VALUES ($1, 1, 'CASH', 'DAILY', 'Prueba: interés, mora y cargos se reconocen al cobrarse.', $2)`,
    [tenantId, actorId]
  );
}
