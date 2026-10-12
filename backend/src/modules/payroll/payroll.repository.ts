import type { PoolClient } from 'pg';
import { repository } from '../../core/database/repository.js';
import type { PayrollConcept } from './payroll-calculation.js';

export const payrollRepository = repository;

/**
 * Referencia legible por empresa y mes del período (NOM-AAAAMM-01).
 * La reserva ocurre dentro de la transacción de creación; los períodos
 * anulados siguen contando para no reutilizar referencias ya comunicadas.
 */
export async function nextPayrollPeriodCode(
  client: PoolClient,
  tenantId: string,
  startsOn: string
): Promise<string> {
  const date = /^(\d{4})-(\d{2})-\d{2}$/.exec(startsOn);
  if (!date) throw new Error('No se pudo resolver el mes del período de nómina.');
  const year = date[1] as string;
  const month = date[2] as string;
  const prefix = `NOM-${year}${month}-`;
  await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
    `payroll-period-code:${tenantId}:${year}-${month}`
  ]);
  const sequence = await client.query<{ next: string }>(
    `SELECT (COALESCE(MAX(substring(code FROM $2)::bigint), 0) + 1)::text AS next
       FROM payroll_periods
      WHERE tenant_id = $1 AND code ~ $3`,
    [tenantId, `^${prefix}([0-9]{2,9})$`, `^${prefix}[0-9]{2,9}$`]
  );
  const next = sequence.rows[0]?.next ?? '';
  if (!/^[1-9][0-9]{0,8}$/.test(next)) {
    throw Object.assign(new Error('Se agotó la numeración mensual de nómina.'),
      { status: 409, code: 'PAYROLL_PERIOD_CODE_EXHAUSTED' });
  }
  return `${prefix}${next.padStart(2, '0')}`;
}

export const PERIOD_FIELDS = `
  period.id, period.code, period.name,
  period.branch_id AS "branchId", branch.name AS "branchName",
  period.starts_on::text AS "startsOn",
  period.ends_on::text AS "endsOn",
  period.pay_date::text AS "payDate",
  period.pay_frequency AS "payFrequency",
  period.currency, period.status,
  period.employee_count AS "employeeCount",
  period.total_gross::float AS "totalGross",
  period.total_deductions::float AS "totalDeductions",
  period.total_net::float AS "totalNet",
  period.calculated_at AS "calculatedAt",
  period.reviewed_at AS "reviewedAt",
  period.approved_at AS "approvedAt",
  period.closed_at AS "closedAt",
  period.canceled_at AS "canceledAt",
  period.cancel_reason AS "cancelReason",
  period.notes,
  period.created_at AS "createdAt",
  creator.name AS "createdByName",
  approver.name AS "approvedByName",
  closer.name AS "closedByName"`;

export const PERIOD_JOINS = `
  FROM payroll_periods AS period
  LEFT JOIN branches AS branch
    ON branch.id = period.branch_id AND branch.tenant_id = period.tenant_id
  JOIN users AS creator ON creator.id = period.created_by
  LEFT JOIN users AS approver ON approver.id = period.approved_by
  LEFT JOIN users AS closer ON closer.id = period.closed_by`;

export async function findPeriod(
  client: PoolClient,
  tenantId: string,
  periodId: string,
  lock = false
): Promise<Record<string, unknown> | null> {
  if (lock) {
    /*
     * El bloqueo se toma sobre la fila desnuda, sin las uniones.
     *
     * `FOR UPDATE` no admite el lado nulo de un `LEFT JOIN`, y aunque lo
     * admitiera bloquearía también sucursales y usuarios, que no es lo que
     * se está protegiendo: lo que no puede cambiar bajo los pies es el
     * estado del período.
     */
    await client.query(
      'SELECT 1 FROM payroll_periods WHERE tenant_id = $1 AND id = $2 FOR UPDATE',
      [tenantId, periodId]
    );
  }
  const result = await client.query(
    `SELECT ${PERIOD_FIELDS} ${PERIOD_JOINS}
      WHERE period.tenant_id = $1 AND period.id = $2`,
    [tenantId, periodId]
  );
  return result.rows[0] ?? null;
}

/** Conceptos activos que se aplican por omisión al calcular. */
export async function defaultConcepts(
  client: PoolClient,
  tenantId: string
): Promise<PayrollConcept[]> {
  const result = await client.query(
    `SELECT id, code, name AS label, kind, calculation,
            value::text AS value, cap_amount::text AS "capAmount",
            base_cap_amount::text AS "baseCapAmount",
            base_exclude_codes AS "baseExcludeCodes",
            base_include_earning_codes AS "baseIncludeEarningCodes",
            brackets, bracket_period AS "bracketPeriod",
            sort_order AS "sortOrder"
       FROM payroll_concepts
      WHERE tenant_id = $1 AND is_active = true AND applies_by_default = true
      ORDER BY sort_order, code`,
    [tenantId]
  );
  return result.rows as PayrollConcept[];
}

/**
 * Empleados que entran en un período.
 *
 * Solo activos, y solo los que ya estaban contratados al terminar el período:
 * incluir a quien entró después inventaría un sueldo que nadie devengó.
 */
export async function payrollEmployees(
  client: PoolClient,
  input: {
    tenantId: string;
    branchId: string | null;
    endsOn: string;
    currency: string;
    employeeIds: string[];
  }
): Promise<Array<Record<string, unknown>>> {
  const result = await client.query(
    `SELECT employee.id, employee.employee_code AS "employeeCode",
            btrim(employee.first_name || ' ' || employee.last_name) AS "fullName",
            employee.position, employee.department,
            employee.branch_id AS "branchId",
            employee.base_salary::text AS "baseSalary",
            employee.currency,
            employee.pay_frequency AS "payFrequency",
            employee.bank_name AS "bankName",
            employee.bank_account_number AS "bankAccountNumber"
       FROM employees AS employee
      WHERE employee.tenant_id = $1
        AND employee.status = 'ACTIVE'
        AND employee.hired_on <= $2::date
        AND employee.currency = $3
        AND ($4::uuid IS NULL OR employee.branch_id = $4::uuid)
        AND (
          cardinality($5::uuid[]) = 0
          OR employee.id = ANY($5::uuid[])
        )
      ORDER BY employee.last_name, employee.first_name, employee.id`,
    [
      input.tenantId, input.endsOn, input.currency,
      input.branchId, input.employeeIds
    ]
  );
  return result.rows;
}

/** Adelantos con saldo vivo de los empleados indicados. */
export async function pendingAdvances(
  client: PoolClient,
  tenantId: string,
  employeeIds: string[]
): Promise<Array<Record<string, unknown>>> {
  if (!employeeIds.length) return [];
  const result = await client.query(
    `SELECT id, employee_id AS "employeeId",
            installment_amount::text AS "installmentAmount",
            outstanding::text AS outstanding,
            granted_on::text AS "grantedOn"
       FROM employee_advances
      WHERE tenant_id = $1
        AND employee_id = ANY($2::uuid[])
        AND status = 'ACTIVE'
        AND outstanding > 0
      ORDER BY granted_on, id`,
    [tenantId, employeeIds]
  );
  return result.rows;
}
