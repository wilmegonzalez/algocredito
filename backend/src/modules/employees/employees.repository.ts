import { allocateCommercialNumber } from '../numbering/numbering.engine.js';
import type { PoolClient } from 'pg';
import { repository } from '../../core/database/repository.js';

export const employeesRepository = repository;

/** Commercial employee reference, in the existing creation transaction. */
export async function nextEmployeeCode(client: PoolClient, tenantId: string): Promise<string> {
  const org = await client.query<{ date: string }>("SELECT to_char(timezone(timezone, CURRENT_TIMESTAMP), 'YYYY-MM-DD') AS date FROM organizations WHERE id=$1", [tenantId]);
  if (!org.rows[0]) throw new Error('Empresa no encontrada.');
  try { return await allocateCommercialNumber(client, tenantId, 'EMPLOYEES', org.rows[0].date); }
  catch (error) {
    if ((error as { code?: string }).code === 'NUMBERING_EXHAUSTED') Object.assign(error as Error, { code: 'EMPLOYEE_CODE_EXHAUSTED' });
    throw error;
  }
}

export const EMPLOYEE_FIELDS = `
  employee.id,
  employee.employee_code AS "employeeCode",
  employee.user_id AS "userId",
  account.name AS "userName",
  employee.first_name AS "firstName",
  employee.last_name AS "lastName",
  btrim(employee.first_name || ' ' || employee.last_name) AS "fullName",
  employee.document_type AS "documentType",
  employee.document_number AS "documentNumber",
  employee.issuing_country AS "issuingCountry",
  employee.email, employee.phone, employee.address,
  employee.branch_id AS "branchId",
  branch.name AS "branchName",
  employee.department, employee.position,
  employee.hired_on::text AS "hiredOn",
  employee.status,
  employee.terminated_on::text AS "terminatedOn",
  employee.termination_reason AS "terminationReason",
  employee.contract_type AS "contractType",
  employee.contract_starts_on::text AS "contractStartsOn",
  employee.contract_ends_on::text AS "contractEndsOn",
  employee.base_salary::float AS "baseSalary",
  employee.currency,
  employee.pay_frequency AS "payFrequency",
  employee.bank_name AS "bankName",
  employee.bank_account_type AS "bankAccountType",
  employee.bank_account_number AS "bankAccountNumber",
  employee.notes,
  employee.created_at AS "createdAt",
  /*
   * Días que faltan para que venza el contrato, contados por la base.
   *
   * Se calcula aquí y no en el navegador porque la fecha del dispositivo no
   * es autoridad: un teléfono con el reloj corrido diría que un contrato
   * vigente ya venció. Nulo cuando no hay fecha o la persona ya no está
   * activa, que no es un aviso pendiente sino la ausencia de aviso.
   */
  CASE
    WHEN employee.contract_ends_on IS NULL OR employee.status <> 'ACTIVE'
      THEN NULL
    ELSE (employee.contract_ends_on - CURRENT_DATE)::int
  END AS "contractDaysRemaining"`;

export const EMPLOYEE_JOINS = `
  FROM employees AS employee
  LEFT JOIN users AS account ON account.id = employee.user_id
  LEFT JOIN branches AS branch
    ON branch.id = employee.branch_id AND branch.tenant_id = employee.tenant_id`;

export interface EmployeeHistoryInput {
  tenantId: string;
  employeeId: string;
  changeType: string;
  previousValue: unknown;
  newValue: unknown;
  effectiveOn: string;
  reason: string;
  changedBy: string;
}

/**
 * Anota un cambio en el historial laboral.
 *
 * Va siempre dentro de la misma transacción que el cambio que describe. Si
 * el historial se escribiera aparte, un fallo a mitad dejaría un sueldo
 * nuevo sin ninguna explicación de por qué cambió.
 */
export async function recordHistory(
  client: PoolClient,
  input: EmployeeHistoryInput
): Promise<void> {
  await client.query(
    `INSERT INTO employee_history
       (tenant_id, employee_id, change_type, previous_value, new_value,
        effective_on, reason, changed_by)
     VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, $6::date, $7, $8)`,
    [
      input.tenantId,
      input.employeeId,
      input.changeType,
      input.previousValue === null ? null : JSON.stringify(input.previousValue),
      JSON.stringify(input.newValue),
      input.effectiveOn,
      input.reason,
      input.changedBy
    ]
  );
}

/** La ficha completa, sin recortar: el recorte por permiso va en el servicio. */
export async function findEmployee(
  client: PoolClient,
  tenantId: string,
  employeeId: string
): Promise<Record<string, unknown> | null> {
  const result = await client.query(
    `SELECT ${EMPLOYEE_FIELDS} ${EMPLOYEE_JOINS}
     WHERE employee.tenant_id = $1 AND employee.id = $2`,
    [tenantId, employeeId]
  );
  return result.rows[0] ?? null;
}
