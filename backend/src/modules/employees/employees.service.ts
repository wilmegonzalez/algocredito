import type { RequestHandler } from 'express';
import { hasPermission } from '../../core/security/auth.middleware.js';
import { authOf } from '../../shared/http/request-helpers.js';
import { offsetOf, pageOf } from '../../shared/http/pagination.js';
import { audit } from '../../shared/utils.js';
import {
  EMPLOYEE_FIELDS,
  EMPLOYEE_JOINS,
  employeesRepository as repository,
  findEmployee,
  nextEmployeeCode,
  recordHistory
} from './employees.repository.js';
import {
  listWithSalaryVisibility,
  withSalaryVisibility
} from './employee-visibility.js';
import {
  employeeCreateSchema,
  employeeListSchema,
  employeeReactivationSchema,
  employeeSalarySchema,
  employeeTerminationSchema,
  employeeUpdateSchema
} from './employees.schemas.js';
import { uuid } from '../../shared/http/request-helpers.js';

/** Ver sueldos y datos bancarios es un permiso aparte de ver al empleado. */
const canSeeSalary = (req: Parameters<RequestHandler>[0]) =>
  hasPermission(authOf(req), 'employees.salary.view');

/** Vacío significa «sin dato», no cadena vacía: la columna admite nulos. */
const orNull = (value: string) => (value.trim() === '' ? null : value.trim());

export const getEmployees: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const query = employeeListSchema.parse(req.query);
    const response = await repository.withTenant(auth.tenantId, async (client) => {
      /*
       * Los filtros van todos en la misma consulta y todos son opcionales.
       * `contractExpiringInDays` es el que da valor real: responde «¿a quién
       * se le vence el contrato este mes?» sin traerse la plantilla entera.
       */
      const conditions = `
        employee.tenant_id = $1
        AND ($2 = '' OR concat_ws(' ',
              employee.first_name, employee.last_name,
              employee.employee_code, employee.document_number,
              employee.position, employee.department
            ) ILIKE '%' || $2 || '%')
        AND ($3 = '' OR employee.status = $3)
        AND ($4::uuid IS NULL OR employee.branch_id = $4::uuid)
        AND ($5 = '' OR employee.department ILIKE '%' || $5 || '%')
        AND (
          $6::int IS NULL
          OR (
            employee.status = 'ACTIVE'
            AND employee.contract_ends_on IS NOT NULL
            AND employee.contract_ends_on
                <= CURRENT_DATE + ($6::int || ' days')::interval
          )
        )`;
      const filters = [
        auth.tenantId,
        query.q,
        query.status,
        query.branchId || null,
        query.department,
        query.contractExpiringInDays === '' ? null : query.contractExpiringInDays
      ];
      const items = await client.query(
        `SELECT ${EMPLOYEE_FIELDS} ${EMPLOYEE_JOINS}
         WHERE ${conditions}
         ORDER BY employee.status, employee.last_name, employee.first_name,
                  employee.id
         LIMIT $7 OFFSET $8`,
        [...filters, query.limit, offsetOf(query)]
      );
      const count = await client.query(
        `SELECT COUNT(*)::int AS total ${EMPLOYEE_JOINS} WHERE ${conditions}`,
        filters
      );
      return pageOf(
        listWithSalaryVisibility(items.rows, canSeeSalary(req)),
        Number(count.rows[0].total),
        query
      );
    });
    res.json(response);
  } catch (error) {
    next(error);
  }
};

export const getEmployeeById: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const employeeId = uuid.parse(req.params.id);
    const employee = await repository.withTenant(
      auth.tenantId,
      (client) => findEmployee(client, auth.tenantId, employeeId)
    );
    if (!employee) {
      res.status(404).json({ message: 'Empleado no encontrado.' });
      return;
    }
    res.json(withSalaryVisibility(employee, canSeeSalary(req)));
  } catch (error) {
    next(error);
  }
};

export const postEmployees: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const data = employeeCreateSchema.parse(req.body);
    const created = await repository.withTenant(auth.tenantId, async (client) => {
      /*
       * El vínculo con usuario se comprueba **dentro** de la transacción y
       * contra las membresías de esta empresa: un identificador de usuario
       * válido en otra empresa no puede colarse aquí. `users` es global; la
       * pertenencia no.
       */
      if (data.userId) {
        const member = await client.query(
          `SELECT 1 FROM memberships
           WHERE tenant_id = $1 AND user_id = $2 AND is_active = true`,
          [auth.tenantId, data.userId]
        );
        if (!member.rowCount) {
          return { error: 'USER_NOT_IN_TENANT' as const };
        }
      }
      const employeeCode = await nextEmployeeCode(client, auth.tenantId);
      const result = await client.query(
        `INSERT INTO employees
           (tenant_id, employee_code, user_id, first_name, last_name,
            document_type, document_number, issuing_country, email, phone,
            address, branch_id, department, position, hired_on,
            contract_type, contract_starts_on, contract_ends_on,
            base_salary, currency, pay_frequency,
            bank_name, bank_account_type, bank_account_number, notes,
            created_by)
         VALUES ($1, $2, $3::uuid, $4, $5, $6, $7, $8, $9, $10, $11,
                 $12::uuid, $13, $14, $15::date, $16, $17::date, $18::date,
                 $19, $20, $21, $22, $23, $24, $25, $26)
         RETURNING id`,
        [
          auth.tenantId, employeeCode, orNull(data.userId),
          data.firstName, data.lastName, data.documentType,
          orNull(data.documentNumber), orNull(data.issuingCountry),
          orNull(data.email), orNull(data.phone), orNull(data.address),
          orNull(data.branchId), orNull(data.department), data.position,
          data.hiredOn, data.contractType, orNull(data.contractStartsOn),
          orNull(data.contractEndsOn), data.baseSalary, data.currency,
          data.payFrequency, orNull(data.bankName),
          orNull(data.bankAccountType), orNull(data.bankAccountNumber),
          orNull(data.notes), auth.userId
        ]
      );
      const employeeId = result.rows[0].id as string;
      // El alta abre el historial laboral: sin esta fila, la ficha nace sin
      // origen y «¿desde cuándo trabaja aquí?» no tiene respuesta trazable.
      await recordHistory(client, {
        tenantId: auth.tenantId,
        employeeId,
        changeType: 'HIRED',
        previousValue: null,
        newValue: { position: data.position, baseSalary: data.baseSalary },
        effectiveOn: data.hiredOn,
        reason: 'Alta del empleado.',
        changedBy: auth.userId
      });
      await audit(
        client, auth.tenantId, auth.userId,
        'EMPLOYEE_CREATED', 'employee', employeeId,
        { position: data.position, branchId: orNull(data.branchId) }
      );
      return { employee: await findEmployee(client, auth.tenantId, employeeId) };
    });
    if ('error' in created) {
      res.status(422).json({
        message: 'El usuario indicado no pertenece a esta empresa.'
      });
      return;
    }
    res.status(201).json(
      withSalaryVisibility(created.employee ?? {}, canSeeSalary(req))
    );
  } catch (error) {
    next(error);
  }
};

export const patchEmployee: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const employeeId = uuid.parse(req.params.id);
    const data = employeeUpdateSchema.parse(req.body);
    const updated = await repository.withTenant(auth.tenantId, async (client) => {
      const before = await findEmployee(client, auth.tenantId, employeeId);
      if (!before) return { error: 'NOT_FOUND' as const };
      if (before['status'] === 'TERMINATED') {
        return { error: 'TERMINATED' as const };
      }
      /*
       * El salario **no se toca aquí**.
       *
       * Tiene su propia ruta, su propio permiso y exige motivo y fecha de
       * efecto. Si se pudiera mover editando la ficha, un cambio de teléfono
       * y una subida de sueldo quedarían registrados igual, y el historial
       * dejaría de servir para lo único que sirve.
       */
      const result = await client.query(
        `UPDATE employees
            SET first_name = $3, last_name = $4, document_type = $5,
                document_number = $6, issuing_country = $7, email = $8,
                phone = $9, address = $10, branch_id = $11::uuid,
                department = $12, position = $13, hired_on = $14::date,
                contract_type = $15, contract_starts_on = $16::date,
                contract_ends_on = $17::date,
                bank_name = $18, bank_account_type = $19,
                bank_account_number = $20, notes = $21
          WHERE tenant_id = $1 AND id = $2
          RETURNING id`,
        [
          auth.tenantId, employeeId, data.firstName, data.lastName,
          data.documentType, orNull(data.documentNumber),
          orNull(data.issuingCountry), orNull(data.email), orNull(data.phone),
          orNull(data.address), orNull(data.branchId), orNull(data.department),
          data.position, data.hiredOn, data.contractType,
          orNull(data.contractStartsOn), orNull(data.contractEndsOn),
          orNull(data.bankName), orNull(data.bankAccountType),
          orNull(data.bankAccountNumber), orNull(data.notes)
        ]
      );
      if (!result.rowCount) return { error: 'NOT_FOUND' as const };
      // Solo se anota lo que de verdad cambió de sitio en el organigrama.
      for (const [field, changeType] of [
        ['position', 'POSITION'], ['branchId', 'BRANCH'],
        ['department', 'DEPARTMENT'], ['contractType', 'CONTRACT']
      ] as const) {
        const previous = before[field] ?? null;
        const next = field === 'branchId'
          ? orNull(data.branchId)
          : (data[field as keyof typeof data] as string | null) || null;
        if (String(previous ?? '') === String(next ?? '')) continue;
        await recordHistory(client, {
          tenantId: auth.tenantId,
          employeeId,
          changeType,
          previousValue: { [field]: previous },
          newValue: { [field]: next },
          effectiveOn: new Date().toISOString().slice(0, 10),
          reason: 'Actualización del expediente.',
          changedBy: auth.userId
        });
      }
      await audit(
        client, auth.tenantId, auth.userId,
        'EMPLOYEE_UPDATED', 'employee', employeeId,
        { position: data.position }
      );
      return { employee: await findEmployee(client, auth.tenantId, employeeId) };
    });
    if ('error' in updated && updated.error) {
      const code: string = updated.error;
      const messages: Record<string, string> = {
        NOT_FOUND: 'Empleado no encontrado.',
        TERMINATED: 'Un empleado dado de baja no se edita; primero reincorpóralo.'
      };
      res.status(code === 'NOT_FOUND' ? 404 : 409)
        .json({ message: messages[code] });
      return;
    }
    res.json(withSalaryVisibility(updated.employee ?? {}, canSeeSalary(req)));
  } catch (error) {
    next(error);
  }
};

/**
 * Cambia el salario base y lo deja anotado.
 *
 * Las nóminas ya cerradas **no se mueven**: cada renglón guarda el sueldo que
 * se usó al calcular. Esta ruta cambia el futuro, no el pasado.
 */
export const putEmployeeSalary: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const employeeId = uuid.parse(req.params.id);
    const data = employeeSalarySchema.parse(req.body);
    const result = await repository.withTenant(auth.tenantId, async (client) => {
      const before = await client.query(
        `SELECT base_salary::float AS "baseSalary", currency, status
           FROM employees WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
        [auth.tenantId, employeeId]
      );
      if (!before.rowCount) return { error: 'NOT_FOUND' as const };
      if (before.rows[0].status === 'TERMINATED') {
        return { error: 'TERMINATED' as const };
      }
      await client.query(
        `UPDATE employees SET base_salary = $3, currency = $4
          WHERE tenant_id = $1 AND id = $2`,
        [auth.tenantId, employeeId, data.baseSalary, data.currency]
      );
      await recordHistory(client, {
        tenantId: auth.tenantId,
        employeeId,
        changeType: 'SALARY',
        previousValue: {
          baseSalary: before.rows[0].baseSalary,
          currency: before.rows[0].currency
        },
        newValue: { baseSalary: data.baseSalary, currency: data.currency },
        effectiveOn: data.effectiveOn,
        reason: data.reason,
        changedBy: auth.userId
      });
      await audit(
        client, auth.tenantId, auth.userId,
        'EMPLOYEE_SALARY_CHANGED', 'employee', employeeId,
        {
          previousSalary: before.rows[0].baseSalary,
          newSalary: data.baseSalary,
          effectiveOn: data.effectiveOn,
          reason: data.reason
        }
      );
      return { employee: await findEmployee(client, auth.tenantId, employeeId) };
    });
    if ('error' in result && result.error) {
      const code: string = result.error;
      const messages: Record<string, string> = {
        NOT_FOUND: 'Empleado no encontrado.',
        TERMINATED: 'No se cambia el salario de alguien dado de baja.'
      };
      res.status(code === 'NOT_FOUND' ? 404 : 409)
        .json({ message: messages[code] });
      return;
    }
    res.json(withSalaryVisibility(result.employee ?? {}, canSeeSalary(req)));
  } catch (error) {
    next(error);
  }
};

/**
 * Baja del empleado.
 *
 * No borra nada: cambia el estado, guarda la fecha y el motivo, y lo deja en
 * el historial. Sus nóminas anteriores siguen intactas —tienen su propia
 * copia de los datos— y su expediente sigue consultable, que es lo que hace
 * falta cuando alguien reclama una liquidación dos años después.
 */
export const postEmployeeTermination: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const employeeId = uuid.parse(req.params.id);
    const data = employeeTerminationSchema.parse(req.body);
    const result = await repository.withTenant(auth.tenantId, async (client) => {
      const before = await client.query(
        `SELECT status, hired_on::text AS "hiredOn"
           FROM employees WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
        [auth.tenantId, employeeId]
      );
      if (!before.rowCount) return { error: 'NOT_FOUND' as const };
      if (before.rows[0].status === 'TERMINATED') {
        return { error: 'ALREADY' as const };
      }
      if (data.terminatedOn < String(before.rows[0].hiredOn)) {
        return { error: 'BEFORE_HIRE' as const };
      }
      /*
       * Se bloquea si queda en una nómina sin cerrar.
       *
       * Dar de baja a alguien que está dentro de un período en curso dejaría
       * ese período calculando sobre un empleado que ya no existe para el
       * resto del sistema. Primero se resuelve la nómina.
       */
      const open = await client.query(
        `SELECT COUNT(*)::int AS total
           FROM payroll_items AS item
           JOIN payroll_periods AS period
             ON period.id = item.period_id AND period.tenant_id = item.tenant_id
          WHERE item.tenant_id = $1 AND item.employee_id = $2
            AND period.status NOT IN ('CLOSED', 'CANCELED')`,
        [auth.tenantId, employeeId]
      );
      if (Number(open.rows[0].total) > 0) {
        return { error: 'OPEN_PAYROLL' as const, count: Number(open.rows[0].total) };
      }
      await client.query(
        `UPDATE employees
            SET status = 'TERMINATED', terminated_on = $3::date,
                termination_reason = $4
          WHERE tenant_id = $1 AND id = $2`,
        [auth.tenantId, employeeId, data.terminatedOn, data.reason]
      );
      await recordHistory(client, {
        tenantId: auth.tenantId,
        employeeId,
        changeType: 'TERMINATED',
        previousValue: { status: before.rows[0].status },
        newValue: { status: 'TERMINATED', terminatedOn: data.terminatedOn },
        effectiveOn: data.terminatedOn,
        reason: data.reason,
        changedBy: auth.userId
      });
      await audit(
        client, auth.tenantId, auth.userId,
        'EMPLOYEE_TERMINATED', 'employee', employeeId,
        { terminatedOn: data.terminatedOn, reason: data.reason }
      );
      return { employee: await findEmployee(client, auth.tenantId, employeeId) };
    });
    if ('error' in result && result.error) {
      const code: string = result.error;
      const messages: Record<string, string> = {
        NOT_FOUND: 'Empleado no encontrado.',
        ALREADY: 'Este empleado ya estaba dado de baja.',
        BEFORE_HIRE: 'La baja no puede ser anterior a la fecha de contratación.',
        OPEN_PAYROLL:
          'Está incluido en una nómina sin cerrar. Cierra o anula esa nómina antes de darlo de baja.'
      };
      res.status(code === 'NOT_FOUND' ? 404 : 409)
        .json({ message: messages[code], code });
      return;
    }
    res.json(withSalaryVisibility(result.employee ?? {}, canSeeSalary(req)));
  } catch (error) {
    next(error);
  }
};

/** Reincorporación: vuelve a activo y queda anotado por qué. */
export const postEmployeeReactivation: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const employeeId = uuid.parse(req.params.id);
    const data = employeeReactivationSchema.parse(req.body);
    const result = await repository.withTenant(auth.tenantId, async (client) => {
      const before = await client.query(
        `SELECT status FROM employees
          WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
        [auth.tenantId, employeeId]
      );
      if (!before.rowCount) return { error: 'NOT_FOUND' as const };
      if (before.rows[0].status === 'ACTIVE') return { error: 'ALREADY' as const };
      await client.query(
        `UPDATE employees
            SET status = 'ACTIVE', terminated_on = NULL, termination_reason = NULL
          WHERE tenant_id = $1 AND id = $2`,
        [auth.tenantId, employeeId]
      );
      await recordHistory(client, {
        tenantId: auth.tenantId,
        employeeId,
        changeType: 'REHIRED',
        previousValue: { status: before.rows[0].status },
        newValue: { status: 'ACTIVE' },
        effectiveOn: new Date().toISOString().slice(0, 10),
        reason: data.reason,
        changedBy: auth.userId
      });
      await audit(
        client, auth.tenantId, auth.userId,
        'EMPLOYEE_REACTIVATED', 'employee', employeeId, { reason: data.reason }
      );
      return { employee: await findEmployee(client, auth.tenantId, employeeId) };
    });
    if ('error' in result && result.error) {
      const code: string = result.error;
      const messages: Record<string, string> = {
        NOT_FOUND: 'Empleado no encontrado.',
        ALREADY: 'Este empleado ya está activo.'
      };
      res.status(code === 'NOT_FOUND' ? 404 : 409).json({ message: messages[code] });
      return;
    }
    res.json(withSalaryVisibility(result.employee ?? {}, canSeeSalary(req)));
  } catch (error) {
    next(error);
  }
};

/** Historial laboral: qué cambió, cuándo, por qué y quién lo hizo. */
export const getEmployeeHistory: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const employeeId = uuid.parse(req.params.id);
    const salaryVisible = canSeeSalary(req);
    const history = await repository.withTenant(auth.tenantId, async (client) => {
      const result = await client.query(
        `SELECT history.id, history.change_type AS "changeType",
                history.previous_value AS "previousValue",
                history.new_value AS "newValue",
                history.effective_on::text AS "effectiveOn",
                history.reason, history.created_at AS "createdAt",
                actor.name AS "changedByName"
           FROM employee_history AS history
           JOIN users AS actor ON actor.id = history.changed_by
          WHERE history.tenant_id = $1 AND history.employee_id = $2
          ORDER BY history.effective_on DESC, history.created_at DESC`,
        [auth.tenantId, employeeId]
      );
      return result.rows;
    });
    /*
     * Los cambios de sueldo llevan importes dentro del historial. Quien no
     * puede ver el salario tampoco puede verlo aquí: se conserva la entrada
     * —sí puede saber que hubo un cambio y por qué— sin los números.
     */
    res.json(history.map((entry: Record<string, unknown>) => (
      salaryVisible || entry['changeType'] !== 'SALARY'
        ? entry
        : { ...entry, previousValue: null, newValue: null, salaryHidden: true }
    )));
  } catch (error) {
    next(error);
  }
};
