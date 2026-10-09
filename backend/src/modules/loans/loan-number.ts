import type { PoolClient } from 'pg';
import { companyWideRead } from '../../core/database/company-wide-read.js';

/**
 * Número comercial de un préstamo nuevo: `PRE-AAAA-NNNNNN`.
 *
 * Es la referencia que leen las personas (listados, recibos, contratos,
 * reportes); la identidad del préstamo sigue siendo su UUID y nada se
 * relaciona por este número. Consecutivo por empresa y año, con el año de la
 * zona horaria de la empresa en el instante de la transacción —el mismo que
 * toma `loans.created_at`—, nunca la zona de la sesión de PostgreSQL.
 *
 * Se llama dentro de la transacción que inserta el préstamo, justo antes del
 * INSERT. El candado consultivo serializa empresa/año entre procesos hasta el
 * COMMIT y el UNIQUE `(tenant_id, loan_number)` sigue siendo la última
 * defensa. Un alta revertida no consume número; cancelados y rechazados
 * conservan el suyo y no se reutiliza. Mismo mecanismo que el código de
 * empleado (D-023).
 *
 * Los números históricos son aleatorios (`PRE-AAAA-` y diez caracteres
 * hexadecimales) y se conservan. Por eso el consecutivo solo reconoce de seis
 * a nueve cifras: un histórico que por azar solo tenga dígitos tiene diez y no
 * desplaza la serie.
 *
 * `at` existe para probar el cambio de año; en operación se omite.
 */
export async function nextLoanNumber(
  client: PoolClient,
  tenantId: string,
  at?: Date
): Promise<string> {
  const organization = await client.query<{ year: number }>(
    `SELECT date_part('year', timezone(timezone, COALESCE($2::timestamptz, CURRENT_TIMESTAMP)))::int AS year
       FROM organizations WHERE id = $1`,
    [tenantId, at ?? null]
  );
  const year = organization.rows[0]?.year;
  if (!Number.isInteger(year)) throw new Error('No se pudo resolver el año de la empresa.');
  const prefix = `PRE-${year}-`;
  await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',
    [`loan-number:${tenantId}:${year}`]);
  // La serie es de la empresa: el alcance de sucursal de quien crea ocultaba
  // los préstamos de otras sucursales y el siguiente número se repetía.
  const sequence = await companyWideRead(client, () => client.query<{ next: string }>(
    `SELECT (COALESCE(MAX(substring(loan_number FROM $2)::bigint), 0) + 1)::text AS next
       FROM loans WHERE tenant_id = $1 AND loan_number ~ $3`,
    [tenantId, `^${prefix}([0-9]{6,9})$`, `^${prefix}[0-9]{6,9}$`]
  ));
  const next = sequence.rows[0]?.next ?? '';
  if (!/^[1-9][0-9]{0,8}$/.test(next)) {
    throw Object.assign(new Error('Se agotó la numeración anual de préstamos.'),
      { status: 409, code: 'LOAN_NUMBER_EXHAUSTED' });
  }
  return `${prefix}${next.padStart(6, '0')}`;
}
