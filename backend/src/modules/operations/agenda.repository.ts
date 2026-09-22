import type { PoolClient } from 'pg';
import { LIVE_LOAN_STATUSES_SQL } from '../../shared/loan-status.js';

export type AgendaRange = {
  tenantId: string;
  branchId: string | null;
  allowedBranchIds: string[];
  userId: string;
  startDate: string;
  endDate: string;
  pending: boolean;
  mine: boolean;
  limit: number;
};

const TASK_FIELDS = `
  task.id, 'TASK' AS source, task.task_type AS "eventType",
  task.title, task.description AS detail, task.status, task.priority,
  task.scheduled_for AS "startsAt",
  (task.scheduled_for AT TIME ZONE organization.timezone)::date::text AS "localDate",
  task.client_id AS "clientId",
  CASE WHEN customer.id IS NULL THEN NULL
       ELSE btrim(customer.first_name || ' ' || customer.last_name) END AS "clientName",
  task.loan_id AS "loanId", loan.loan_number AS "loanNumber",
  task.application_id AS "applicationId",
  task.employee_id AS "employeeId",
  CASE WHEN employee.id IS NULL THEN NULL
       ELSE btrim(employee.first_name || ' ' || employee.last_name) END AS "employeeName",
  task.assigned_to_user_id AS "assignedToUserId", assignee.name AS "assignedToName",
  task.created_by AS "createdBy",
  task.branch_id AS "branchId", branch.name AS "branchName",
  NULL::float AS amount, NULL::varchar AS currency,
  true AS editable, (task.status = 'PENDING') AS completable,
  CASE WHEN task.loan_id IS NOT NULL THEN '/prestamos/' || task.loan_id
       WHEN task.client_id IS NOT NULL THEN '/clientes/' || task.client_id
       ELSE '/agenda/tareas/' || task.id END AS route`;

const TASK_JOINS = `
  FROM agenda_tasks task
  JOIN organizations organization ON organization.id = task.tenant_id
  LEFT JOIN clients customer ON customer.tenant_id = task.tenant_id AND customer.id = task.client_id
  LEFT JOIN loans loan ON loan.tenant_id = task.tenant_id AND loan.id = task.loan_id
  LEFT JOIN employees employee ON employee.tenant_id = task.tenant_id AND employee.id = task.employee_id
  LEFT JOIN users assignee ON assignee.id = task.assigned_to_user_id
  LEFT JOIN branches branch ON branch.tenant_id = task.tenant_id AND branch.id = task.branch_id`;

function params(scope: AgendaRange): unknown[] {
  return [scope.tenantId, scope.branchId, scope.allowedBranchIds, scope.userId,
    scope.startDate, scope.endDate, scope.pending, scope.mine, scope.limit];
}

const BRANCH_SCOPE = `
  AND ($2::uuid IS NULL OR %ALIAS%.servicing_branch_id = $2::uuid)
  AND (cardinality($3::uuid[]) = 0 OR %ALIAS%.servicing_branch_id = ANY($3::uuid[]))`;

export async function tasks(client: PoolClient, scope: AgendaRange) {
  const result = await client.query(
    `SELECT ${TASK_FIELDS} ${TASK_JOINS}
     WHERE task.tenant_id = $1
       AND ($2::uuid IS NULL OR task.branch_id = $2)
       AND (cardinality($3::uuid[]) = 0 OR task.branch_id = ANY($3::uuid[]))
       AND ($8::boolean = false OR task.assigned_to_user_id = $4)
       AND (($7::boolean AND task.status = 'PENDING') OR
            (NOT $7::boolean AND
             (task.scheduled_for AT TIME ZONE organization.timezone)::date
               BETWEEN $5::date AND $6::date))
     ORDER BY task.scheduled_for
     LIMIT $9`, params(scope)
  );
  return result.rows;
}

export async function installments(client: PoolClient, scope: AgendaRange) {
  const loanScope = BRANCH_SCOPE.replaceAll('%ALIAS%', 'loan');
  const result = await client.query(
    `SELECT installment.id, 'INSTALLMENT' AS source,
            CASE WHEN installment.due_date < $5::date THEN 'OVERDUE_INSTALLMENT'
                 ELSE 'UPCOMING_INSTALLMENT' END AS "eventType",
            'Cuota #' || installment.installment_number AS title,
            btrim(customer.first_name || ' ' || customer.last_name) AS detail,
            CASE WHEN installment.due_date < $5::date THEN 'OVERDUE' ELSE installment.status::text END AS status,
            CASE WHEN installment.due_date < $5::date THEN 'CRITICAL' ELSE 'NORMAL' END AS priority,
            installment.due_date::text AS "localDate", NULL::timestamptz AS "startsAt",
            customer.id AS "clientId",
            btrim(customer.first_name || ' ' || customer.last_name) AS "clientName",
            loan.id AS "loanId", loan.loan_number AS "loanNumber",
            NULL::uuid AS "applicationId", NULL::uuid AS "employeeId",
            NULL::text AS "employeeName", loan.assigned_to AS "assignedToUserId",
            assignee.name AS "assignedToName", loan.servicing_branch_id AS "branchId",
            branch.name AS "branchName",
            (installment.total_amount - installment.paid_amount)::float AS amount,
            loan.currency, false AS editable, false AS completable,
            '/prestamos/' || loan.id AS route
     FROM installments installment
     JOIN loans loan ON loan.tenant_id = installment.tenant_id AND loan.id = installment.loan_id
     JOIN clients customer ON customer.tenant_id = loan.tenant_id AND customer.id = loan.client_id
     LEFT JOIN users assignee ON assignee.id = loan.assigned_to
     LEFT JOIN branches branch ON branch.tenant_id = loan.tenant_id AND branch.id = loan.servicing_branch_id
     WHERE installment.tenant_id = $1
       AND installment.is_active = true AND installment.status <> 'PAID'
       AND installment.total_amount > installment.paid_amount
       AND loan.status IN (${LIVE_LOAN_STATUSES_SQL})${loanScope}
       AND ($8::boolean = false OR loan.assigned_to = $4)
       AND (($7::boolean AND installment.due_date <= $6::date) OR
            (NOT $7::boolean AND installment.due_date BETWEEN $5::date AND $6::date))
     ORDER BY installment.due_date LIMIT $9`, params(scope)
  );
  return result.rows;
}

export async function promises(client: PoolClient, scope: AgendaRange) {
  const loanScope = BRANCH_SCOPE.replaceAll('%ALIAS%', 'loan');
  const result = await client.query(
    `SELECT promise.id, 'PROMISE' AS source, 'PAYMENT_PROMISE' AS "eventType",
            'Promesa de pago' AS title,
            btrim(customer.first_name || ' ' || customer.last_name) AS detail,
            CASE WHEN promise.promised_date < $5::date THEN 'BROKEN' ELSE promise.status END AS status,
            CASE WHEN promise.promised_date < $5::date THEN 'CRITICAL' ELSE 'HIGH' END AS priority,
            promise.promised_date::text AS "localDate", NULL::timestamptz AS "startsAt",
            customer.id AS "clientId", btrim(customer.first_name || ' ' || customer.last_name) AS "clientName",
            loan.id AS "loanId", loan.loan_number AS "loanNumber",
            NULL::uuid AS "applicationId", NULL::uuid AS "employeeId", NULL::text AS "employeeName",
            loan.assigned_to AS "assignedToUserId", assignee.name AS "assignedToName",
            loan.servicing_branch_id AS "branchId", branch.name AS "branchName",
            promise.promised_amount::float AS amount, loan.currency,
            false AS editable, false AS completable, '/prestamos/' || loan.id AS route
     FROM payment_promises promise
     JOIN loans loan ON loan.tenant_id = promise.tenant_id AND loan.id = promise.loan_id
     JOIN clients customer ON customer.tenant_id = promise.tenant_id AND customer.id = promise.client_id
     LEFT JOIN users assignee ON assignee.id = loan.assigned_to
     LEFT JOIN branches branch ON branch.tenant_id = loan.tenant_id AND branch.id = loan.servicing_branch_id
     WHERE promise.tenant_id = $1 AND promise.status = 'OPEN'
       AND loan.status IN (${LIVE_LOAN_STATUSES_SQL})${loanScope}
       AND ($8::boolean = false OR loan.assigned_to = $4)
       AND (($7::boolean AND promise.promised_date <= $6::date) OR
            (NOT $7::boolean AND promise.promised_date BETWEEN $5::date AND $6::date))
     ORDER BY promise.promised_date LIMIT $9`, params(scope)
  );
  return result.rows;
}

export async function collectionEvents(client: PoolClient, scope: AgendaRange) {
  const loanScope = BRANCH_SCOPE.replaceAll('%ALIAS%', 'loan');
  const result = await client.query(
    `SELECT action.id, 'COLLECTION_ACTION' AS source,
            CASE WHEN action.next_follow_up_date IS NOT NULL THEN 'FOLLOW_UP' ELSE action.action_type END AS "eventType",
            CASE action.action_type WHEN 'CALL' THEN 'Llamada' WHEN 'VISIT' THEN 'Visita'
                 ELSE 'Gestión de cobranza' END AS title,
            COALESCE(action.notes, action.outcome) AS detail,
            CASE WHEN action.next_follow_up_date IS NULL THEN 'COMPLETED' ELSE 'PENDING' END AS status,
            'NORMAL' AS priority,
            COALESCE(action.next_follow_up_date, action.operational_date)::text AS "localDate",
            action.occurred_at AS "startsAt",
            customer.id AS "clientId", btrim(customer.first_name || ' ' || customer.last_name) AS "clientName",
            loan.id AS "loanId", loan.loan_number AS "loanNumber",
            NULL::uuid AS "applicationId", NULL::uuid AS "employeeId", NULL::text AS "employeeName",
            loan.assigned_to AS "assignedToUserId", assignee.name AS "assignedToName",
            loan.servicing_branch_id AS "branchId", branch.name AS "branchName",
            NULL::float AS amount, loan.currency, false AS editable, false AS completable,
            '/prestamos/' || loan.id AS route
     FROM collection_actions action
     JOIN loans loan ON loan.tenant_id = action.tenant_id AND loan.id = action.loan_id
     JOIN clients customer ON customer.tenant_id = action.tenant_id AND customer.id = action.client_id
     LEFT JOIN users assignee ON assignee.id = loan.assigned_to
     LEFT JOIN branches branch ON branch.tenant_id = loan.tenant_id AND branch.id = loan.servicing_branch_id
     WHERE action.tenant_id = $1${loanScope}
       AND ($8::boolean = false OR loan.assigned_to = $4)
       AND (($7::boolean AND action.next_follow_up_date IS NOT NULL AND action.next_follow_up_date <= $6::date)
         OR (NOT $7::boolean AND COALESCE(action.next_follow_up_date, action.operational_date) BETWEEN $5::date AND $6::date))
     ORDER BY COALESCE(action.next_follow_up_date, action.operational_date) LIMIT $9`, params(scope)
  );
  return result.rows;
}

export async function pendingApplications(client: PoolClient, scope: AgendaRange) {
  const loanScope = BRANCH_SCOPE.replaceAll('%ALIAS%', 'loan');
  const result = await client.query(
    `SELECT loan.id, 'LOAN_APPLICATION' AS source, 'PENDING_APPLICATION' AS "eventType",
            'Solicitud pendiente' AS title,
            btrim(customer.first_name || ' ' || customer.last_name) AS detail,
            loan.status::text AS status, 'HIGH' AS priority,
            loan.created_at::date::text AS "localDate", loan.created_at AS "startsAt",
            customer.id AS "clientId", btrim(customer.first_name || ' ' || customer.last_name) AS "clientName",
            loan.id AS "loanId", loan.loan_number AS "loanNumber", loan.id AS "applicationId",
            NULL::uuid AS "employeeId", NULL::text AS "employeeName",
            loan.assigned_to AS "assignedToUserId", assignee.name AS "assignedToName",
            loan.servicing_branch_id AS "branchId", branch.name AS "branchName",
            loan.principal::float AS amount, loan.currency,
            false AS editable, false AS completable, '/prestamos/' || loan.id AS route
     FROM loans loan
     JOIN clients customer ON customer.tenant_id = loan.tenant_id AND customer.id = loan.client_id
     LEFT JOIN users assignee ON assignee.id = loan.assigned_to
     LEFT JOIN branches branch ON branch.tenant_id = loan.tenant_id AND branch.id = loan.servicing_branch_id
     WHERE loan.tenant_id = $1 AND loan.status = 'PENDING_APPROVAL'${loanScope}
       AND ($8::boolean = false OR loan.assigned_to = $4)
       AND (($7::boolean) OR loan.created_at::date BETWEEN $5::date AND $6::date)
     ORDER BY loan.created_at LIMIT $9`, params(scope)
  );
  return result.rows;
}

export async function taskById(
  client: PoolClient,
  tenantId: string,
  taskId: string,
  lock = false
) {
  const result = await client.query(
    `SELECT ${TASK_FIELDS} ${TASK_JOINS} WHERE task.tenant_id = $1 AND task.id = $2
     ${lock ? 'FOR UPDATE OF task' : ''}`,
    [tenantId, taskId]
  );
  return result.rows[0] ?? null;
}

export async function createTask(client: PoolClient, input: Record<string, unknown>) {
  const result = await client.query<{ id: string }>(
    `INSERT INTO agenda_tasks
      (tenant_id, title, description, task_type, priority, scheduled_for,
       client_id, loan_id, application_id, employee_id, assigned_to_user_id,
       branch_id, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
     RETURNING id`,
    [input.tenantId, input.title, input.description, input.taskType, input.priority,
      input.scheduledFor, input.clientId, input.loanId, input.applicationId,
      input.employeeId, input.assignedToUserId, input.branchId, input.createdBy]
  );
  return result.rows[0]!.id;
}

export async function updateTask(client: PoolClient, tenantId: string, taskId: string, data: Record<string, unknown>) {
  const columns: Record<string, string> = {
    title: 'title', description: 'description', taskType: 'task_type', priority: 'priority',
    scheduledFor: 'scheduled_for', clientId: 'client_id', loanId: 'loan_id',
    applicationId: 'application_id', employeeId: 'employee_id',
    assignedToUserId: 'assigned_to_user_id', branchId: 'branch_id'
  };
  const entries = Object.entries(data).filter(([key]) => columns[key]);
  const values = entries.map(([, value]) => value);
  const sets = entries.map(([key], index) => `${columns[key]} = $${index + 3}`);
  if (!sets.length) return taskById(client, tenantId, taskId);
  await client.query(
    `UPDATE agenda_tasks SET ${sets.join(', ')}
     WHERE tenant_id = $1 AND id = $2 AND status = 'PENDING'`,
    [tenantId, taskId, ...values]
  );
  return taskById(client, tenantId, taskId);
}

export async function completeTask(client: PoolClient, tenantId: string, taskId: string, actorId: string) {
  await client.query(
    `UPDATE agenda_tasks SET status = 'COMPLETED', completed_by = $3,
            completed_at = CURRENT_TIMESTAMP
     WHERE tenant_id = $1 AND id = $2 AND status = 'PENDING'`,
    [tenantId, taskId, actorId]
  );
  return taskById(client, tenantId, taskId);
}

export async function assignees(client: PoolClient, tenantId: string) {
  const result = await client.query(
    `SELECT membership.user_id AS "userId", account.name AS "userName",
            employee.id AS "employeeId",
            CASE WHEN employee.id IS NULL THEN NULL
                 ELSE btrim(employee.first_name || ' ' || employee.last_name) END AS "employeeName"
     FROM memberships membership
     JOIN users account ON account.id = membership.user_id
     LEFT JOIN employees employee ON employee.tenant_id = membership.tenant_id
       AND employee.user_id = membership.user_id AND employee.status = 'ACTIVE'
     WHERE membership.tenant_id = $1 AND membership.status = 'ACTIVE'
     ORDER BY account.name`, [tenantId]
  );
  return result.rows;
}
