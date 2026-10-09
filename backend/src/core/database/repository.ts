import type {
  PoolClient,
  QueryResult,
  QueryResultRow
} from 'pg';
import { acquireClient, pool, withTenant } from './database.js';

/**
 * Único punto de entrada para ejecutar consultas desde los módulos.
 *
 * Las operaciones multitenant siempre deben usar `withTenant`, que abre una
 * transacción y establece `app.tenant_id` antes de entregar el cliente. Esto
 * mantiene activas las políticas RLS y evita que un servicio olvide aplicar el
 * contexto de empresa.
 */
export class PostgreSqlRepository {
  connect(): Promise<PoolClient> {
    return acquireClient();
  }

  query<Row extends QueryResultRow = QueryResultRow>(
    statement: string,
    values: unknown[] = []
  ): Promise<QueryResult<Row>> {
    return pool.query<Row>(statement, values);
  }

  withTenant<Result>(
    tenantId: string,
    work: (client: PoolClient) => Promise<Result>,
    options?: { readOnlySnapshot?: boolean }
  ): Promise<Result> {
    return withTenant(tenantId, work, options);
  }
}

export const repository = new PostgreSqlRepository();
