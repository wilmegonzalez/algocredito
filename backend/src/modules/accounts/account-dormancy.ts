/**
 * Inactividad de cuentas (2026-11-09, decisión del propietario).
 *
 * Una cuenta ACTIVA cuyo producto tiene «días de inactividad» queda inactiva cuando pasan esos días sin actividad del
 * titular. Solo marca y avisa: no bloquea operaciones ni cambia saldos, intereses ni asientos. Sale sola con la
 * siguiente operación del titular, que ya queda auditada por su propio flujo.
 *
 * Actividad del titular: depósitos, retiros, transferencias que inicia o recibe y pagos de préstamo que autoriza en
 * persona. No cuentan los intereses acreditados, los débitos automáticos ni las correcciones (movimientos con
 * `reversal_of`): no los inicia el titular. Sin actividad, cuenta desde la activación. Fechas en la zona de la empresa.
 *
 * Se calcula al leer, sin columnas ni migración: la autoridad sigue siendo el subledger inmutable (162). Este archivo
 * no importa nada para que Cuentas y Notificaciones compartan exactamente la misma regla.
 */
export const ACCOUNT_DORMANCY_NOTICE_DAYS = 30;

export const CUSTOMER_ACTIVITY_MOVEMENT_TYPES = [
  'CASH_DEPOSIT', 'CASH_WITHDRAWAL', 'TRANSFER_IN', 'TRANSFER_OUT', 'LOAN_PAYMENT', 'LOAN_PRINCIPAL_PAYMENT',
  // 189: depósitos por transferencia bancaria o cheque, como la transferencia interna recibida.
  'BANK_TRANSFER_IN', 'CHECK_DEPOSIT'
] as const;

export const ACCOUNT_ACTIVITY_STATES = ['NOT_APPLICABLE', 'ACTIVE', 'APPROACHING', 'DORMANT'] as const;
export type AccountActivityState = typeof ACCOUNT_ACTIVITY_STATES[number];

const ACTIVITY_TYPES_SQL = CUSTOMER_ACTIVITY_MOVEMENT_TYPES.map((type) => `'${type}'`).join(',');

/**
 * `LEFT JOIN LATERAL` con `last_activity_on`, `dormant_on` y `state` para la cuenta `account` y su versión de producto
 * `version`. `dormant_on` es el primer día en que la cuenta se considera inactiva.
 */
export const accountActivityJoinSql = (account: string, version: string, alias = 'activity') => `LEFT JOIN LATERAL (
    SELECT dormancy_base.last_on AS last_activity_on,
           CASE WHEN ${account}.status = 'ACTIVE' AND ${version}.dormancy_days IS NOT NULL AND dormancy_base.last_on IS NOT NULL
             THEN dormancy_base.last_on + ${version}.dormancy_days END AS dormant_on,
           CASE
             WHEN ${account}.status <> 'ACTIVE' OR ${version}.dormancy_days IS NULL OR dormancy_base.last_on IS NULL THEN 'NOT_APPLICABLE'
             WHEN dormancy_base.today >= dormancy_base.last_on + ${version}.dormancy_days THEN 'DORMANT'
             WHEN dormancy_base.today >= dormancy_base.last_on + ${version}.dormancy_days - ${ACCOUNT_DORMANCY_NOTICE_DAYS} THEN 'APPROACHING'
             ELSE 'ACTIVE'
           END AS state
      FROM (
        SELECT (CURRENT_TIMESTAMP AT TIME ZONE dormancy_org.timezone)::date AS today,
               CASE WHEN ${account}.activated_at IS NULL THEN NULL ELSE GREATEST(
                 (${account}.activated_at AT TIME ZONE dormancy_org.timezone)::date,
                 (SELECT max(dormancy_movement.operational_date)
                    FROM customer_account_movements dormancy_movement
                   WHERE dormancy_movement.tenant_id = ${account}.tenant_id
                     AND dormancy_movement.account_id = ${account}.id
                     AND dormancy_movement.reversal_of IS NULL
                     AND dormancy_movement.movement_type IN (${ACTIVITY_TYPES_SQL})
                     AND NOT EXISTS (
                       SELECT 1 FROM customer_account_loan_payments dormancy_debit
                        WHERE dormancy_movement.source_type = 'payment'
                          AND dormancy_debit.tenant_id = dormancy_movement.tenant_id
                          AND dormancy_debit.payment_id = dormancy_movement.source_id
                          AND dormancy_debit.origin = 'AUTO_DEBIT'))) END AS last_on
          FROM organizations dormancy_org WHERE dormancy_org.id = ${account}.tenant_id
      ) dormancy_base
  ) ${alias} ON true`;
