import type { RequestHandler } from 'express';
import type { PoolClient } from 'pg';
import { authOf, uuid } from '../../shared/http/request-helpers.js';
import {
  offsetOf,
  pageOf,
  paginationQuerySchema,
  type PaginationQuery
} from '../../shared/http/pagination.js';
import { audit } from '../../shared/utils.js';
import { minorToMoneyText, moneyToMinor } from '../../shared/money.js';
import { createPayslipPdf } from './payroll-export.service.js';
import {
  recordAllocatedAccountingEvent,
  reverseAccountingEvent
} from '../accounting/accounting-ledger.service.js';
import { operationalDate as tenantOperationalDate } from '../cash/cash.repository.js';
import { PAYROLL_PRESETS } from './payroll-presets.js';
import { createDetailedReportXlsx } from '../reports/report-export.service.js';
import {
  PERIOD_FIELDS,
  PERIOD_JOINS,
  defaultConcepts,
  findPeriod,
  nextPayrollPeriodCode,
  payrollEmployees,
  payrollRepository as repository,
  pendingAdvances
} from './payroll.repository.js';
import {
  calculatePayrollItem,
  periodsPerYear,
  salaryForPeriodMinor,
  type AdvanceDeduction,
  type ManualLine,
  type PayFrequency
} from './payroll-calculation.js';
import {
  allowedActions,
  canTransition,
  nextStatus,
  transitionRefusal,
  type PayrollAction,
  type PayrollStatus
} from './payroll-transitions.js';
import {
  employeeAdvanceSchema,
  payrollCalculationSchema,
  payrollCancellationSchema,
  payrollConceptSchema,
  payrollDecisionSchema,
  payrollListSchema,
  payrollPresetSchema,
  payrollPeriodSchema
} from './payroll.schemas.js';

const orNull = (value: string) => (value.trim() === '' ? null : value.trim());

/**
 * El devengo contable de una nómina aprobada (121).
 *
 * Aprobar es el momento en que la obligación existe: el gasto bruto contra
 * el neto a pagar, las retenciones y los adelantos que esta nómina descuenta.
 * Se toma tal como quedó calculado en `payroll_items` y sus renglones; no se
 * recalcula nada. Los roles de nómina no tienen cuenta por defecto, así que
 * el hecho queda UNMAPPED y visible hasta que el contable los asigne.
 *
 * Desde 141 el pago bancario es un hecho separado. Solo se permite si el
 * devengo está POSTED y no hay adelantos sin desembolso contable inicial.
 */
async function recordPayrollAccrual(
  client: PoolClient,
  input: { tenantId: string; periodId: string; actorId: string }
) {
  const totals = await client.query(
    `SELECT periodo.code, periodo.currency, periodo.pay_date::text AS "payDate",
            coalesce(
              periodo.branch_id,
              (SELECT id FROM branches WHERE tenant_id = periodo.tenant_id AND is_main
                ORDER BY created_at LIMIT 1),
              (SELECT id FROM branches WHERE tenant_id = periodo.tenant_id
                ORDER BY created_at LIMIT 1)
            ) AS "branchId",
            coalesce((SELECT sum(item.gross_amount) FROM payroll_items item
                       WHERE item.tenant_id = periodo.tenant_id AND item.period_id = periodo.id), 0)::text AS gross,
            coalesce((SELECT sum(item.net_amount) FROM payroll_items item
                       WHERE item.tenant_id = periodo.tenant_id AND item.period_id = periodo.id), 0)::text AS net,
            coalesce((
              SELECT sum(linea.amount) FROM payroll_item_lines linea
                JOIN payroll_items item ON item.tenant_id = linea.tenant_id AND item.id = linea.item_id
               WHERE item.tenant_id = periodo.tenant_id AND item.period_id = periodo.id
                 AND linea.kind = 'DEDUCTION' AND linea.advance_id IS NOT NULL
            ), 0)::text AS advances
       FROM payroll_periods periodo
      WHERE periodo.tenant_id = $1 AND periodo.id = $2`,
    [input.tenantId, input.periodId]
  );
  const row = totals.rows[0];
  const gross = moneyToMinor(String(row.gross));
  const net = moneyToMinor(String(row.net));
  const advances = moneyToMinor(String(row.advances));
  const withheld = gross - net - advances;
  return recordAllocatedAccountingEvent(client, {
    tenantId: input.tenantId,
    operationType: 'PAYROLL_ACCRUAL',
    sourceType: 'payroll_period',
    sourceId: input.periodId,
    branchId: row.branchId,
    currency: row.currency,
    amount: minorToMoneyText(gross),
    operationalDate: row.payDate,
    description: `Devengo de la nómina ${row.code}.`,
    actorId: input.actorId,
    controlRole: null,
    components: gross === 0n ? [] : [
      { component: 'GROSS_EARNINGS', amount: minorToMoneyText(gross) },
      { component: 'NET_PAYABLE', amount: minorToMoneyText(net) },
      { component: 'DEDUCTIONS_WITHHELD', amount: minorToMoneyText(withheld) },
      { component: 'ADVANCE_RECOVERY', amount: minorToMoneyText(advances) }
    ]
  });
}

/** Rechaza la acción explicando por qué, en lugar de un «no se puede» seco. */
function refuse(
  res: Parameters<RequestHandler>[1],
  status: PayrollStatus,
  action: PayrollAction
): boolean {
  const message = transitionRefusal(status, action);
  if (!message) return false;
  res.status(409).json({ message, code: 'PAYROLL_TRANSITION_NOT_ALLOWED' });
  return true;
}

export const getPayrollPeriods: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const query = payrollListSchema.parse(req.query);
    const response = await repository.withTenant(auth.tenantId, async (client) => {
      const conditions = `
        period.tenant_id = $1
        AND ($2 = '' OR period.status = $2)
        AND ($3::uuid IS NULL OR period.branch_id = $3::uuid)
        AND ($4 = '' OR period.ends_on >= $4::date)
        AND ($5 = '' OR period.starts_on <= $5::date)`;
      const filters = [
        auth.tenantId, query.status, query.branchId || null, query.from, query.to
      ];
      const items = await client.query(
        `SELECT ${PERIOD_FIELDS} ${PERIOD_JOINS}
          WHERE ${conditions}
          ORDER BY period.pay_date DESC, period.created_at DESC
          LIMIT $6 OFFSET $7`,
        [...filters, query.limit, offsetOf(query)]
      );
      const count = await client.query(
        `SELECT COUNT(*)::int AS total ${PERIOD_JOINS} WHERE ${conditions}`,
        filters
      );
      return pageOf(items.rows, Number(count.rows[0].total), query);
    });
    res.json(response);
  } catch (error) {
    next(error);
  }
};

export const getPayrollPeriodById: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const periodId = uuid.parse(req.params.id);
    // Web conserva la respuesta histórica completa cuando no manda página.
    // Mobile solicita páginas pequeñas para no descargar una nómina entera.
    const paged = req.query['page'] !== undefined || req.query['limit'] !== undefined;
    const query = paged ? paginationQuerySchema.parse(req.query) : undefined;
    const detail = await repository.withTenant(
      auth.tenantId,
      (client) => loadPeriodDetail(client, auth.tenantId, periodId, query)
    );
    if (!detail) {
      res.status(404).json({ message: 'Nómina no encontrada.' });
      return;
    }
    res.json(detail);
  } catch (error) {
    next(error);
  }
};

/**
 * El período con sus renglones y las acciones que su estado admite.
 *
 * Se usa en la consulta y **después de cada acción**: así la pantalla recibe
 * siempre la misma forma y no necesita una segunda petición para refrescar
 * los totales y los botones. Una respuesta distinta por endpoint obligaba al
 * cliente a recargar y abría una ventana en la que los botones no
 * correspondían al estado real.
 */
async function loadPeriodDetail(
  client: PoolClient,
  tenantId: string,
  periodId: string,
  query?: PaginationQuery
) {
  {
      const period = await findPeriod(client, tenantId, periodId);
      if (!period) return null;
      const items = await client.query(
        `SELECT item.id, item.employee_id AS "employeeId",
                item.employee_snapshot AS "employeeSnapshot",
                item.base_salary_snapshot::float AS "baseSalary",
                item.currency, item.worked_days::float AS "workedDays",
                item.overtime_hours::float AS "overtimeHours",
                item.gross_amount::float AS "grossAmount",
                item.deductions_amount::float AS "deductionsAmount",
                item.net_amount::float AS "netAmount",
                /*
                 * El desglose viaja con el renglón, no en otra petición.
                 *
                 * Sin él la pantalla sabría el neto pero no de dónde sale, y
                 * «¿por qué cobré esto?» es exactamente la pregunta que un
                 * volante tiene que responder. Se agrega aquí para no pedir
                 * una consulta por empleado al desplegar cada fila.
                 */
                COALESCE((
                  SELECT jsonb_agg(
                    jsonb_build_object(
                      'id', line.id,
                      'conceptId', line.concept_id,
                      'kind', line.kind,
                      'code', line.code,
                      'label', line.label,
                      'calculation', line.calculation,
                      'rate', line.rate::float,
                      'amount', line.amount::float,
                      'source', line.source,
                      'basisSnapshot', line.basis_snapshot
                    )
                    ORDER BY line.kind DESC, line.sort_order, line.label
                  )
                  FROM payroll_item_lines AS line
                  WHERE line.tenant_id = item.tenant_id
                    AND line.item_id = item.id
                ), '[]'::jsonb) AS lines
           FROM payroll_items AS item
          WHERE item.tenant_id = $1 AND item.period_id = $2
          ORDER BY item.employee_snapshot->>'fullName'
          ${query ? 'LIMIT $3 OFFSET $4' : ''}`,
        query
          ? [tenantId, periodId, query.limit, offsetOf(query)]
          : [tenantId, periodId]
      );
      const pagination = query
        ? pageOf(
            items.rows,
            Number((await client.query(
              `SELECT COUNT(*)::int AS total
                 FROM payroll_items
                WHERE tenant_id = $1 AND period_id = $2`,
              [tenantId, periodId]
            )).rows[0].total),
            query
          ).pagination
        : undefined;
      /*
       * La respuesta separa el período de sus renglones y publica qué
       * acciones admite el estado. La pantalla pinta botones a partir de
       * `allowed`; no vuelve a razonar sobre el estado por su cuenta.
       */
      return {
        period,
        items: items.rows,
        ...(pagination ? { pagination } : {}),
        allowed: allowedActions(period.status as PayrollStatus)
      };
  }
}

export const postPayrollPeriods: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const data = payrollPeriodSchema.parse(req.body);
    const created = await repository.withTenant(auth.tenantId, async (client) => {
      const result = await client.query(
        `INSERT INTO payroll_periods
           (tenant_id, code, name, branch_id, starts_on, ends_on, pay_date,
            pay_frequency, currency, notes, created_by)
         VALUES ($1, $2, $3, $4::uuid, $5::date, $6::date, $7::date,
                 $8, $9, $10, $11)
         RETURNING id`,
        [
          auth.tenantId,
          await nextPayrollPeriodCode(client, auth.tenantId, data.startsOn),
          data.name,
          orNull(data.branchId), data.startsOn, data.endsOn, data.payDate,
          data.payFrequency, data.currency, orNull(data.notes), auth.userId
        ]
      );
      const periodId = result.rows[0].id as string;
      await audit(
        client, auth.tenantId, auth.userId,
        'PAYROLL_PERIOD_CREATED', 'payroll_period', periodId,
        { startsOn: data.startsOn, endsOn: data.endsOn, payDate: data.payDate }
      );
      return findPeriod(client, auth.tenantId, periodId);
    });
    res.status(201).json(created);
  } catch (error) {
    next(error);
  }
};

/**
 * Calcula el período completo, dentro de una sola transacción.
 *
 * Recalcular **borra y rehace** los renglones. Es lo correcto: un cálculo
 * parcial dejaría mezclados renglones de dos versiones distintas de las
 * reglas, y nadie podría decir cuál se aprobó. El borrado solo alcanza a
 * períodos vivos; la base rechaza tocar uno cerrado.
 *
 * Los adelantos se descuentan pero **su saldo no se mueve aquí**: se ajusta
 * al cerrar. Mientras la nómina se recalcula veinte veces, el saldo del
 * empleado no puede bajar veinte veces.
 */
async function calculatePeriod(
  client: PoolClient,
  input: {
    tenantId: string;
    userId: string;
    period: Record<string, unknown>;
    request: ReturnType<typeof payrollCalculationSchema.parse>;
  }
): Promise<{ employees: number; gross: bigint; deductions: bigint; net: bigint }> {
  const { tenantId, userId, period, request } = input;
  const periodId = period['id'] as string;
  const priorBonusLines = await client.query<{ employeeId: string; conceptId: string }>(
    `SELECT item.employee_id AS "employeeId", line.concept_id AS "conceptId"
       FROM payroll_item_lines AS line
       JOIN payroll_items AS item
         ON item.tenant_id = line.tenant_id AND item.id = line.item_id
      WHERE line.tenant_id = $1 AND item.period_id = $2
        AND line.kind = 'EARNING' AND line.source = 'MANUAL'
        AND line.concept_id IS NOT NULL`,
    [tenantId, periodId]
  );
  const priorBonusKeys = new Set(
    priorBonusLines.rows.map((line) => `${line.employeeId}:${line.conceptId}`)
  );
  await client.query(
    'DELETE FROM payroll_items WHERE tenant_id = $1 AND period_id = $2',
    [tenantId, periodId]
  );
  const concepts = await defaultConcepts(client, tenantId);
  const employees = await payrollEmployees(client, {
    tenantId,
    branchId: (period['branchId'] as string | null) ?? null,
    endsOn: period['endsOn'] as string,
    currency: period['currency'] as string,
    employeeIds: request.employeeIds
  });
  const advances = await pendingAdvances(
    client, tenantId, employees.map((employee) => employee['id'] as string)
  );
  const adjustmentByEmployee = new Map(
    request.adjustments.map((adjustment) => [adjustment.employeeId, adjustment])
  );
  const requestedBonusIds = [...new Set(request.adjustments.flatMap((adjustment) =>
    adjustment.manualLines
      .filter((line) => line.kind === 'EARNING' && line.conceptId)
      .map((line) => line.conceptId as string)
  ))];
  const bonusConcepts = requestedBonusIds.length
    ? await client.query<{
        id: string; code: string; name: string; isActive: boolean;
      }>(
        `SELECT id, code, name, is_active AS "isActive"
           FROM payroll_concepts
          WHERE tenant_id = $1 AND id = ANY($2::uuid[])
            AND kind = 'EARNING' AND calculation = 'MANUAL'`,
        [tenantId, requestedBonusIds]
      )
    : { rows: [], rowCount: 0 };
  const bonusConceptById = new Map(bonusConcepts.rows.map((concept) => [concept.id, concept]));
  const payrollEmployeeIds = new Set(employees.map((employee) => employee['id'] as string));
  for (const adjustment of request.adjustments) {
    if (!adjustment.manualLines.some((line) => line.kind === 'EARNING' && line.conceptId)) {
      continue;
    }
    if (!payrollEmployeeIds.has(adjustment.employeeId)) {
      throw Object.assign(
        new Error('El empleado no pertenece al alcance de esta nómina.'),
        { status: 422, code: 'PAYROLL_BONUS_EMPLOYEE_OUTSIDE_PERIOD' }
      );
    }
  }
  /* Días naturales del período: la base del prorrateo cuando se declaran
     días trabajados. Se calcula una vez, no por empleado. */
  const periodDays = Math.max(
    1,
    Math.round(
      (Date.parse(`${period['endsOn']}T00:00:00Z`)
        - Date.parse(`${period['startsOn']}T00:00:00Z`))
      / 86_400_000
    ) + 1
  );

  let totalGross = 0n;
  let totalDeductions = 0n;
  let totalNet = 0n;

  for (const employee of employees) {
    const employeeId = employee['id'] as string;
    const adjustment = adjustmentByEmployee.get(employeeId);
    for (const line of adjustment?.manualLines ?? []) {
      if (line.kind !== 'EARNING' || !line.conceptId) continue;
      const concept = bonusConceptById.get(line.conceptId);
      if (!concept || (!concept.isActive && !priorBonusKeys.has(`${employeeId}:${concept.id}`))) {
        throw Object.assign(
          new Error('El bono debe usar un concepto de ingreso manual activo.'),
          { status: 422, code: 'PAYROLL_MANUAL_EARNING_CONCEPT_INVALID' }
        );
      }
    }
    const employeeAdvances: AdvanceDeduction[] = adjustment?.skipAdvances
      ? []
      : advances
        .filter((advance) => advance['employeeId'] === employeeId)
        .map((advance) => ({
          advanceId: advance['id'] as string,
          label: 'Adelanto al personal',
          amount: advance['installmentAmount'] as string,
          outstanding: advance['outstanding'] as string
        }));
    /* El esquema valida el importe como número; el cálculo trabaja en texto
       decimal para no pasar por punto flotante en ningún momento. */
    const manualLines: ManualLine[] = (adjustment?.manualLines ?? []).map(
      (line) => {
        const concept = line.conceptId ? bonusConceptById.get(line.conceptId) : undefined;
        return {
          ...line,
          ...(concept ? { code: concept.code, label: concept.name } : {}),
          conceptId: concept?.id ?? null,
          amount: line.amount.toFixed(2)
        };
      }
    );
    const periodFrequency = period['payFrequency'] as PayFrequency;
    const calculated = calculatePayrollItem({
      baseSalary: minorToMoneyText(salaryForPeriodMinor(
        employee['baseSalary'] as string,
        employee['payFrequency'] as PayFrequency,
        periodFrequency
      )),
      periodsPerYear: periodsPerYear(periodFrequency),
      workedDays: adjustment && adjustment.workedDays !== ''
        ? { worked: String(adjustment.workedDays), total: String(periodDays) }
        : null,
      overtimeHours: String(adjustment?.overtimeHours ?? 0),
      concepts,
      manualLines,
      advances: employeeAdvances
    });

    /*
     * La copia del empleado se guarda **aquí**, no se referencia.
     *
     * Es lo que hace que la nómina de febrero siga diciendo lo mismo cuando
     * en marzo alguien cambie de cargo, de sucursal o de cuenta bancaria.
     */
    const snapshot = {
      employeeCode: employee['employeeCode'],
      fullName: employee['fullName'],
      position: employee['position'],
      department: employee['department'],
      branchId: employee['branchId'],
      payFrequency: employee['payFrequency'],
      bankName: employee['bankName'],
      bankAccountNumber: employee['bankAccountNumber']
    };
    const item = await client.query(
      `INSERT INTO payroll_items
         (tenant_id, period_id, employee_id, employee_snapshot,
          base_salary_snapshot, currency, worked_days, overtime_hours,
          gross_amount, deductions_amount, net_amount)
       VALUES ($1, $2, $3, $4::jsonb, $5, $6, $7, $8, $9, $10, $11)
       RETURNING id`,
      [
        tenantId, periodId, employeeId, JSON.stringify(snapshot),
        employee['baseSalary'], employee['currency'],
        adjustment && adjustment.workedDays !== '' ? adjustment.workedDays : null,
        adjustment?.overtimeHours ?? 0,
        minorToMoneyText(calculated.grossMinor),
        minorToMoneyText(calculated.deductionsMinor),
        minorToMoneyText(calculated.netMinor)
      ]
    );
    const itemId = item.rows[0].id as string;
    for (const line of calculated.lines) {
      await client.query(
        `INSERT INTO payroll_item_lines
           (tenant_id, item_id, concept_id, advance_id, kind, code, label,
            calculation, rate, amount, source, sort_order, basis_snapshot)
         VALUES ($1, $2, $3::uuid, $4::uuid, $5, $6, $7, $8, $9, $10, $11, $12,
                 $13::jsonb)`,
        [
          tenantId, itemId, line.conceptId, line.advanceId, line.kind,
          line.code, line.label, line.calculation, line.rate,
          minorToMoneyText(line.amountMinor), line.source, line.sortOrder,
          line.basisSnapshot ? JSON.stringify(line.basisSnapshot) : null
        ]
      );
    }
    totalGross += calculated.grossMinor;
    totalDeductions += calculated.deductionsMinor;
    totalNet += calculated.netMinor;
  }

  await client.query(
    `UPDATE payroll_periods
        SET status = 'CALCULATED', employee_count = $3,
            total_gross = $4, total_deductions = $5, total_net = $6,
            calculated_at = CURRENT_TIMESTAMP, calculated_by = $7
      WHERE tenant_id = $1 AND id = $2`,
    [
      tenantId, periodId, employees.length,
      minorToMoneyText(totalGross), minorToMoneyText(totalDeductions),
      minorToMoneyText(totalNet), userId
    ]
  );
  return {
    employees: employees.length,
    gross: totalGross,
    deductions: totalDeductions,
    net: totalNet
  };
}

export const postPayrollCalculation: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const periodId = uuid.parse(req.params.id);
    const request = payrollCalculationSchema.parse(req.body ?? {});
    const result = await repository.withTenant(auth.tenantId, async (client) => {
      const period = await findPeriod(client, auth.tenantId, periodId, true);
      if (!period) return { error: 'NOT_FOUND' as const };
      const status = period['status'] as PayrollStatus;
      if (!canTransition(status, 'CALCULATE')) return { status, blocked: true };
      const totals = await calculatePeriod(
        client, { tenantId: auth.tenantId, userId: auth.userId, period, request }
      );
      await audit(
        client, auth.tenantId, auth.userId,
        'PAYROLL_CALCULATED', 'payroll_period', periodId,
        {
          employees: totals.employees,
          totalNet: minorToMoneyText(totals.net)
        }
      );
      return { period: await loadPeriodDetail(client, auth.tenantId, periodId) };
    });
    if ('error' in result) {
      res.status(404).json({ message: 'Nómina no encontrada.' });
      return;
    }
    if ('blocked' in result) {
      refuse(res, result.status as PayrollStatus, 'CALCULATE');
      return;
    }
    res.json(result.period);
  } catch (error) {
    next(error);
  }
};

/**
 * Revisar, aprobar y cerrar comparten forma: cambian el estado y firman.
 *
 * El cierre además **liquida los adelantos**: es el único momento en que el
 * saldo del empleado baja, porque es el único momento en que el descuento se
 * hace efectivo. Mientras la nómina se recalcula, el saldo no se mueve.
 */
function decisionHandler(
  action: Extract<PayrollAction, 'REVIEW' | 'APPROVE' | 'CLOSE'>,
  auditAction: string,
  stamp: { at: string; by: string }
): RequestHandler {
  return async (req, res, next) => {
    try {
      const auth = authOf(req);
      const periodId = uuid.parse(req.params.id);
      const data = payrollDecisionSchema.parse(req.body ?? {});
      const result = await repository.withTenant(auth.tenantId, async (client) => {
        const period = await findPeriod(client, auth.tenantId, periodId, true);
        if (!period) return { error: 'NOT_FOUND' as const };
        const status = period['status'] as PayrollStatus;
        if (!canTransition(status, action)) return { status, blocked: true };
        if (action === 'CLOSE') {
          /*
           * Se descuentan los adelantos de verdad, sumando lo que esta
           * nómina les aplicó. Se hace con un `UPDATE` correlacionado y
           * dentro de la transacción del cierre: si el cierre falla, ningún
           * saldo se movió.
           */
          await client.query(
            `UPDATE employee_advances AS advance
                SET outstanding = GREATEST(advance.outstanding - applied.total, 0),
                    status = CASE
                      WHEN advance.outstanding - applied.total <= 0 THEN 'SETTLED'
                      ELSE advance.status
                    END
               FROM (
                 SELECT line.advance_id, SUM(line.amount) AS total
                   FROM payroll_item_lines AS line
                   JOIN payroll_items AS item
                     ON item.id = line.item_id AND item.tenant_id = line.tenant_id
                  WHERE line.tenant_id = $1 AND item.period_id = $2
                    AND line.advance_id IS NOT NULL
                  GROUP BY line.advance_id
               ) AS applied
              WHERE advance.tenant_id = $1 AND advance.id = applied.advance_id`,
            [auth.tenantId, periodId]
          );
        }
        await client.query(
          `UPDATE payroll_periods
              SET status = $3, ${stamp.at} = CURRENT_TIMESTAMP, ${stamp.by} = $4,
                  notes = COALESCE(NULLIF($5, ''), notes)
            WHERE tenant_id = $1 AND id = $2`,
          [auth.tenantId, periodId, nextStatus(action), auth.userId, data.notes]
        );
        const accounting = action === 'APPROVE'
          ? await recordPayrollAccrual(client, {
            tenantId: auth.tenantId, periodId, actorId: auth.userId
          })
          : null;
        await audit(
          client, auth.tenantId, auth.userId,
          auditAction, 'payroll_period', periodId,
          {
            previousStatus: status, newStatus: nextStatus(action),
            ...(accounting ? { accountingEventId: accounting.eventId } : {})
          }
        );
        return { period: await loadPeriodDetail(client, auth.tenantId, periodId) };
      });
      if ('error' in result) {
        res.status(404).json({ message: 'Nómina no encontrada.' });
        return;
      }
      if ('blocked' in result) {
        refuse(res, result.status as PayrollStatus, action);
        return;
      }
      res.json(result.period);
    } catch (error) {
      next(error);
    }
  };
}

export const postPayrollReview = decisionHandler(
  'REVIEW', 'PAYROLL_SENT_TO_REVIEW',
  { at: 'reviewed_at', by: 'reviewed_by' }
);
export const postPayrollApproval = decisionHandler(
  'APPROVE', 'PAYROLL_APPROVED',
  { at: 'approved_at', by: 'approved_by' }
);
export const postPayrollClosure = decisionHandler(
  'CLOSE', 'PAYROLL_CLOSED',
  { at: 'closed_at', by: 'closed_by' }
);

/**
 * Anulación controlada.
 *
 * No borra nada: marca el período, guarda el motivo y **devuelve los saldos
 * de los adelantos** que este cierre hubiera consumido. Los renglones se
 * conservan porque son la prueba de qué se había calculado.
 */
export const postPayrollCancellation: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const periodId = uuid.parse(req.params.id);
    const data = payrollCancellationSchema.parse(req.body);
    const result = await repository.withTenant(auth.tenantId, async (client) => {
      const period = await findPeriod(client, auth.tenantId, periodId, true);
      if (!period) return { error: 'NOT_FOUND' as const };
      const status = period['status'] as PayrollStatus;
      if (!canTransition(status, 'CANCEL')) return { status, blocked: true };
      await client.query(
        `UPDATE payroll_periods
            SET status = 'CANCELED', canceled_at = CURRENT_TIMESTAMP,
                canceled_by = $3, cancel_reason = $4
          WHERE tenant_id = $1 AND id = $2`,
        [auth.tenantId, periodId, auth.userId, data.reason]
      );
      // Una nómina aprobada ya devengó: anularla reversa el devengo (o
      // cancela el hecho si todavía esperaba cuenta).
      const accounting = status === 'APPROVED'
        ? await reverseAccountingEvent(client, {
          tenantId: auth.tenantId,
          operationType: 'PAYROLL_ACCRUAL',
          sourceType: 'payroll_period',
          sourceId: periodId,
          operationalDate: await tenantOperationalDate(client, auth.tenantId),
          reason: data.reason,
          actorId: auth.userId
        })
        : null;
      await audit(
        client, auth.tenantId, auth.userId,
        'PAYROLL_CANCELED', 'payroll_period', periodId,
        { previousStatus: status, reason: data.reason, accounting }
      );
      return { period: await loadPeriodDetail(client, auth.tenantId, periodId) };
    });
    if ('error' in result) {
      res.status(404).json({ message: 'Nómina no encontrada.' });
      return;
    }
    if ('blocked' in result) {
      refuse(res, result.status as PayrollStatus, 'CANCEL');
      return;
    }
    res.json(result.period);
  } catch (error) {
    next(error);
  }
};

/**
 * La nómina completa en Excel.
 *
 * Reutiliza el generador de reportes en lugar de traer una hoja de cálculo
 * nueva: el archivo se abre igual, con las mismas anchuras y el mismo formato
 * de moneda que el resto de exportaciones de la aplicación.
 *
 * **Exporta el período entero, no una página.** Un archivo llamado «nómina»
 * con veinticinco renglones de ochenta es un archivo incompleto que nadie
 * sabe que lo está.
 */
export const getPayrollPeriodExport: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const periodId = uuid.parse(req.params.id);
    const data = await repository.withTenant(auth.tenantId, async (client) => {
      const detail = await loadPeriodDetail(client, auth.tenantId, periodId);
      if (!detail) return null;
      const organization = await client.query<{
        name: string; timezone: string;
      }>(
        'SELECT name, timezone FROM financial_organizations_177 WHERE id = $1',
        [auth.tenantId]
      );
      return { detail, organization: organization.rows[0] };
    });
    if (!data) {
      res.status(404).json({ message: 'Nómina no encontrada.' });
      return;
    }
    const { detail, organization } = data;
    const period = detail.period as Record<string, unknown>;
    const currency = String(period['currency'] ?? 'DOP');
    const xlsx = await createDetailedReportXlsx({
      definition: {
        code: 'PAYROLL_BY_PERIOD',
        category: 'PAYROLL',
        title: `Nómina ${String(period['name'] ?? '')}`,
        description: 'Renglones del período con bruto, deducciones y neto.',
        icon: 'receipt-text',
        columns: [
          { key: 'employeeCode', label: 'Código', type: 'text' },
          { key: 'employeeName', label: 'Empleado', type: 'text' },
          { key: 'position', label: 'Cargo', type: 'text' },
          { key: 'baseSalary', label: 'Salario base', type: 'money' },
          { key: 'grossAmount', label: 'Bruto', type: 'money' },
          { key: 'deductionsAmount', label: 'Deducciones', type: 'money' },
          { key: 'netAmount', label: 'Neto', type: 'money' }
        ],
        supportsDateRange: false,
        supportsBranch: false,
        supportsProduct: false,
        supportsStatus: false,
        supportsUser: false,
        exportFormats: ['pdf', 'xlsx']
      },
      organization: {
        name: organization?.name ?? '',
        currency,
        timezone: organization?.timezone ?? 'America/Santo_Domingo'
      },
      period: {
        from: String(period['startsOn'] ?? ''),
        to: String(period['endsOn'] ?? ''),
        operationalDate: String(period['payDate'] ?? '')
      },
      filters: {
        Nómina: String(period['name'] ?? ''),
        Estado: String(period['status'] ?? ''),
        Sucursal: (period['branchName'] as string | null) ?? null
      },
      summary: [
        { label: 'Empleados', value: Number(period['employeeCount'] ?? 0), type: 'integer' },
        { label: 'Bruto', value: Number(period['totalGross'] ?? 0), type: 'money', currency },
        { label: 'Deducciones', value: Number(period['totalDeductions'] ?? 0), type: 'money', currency },
        { label: 'Neto a pagar', value: Number(period['totalNet'] ?? 0), type: 'money', currency }
      ],
      rows: detail.items.map((item: Record<string, unknown>) => {
        const snapshot = (item['employeeSnapshot'] ?? {}) as Record<string, unknown>;
        return {
          employeeCode: snapshot['employeeCode'] ?? '',
          employeeName: snapshot['fullName'] ?? '',
          position: snapshot['position'] ?? '',
          baseSalary: item['baseSalary'],
          grossAmount: item['grossAmount'],
          deductionsAmount: item['deductionsAmount'],
          netAmount: item['netAmount']
        };
      })
    });
    /*
     * Evidencia de la entrega (política 12.1): quién se llevó la nómina de qué
     * período y en qué formato. Se registra que el archivo se generó y se
     * entregó a la respuesta autorizada, no que llegara completo al
     * navegador; sin importes, nombres ni contenido. Si la bitácora no puede
     * escribirse, no se entrega el archivo.
     */
    await repository.withTenant(auth.tenantId, (client) => audit(
      client, auth.tenantId, auth.userId, 'REPORT_EXPORTED', 'payroll_period', periodId,
      {
        reportCode: 'PAYROLL_BY_PERIOD',
        format: 'XLSX',
        periodCode: period['code'] ?? null,
        periodStatus: period['status'] ?? null,
        rowCount: detail.items.length
      }
    ));
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    );
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="nomina-${String(period['code'] ?? 'periodo')}.xlsx"`
    );
    res.send(xlsx);
  } catch (error) {
    next(error);
  }
};

/** El volante de un empleado: su renglón con todas sus líneas. */
export const getPayslip: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const periodId = uuid.parse(req.params.id);
    const itemId = uuid.parse(req.params.itemId);
    const payslip = await repository.withTenant(auth.tenantId, async (client) => {
      const period = await findPeriod(client, auth.tenantId, periodId);
      if (!period) return null;
      const item = await client.query(
        `SELECT item.id, item.employee_id AS "employeeId",
                item.employee_snapshot AS "employeeSnapshot",
                item.base_salary_snapshot::float AS "baseSalary",
                item.currency, item.worked_days::float AS "workedDays",
                item.overtime_hours::float AS "overtimeHours",
                item.gross_amount::float AS "grossAmount",
                item.deductions_amount::float AS "deductionsAmount",
                item.net_amount::float AS "netAmount"
           FROM payroll_items AS item
          WHERE item.tenant_id = $1 AND item.period_id = $2 AND item.id = $3`,
        [auth.tenantId, periodId, itemId]
      );
      if (!item.rowCount) return null;
      const lines = await client.query(
        `SELECT kind, code, label, calculation, rate::float,
                amount::float, source, sort_order AS "sortOrder"
           FROM payroll_item_lines
          WHERE tenant_id = $1 AND item_id = $2
          ORDER BY kind DESC, sort_order, code`,
        [auth.tenantId, itemId]
      );
      await audit(
        client, auth.tenantId, auth.userId,
        req.query['format'] === 'pdf' ? 'PAYSLIP_DOWNLOADED' : 'PAYSLIP_VIEWED',
        'payroll_item', itemId, { periodId }
      );
      /*
       * El volante se arma con la **copia** guardada, no con la ficha actual
       * del empleado. Reimprimir el de febrero en noviembre tiene que dar
       * exactamente lo que se pagó en febrero.
       */
      return { period, item: item.rows[0], lines: lines.rows };
    });
    if (!payslip) {
      res.status(404).json({ message: 'Volante no encontrado.' });
      return;
    }
    /*
     * En PDF cuando se pide, en JSON si no.
     *
     * El PDF es lo que se entrega a la persona; el JSON es lo que pinta la
     * pantalla. Los dos salen de la misma copia guardada, así que no pueden
     * discrepar.
     */
    if (req.query['format'] === 'pdf') {
      const snapshot = payslip.item['employeeSnapshot'] as Record<string, unknown>;
      const organization = await repository.withTenant(
        auth.tenantId,
        async (client) => {
          const result = await client.query<{
            name: string; timezone: string;
          }>(
            'SELECT name, timezone FROM financial_organizations_177 WHERE id = $1',
            [auth.tenantId]
          );
          return result.rows[0] ?? { name: '', timezone: 'America/Santo_Domingo' };
        }
      );
      const pdf = createPayslipPdf({
        organization: {
          name: organization.name,
          currency: payslip.item['currency'] as string,
          timezone: organization.timezone
        },
        period: {
          code: payslip.period['code'] as string,
          name: payslip.period['name'] as string,
          startsOn: payslip.period['startsOn'] as string,
          endsOn: payslip.period['endsOn'] as string,
          payDate: payslip.period['payDate'] as string,
          status: payslip.period['status'] as string
        },
        employee: {
          employeeCode: (snapshot?.['employeeCode'] as string) ?? '',
          fullName: (snapshot?.['fullName'] as string) ?? 'Empleado',
          position: (snapshot?.['position'] as string) ?? '',
          department: (snapshot?.['department'] as string) ?? null,
          branchName: (snapshot?.['branchName'] as string) ?? null,
          documentNumber: (snapshot?.['documentNumber'] as string) ?? null
        },
        baseSalary: Number(payslip.item['baseSalary'] ?? 0),
        workedDays: payslip.item['workedDays'] === null
          ? null : Number(payslip.item['workedDays']),
        overtimeHours: Number(payslip.item['overtimeHours'] ?? 0),
        lines: payslip.lines.map((line: Record<string, unknown>) => ({
          kind: line['kind'] as 'EARNING' | 'DEDUCTION',
          label: line['label'] as string,
          amount: Number(line['amount'] ?? 0)
        })),
        grossAmount: Number(payslip.item['grossAmount'] ?? 0),
        deductionsAmount: Number(payslip.item['deductionsAmount'] ?? 0),
        netAmount: Number(payslip.item['netAmount'] ?? 0)
      });
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="volante-${payslip.period['code']}-${
          (snapshot?.['employeeCode'] as string) ?? 'empleado'
        }.pdf"`
      );
      res.send(pdf);
      return;
    }
    res.json(payslip);
  } catch (error) {
    next(error);
  }
};

/**
 * Catálogo de conceptos de la empresa.
 *
 * Aquí no hay ninguna tasa dominicana escrita. La empresa define sus
 * conceptos —TSS, AFP, ISR, bono de transporte, lo que use— y el sistema solo
 * aporta el mecanismo con el que se calculan. Un porcentaje cableado se
 * convierte en un error silencioso el día que cambia la ley.
 */
export const getPayrollConcepts: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const concepts = await repository.withTenant(auth.tenantId, async (client) => {
      const result = await client.query(
        `SELECT concept.id, concept.code, concept.name, concept.kind,
                concept.calculation, concept.value::float,
                concept.cap_amount::float AS "capAmount",
                concept.base_cap_amount::float AS "baseCapAmount",
                concept.base_exclude_codes AS "baseExcludeCodes",
                concept.base_include_earning_codes AS "baseIncludeEarningCodes",
                concept.brackets, concept.bracket_period AS "bracketPeriod",
                concept.applies_by_default AS "appliesByDefault",
                concept.is_active AS "isActive",
                concept.sort_order AS "sortOrder", concept.notes,
                concept.created_at AS "createdAt"
           FROM payroll_concepts AS concept
          WHERE concept.tenant_id = $1
          ORDER BY concept.kind DESC, concept.sort_order, concept.name`,
        [auth.tenantId]
      );
      return result.rows;
    });
    res.json(concepts);
  } catch (error) {
    next(error);
  }
};

/** Los códigos de base configurados deben pertenecer a ingresos de la empresa. */
async function baseEarningCodesAreValid(
  client: PoolClient,
  tenantId: string,
  codes: string[] | null
): Promise<boolean> {
  if (codes === null) return true;
  const selected = codes.filter((code) => code !== 'BASE_SALARY');
  if (!selected.length) return true;
  const result = await client.query<{ code: string }>(
    `SELECT code FROM payroll_concepts
      WHERE tenant_id = $1 AND kind = 'EARNING' AND code = ANY($2::text[])`,
    [tenantId, selected]
  );
  return result.rowCount === selected.length;
}

export const postPayrollConcepts: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const data = payrollConceptSchema.parse(req.body);
    const created = await repository.withTenant(auth.tenantId, async (client) => {
      if (!await baseEarningCodesAreValid(
        client, auth.tenantId, data.baseIncludeEarningCodes
      )) return { error: 'INVALID_BASE_EARNING_CODES' as const };
      const result = await client.query(
        `INSERT INTO payroll_concepts
           (tenant_id, code, name, kind, calculation, value, cap_amount,
            applies_by_default, is_active, sort_order, notes, created_by,
            base_cap_amount, base_exclude_codes, brackets, bracket_period,
            base_include_earning_codes)
         VALUES ($1, $2, $3, $4, $5, $6, NULLIF($7, '')::numeric,
                 $8, $9, $10, NULLIF($11, ''), $12,
                 NULLIF($13, '')::numeric, $14::text[],
                 CASE WHEN $15 = '[]' THEN NULL ELSE $15::jsonb END, $16,
                 $17::text[])
         ON CONFLICT (tenant_id, code) DO NOTHING
         RETURNING id`,
        [
          auth.tenantId, data.code, data.name, data.kind, data.calculation,
          data.value, data.capAmount, data.appliesByDefault, data.isActive,
          data.sortOrder, data.notes, auth.userId,
          data.baseCapAmount, data.baseExcludeCodes,
          JSON.stringify(data.brackets), data.bracketPeriod,
          data.baseIncludeEarningCodes
        ]
      );
      if (!result.rowCount) return { error: 'DUPLICATE' as const };
      await audit(
        client, auth.tenantId, auth.userId,
        'PAYROLL_CONCEPT_CREATED', 'payroll_concept', result.rows[0].id,
        {
          code: data.code, kind: data.kind, calculation: data.calculation,
          baseIncludeEarningCodes: data.baseIncludeEarningCodes
        }
      );
      return { id: result.rows[0].id as string };
    });
    if ('error' in created && created.error === 'INVALID_BASE_EARNING_CODES') {
      res.status(422).json({
        code: created.error,
        message: 'La base solo puede incluir ingresos configurados en esta empresa.'
      });
      return;
    }
    if ('error' in created) {
      res.status(409).json({
        message: 'Ya existe un concepto con ese código en esta empresa.'
      });
      return;
    }
    res.status(201).json({ id: created.id });
  } catch (error) {
    next(error);
  }
};

/**
 * Cambia un concepto.
 *
 * **No toca las nóminas ya calculadas**: cada línea guarda una copia del
 * nombre y la fórmula con la que se aplicó. Renombrar «Bono de transporte»
 * el año que viene no reescribe los volantes de este año.
 */
export const patchPayrollConcept: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const conceptId = uuid.parse(req.params.id);
    const data = payrollConceptSchema.parse(req.body);
    const updated = await repository.withTenant(auth.tenantId, async (client) => {
      if (!await baseEarningCodesAreValid(
        client, auth.tenantId, data.baseIncludeEarningCodes
      )) return { error: 'INVALID_BASE_EARNING_CODES' as const };
      const result = await client.query(
        `UPDATE payroll_concepts
            SET code = $3, name = $4, kind = $5, calculation = $6,
                value = $7, cap_amount = NULLIF($8, '')::numeric,
                applies_by_default = $9, is_active = $10,
                sort_order = $11, notes = NULLIF($12, ''),
                base_cap_amount = NULLIF($13, '')::numeric,
                base_exclude_codes = $14::text[],
                brackets = CASE WHEN $15 = '[]' THEN NULL ELSE $15::jsonb END,
                bracket_period = $16,
                base_include_earning_codes = $17::text[]
          WHERE tenant_id = $1 AND id = $2
          RETURNING id`,
        [
          auth.tenantId, conceptId, data.code, data.name, data.kind,
          data.calculation, data.value, data.capAmount,
          data.appliesByDefault, data.isActive, data.sortOrder, data.notes,
          data.baseCapAmount, data.baseExcludeCodes,
          JSON.stringify(data.brackets), data.bracketPeriod,
          data.baseIncludeEarningCodes
        ]
      );
      if (!result.rowCount) return { error: 'NOT_FOUND' as const };
      await audit(
        client, auth.tenantId, auth.userId,
        'PAYROLL_CONCEPT_UPDATED', 'payroll_concept', conceptId,
        {
          code: data.code, value: data.value, isActive: data.isActive,
          baseIncludeEarningCodes: data.baseIncludeEarningCodes
        }
      );
      return { id: conceptId };
    });
    if ('error' in updated && updated.error === 'INVALID_BASE_EARNING_CODES') {
      res.status(422).json({
        code: updated.error,
        message: 'La base solo puede incluir ingresos configurados en esta empresa.'
      });
      return;
    }
    if ('error' in updated) {
      res.status(404).json({ message: 'Concepto no encontrado.' });
      return;
    }
    res.json({ id: updated.id });
  } catch (error) {
    next(error);
  }
};

/**
 * Adelanto o préstamo al empleado.
 *
 * Deliberadamente **separado de la cartera de préstamos a clientes**: no es
 * un producto financiero, no genera interés ni mora, y mezclarlo
 * contaminaría los indicadores de cartera con dinero que no lo es.
 */
export const postEmployeeAdvances: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const data = employeeAdvanceSchema.parse(req.body);
    const created = await repository.withTenant(auth.tenantId, async (client) => {
      const employee = await client.query(
        `SELECT status FROM employees WHERE tenant_id = $1 AND id = $2`,
        [auth.tenantId, data.employeeId]
      );
      if (!employee.rowCount) return { error: 'NOT_FOUND' as const };
      if (employee.rows[0].status !== 'ACTIVE') {
        return { error: 'INACTIVE' as const };
      }
      /*
       * La cuota sale de dividir el importe entre las cuotas, redondeando al
       * centavo. La última absorbe la diferencia porque el descuento nunca
       * supera el saldo pendiente: eso lo garantiza el cálculo de la nómina.
       */
      const amountMinor = moneyToMinor(data.amount);
      const installmentMinor =
        (amountMinor + BigInt(data.installments) - 1n) / BigInt(data.installments);
      const result = await client.query(
        `INSERT INTO employee_advances
           (tenant_id, employee_id, granted_on, amount, currency,
            installments, installment_amount, outstanding, reason, created_by)
         VALUES ($1, $2, $3::date, $4, $5, $6, $7, $4, $8, $9)
         RETURNING id`,
        [
          auth.tenantId, data.employeeId, data.grantedOn,
          minorToMoneyText(amountMinor), data.currency, data.installments,
          minorToMoneyText(installmentMinor), data.reason, auth.userId
        ]
      );
      await audit(
        client, auth.tenantId, auth.userId,
        'EMPLOYEE_ADVANCE_GRANTED', 'employee_advance', result.rows[0].id,
        {
          employeeId: data.employeeId,
          amount: minorToMoneyText(amountMinor),
          installments: data.installments,
          reason: data.reason
        }
      );
      return { id: result.rows[0].id as string };
    });
    if ('error' in created) {
      const messages: Record<string, string> = {
        NOT_FOUND: 'Empleado no encontrado.',
        INACTIVE: 'No se dan adelantos a alguien que no está activo.'
      };
      const code = String(created.error);
      res.status(code === 'NOT_FOUND' ? 404 : 409)
        .json({ message: messages[code] });
      return;
    }
    res.status(201).json({ id: created.id });
  } catch (error) {
    next(error);
  }
};

/** Adelantos de un empleado, con lo que le queda por descontar. */
export const getEmployeeAdvances: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const employeeId = uuid.parse(req.params.id);
    const advances = await repository.withTenant(auth.tenantId, async (client) => {
      const result = await client.query(
        `SELECT advance.id, advance.granted_on::text AS "grantedOn",
                advance.amount::float, advance.currency,
                advance.installments,
                advance.installment_amount::float AS "installmentAmount",
                advance.outstanding::float, advance.status, advance.reason,
                actor.name AS "createdByName", advance.created_at AS "createdAt"
           FROM employee_advances AS advance
           JOIN users AS actor ON actor.id = advance.created_by
          WHERE advance.tenant_id = $1 AND advance.employee_id = $2
          ORDER BY advance.granted_on DESC, advance.created_at DESC`,
        [auth.tenantId, employeeId]
      );
      return result.rows;
    });
    res.json(advances);
  } catch (error) {
    next(error);
  }
};


/**
 * Aplica una plantilla de conceptos de nómina a la empresa.
 *
 * Los conceptos que ya existen con el mismo código **no se tocan**. Si la
 * empresa ya ajustó su ISR, volver a aplicar la plantilla no puede
 * revertírselo: sería reescribir en silencio una decisión suya.
 *
 * Es idempotente por eso mismo. Aplicarla dos veces deja lo mismo que
 * aplicarla una.
 */
export const postPayrollPreset: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const { preset } = payrollPresetSchema.parse(req.body);
    const conceptos = PAYROLL_PRESETS[preset];

    const resultado = await repository.withTenant(
      auth.tenantId,
      async (client: PoolClient) => {
        const creados: string[] = [];
        const existentes: string[] = [];
        for (const concepto of conceptos) {
          const insertado = await client.query(
            `INSERT INTO payroll_concepts
               (tenant_id, code, name, kind, calculation, value, cap_amount,
                applies_by_default, is_active, sort_order, notes, created_by,
                base_cap_amount, base_exclude_codes, brackets, bracket_period)
             VALUES ($1,$2,$3,$4,$5,$6,NULLIF($7,'')::numeric,
                     $8,true,$9,$10,$11,
                     NULLIF($12,'')::numeric, $13::text[],
                     CASE WHEN $14 = '[]' THEN NULL ELSE $14::jsonb END, $15)
             ON CONFLICT (tenant_id, code) DO NOTHING
             RETURNING id`,
            [
              auth.tenantId, concepto.code, concepto.name, concepto.kind,
              concepto.calculation, concepto.value, concepto.capAmount,
              concepto.appliesByDefault, concepto.sortOrder, concepto.notes,
              auth.userId, concepto.baseCapAmount, concepto.baseExcludeCodes,
              JSON.stringify(concepto.brackets), concepto.bracketPeriod
            ]
          );
          if (insertado.rowCount) creados.push(concepto.code);
          else existentes.push(concepto.code);
        }
        await audit(
          client, auth.tenantId, auth.userId,
          'PAYROLL_PRESET_APPLIED', 'payroll_concept', auth.tenantId,
          { preset, creados, existentes }
        );
        return { creados, existentes };
      }
    );
    res.status(201).json({
      preset,
      created: resultado.creados,
      alreadyPresent: resultado.existentes,
      warning:
        'Son valores de partida. Confirma la escala del ISR con la DGII y los '
        + 'topes de cotización con la TSS antes de liquidar la primera nómina.'
    });
  } catch (error) {
    next(error);
  }
};
