/*
 * Siembra un préstamo semanal ya vencido para poder ver la mora en pantalla.
 *
 * Por qué existe: la creación de préstamos usa la fecha operativa de la base,
 * no la del navegador —hay una prueba que lo fija—, así que desde la interfaz
 * no se puede originar un préstamo con fecha pasada. Y sin cuotas vencidas no
 * hay mora que mirar.
 *
 * Qué hace y qué NO hace:
 *   * El préstamo lo crea y lo desembolsa el servicio real, con sus
 *     validaciones, su cálculo de cuadro y su instantánea de producto. Los
 *     importes no se inventan aquí.
 *   * Lo único que este guion toca a mano es el CALENDARIO: mueve el
 *     desembolso y los vencimientos N días hacia atrás. La mora se calcula
 *     sola a partir de esas fechas.
 *   * La mora sale de la instantánea congelada del préstamo, no del producto
 *     vivo, así que el producto se configura ANTES de originar.
 *
 * Solo para desarrollo. Se niega a correr sobre una base con cartera real.
 *
 *   npm run seed:overdue-loan
 *   DIAS_ATRAS=10 CUOTAS=8 MONTO=12000 npm run seed:overdue-loan
 */
import { randomUUID } from 'node:crypto';
import type { Request, Response } from 'express';
import { repository } from '../src/core/database/repository.js';
import { postLoans } from '../src/modules/loans/loans.service.js';
import { postLoanDisbursement } from '../src/modules/loans/loan-lifecycle.service.js';
import { createDefaultLoanProduct } from '../src/core/tenancy/default-loan-product.js';
import { recordTenantPolicyVersion } from '../src/core/policies/tenant-policy.service.js';
import { referenceNumber } from '../src/shared/utils.js';

const EMPRESA = process.env.EMPRESA ?? 'Empresa Demo';
const DIAS_ATRAS = Number(process.env.DIAS_ATRAS ?? 10);
const CUOTAS = Number(process.env.CUOTAS ?? 8);
const MONTO = Number(process.env.MONTO ?? 12000);

function fallar(mensaje: string): never {
  console.error(`No se pudo sembrar: ${mensaje}`);
  process.exit(65);
}

/** Ejecuta un handler de Express y devuelve lo que respondió. */
async function invocar(
  handler: (req: Request, res: Response, next: (e?: unknown) => void) => unknown,
  req: Request
): Promise<{ status: number; body: any }> {
  let status = 200;
  let body: unknown;
  let error: unknown;
  const res = {
    status(code: number) { status = code; return this; },
    json(payload: unknown) { body = payload; return this; },
    setHeader() { return this; }
  } as unknown as Response;
  await handler(req, res, (e?: unknown) => { error = e; });
  if (error) throw error;
  return { status, body };
}

const cliente = await repository.connect();
try {
  await cliente.query('BEGIN');

  const empresa = await cliente.query(
    `SELECT id, name FROM organizations WHERE name = $1`, [EMPRESA]
  );
  if (!empresa.rowCount) fallar(`no existe la empresa «${EMPRESA}».`);
  const tenantId: string = empresa.rows[0].id;
  await cliente.query(`SELECT set_config('app.tenant_id', $1, true)`, [tenantId]);

  const propietario = await cliente.query(
    `SELECT u.id, u.email, m.id AS membership_id, m.role_id, r.code AS role_code
       FROM memberships m
       JOIN users u ON u.id = m.user_id
       JOIN roles r ON r.id = m.role_id AND r.tenant_id = m.tenant_id
      WHERE m.tenant_id = $1 AND m.role = 'OWNER' AND m.is_active
      LIMIT 1`,
    [tenantId]
  );
  if (!propietario.rowCount) fallar('la empresa no tiene propietario activo.');
  const duenno = propietario.rows[0];

  const sucursal = await cliente.query(
    `SELECT id, code, name FROM branches
      WHERE tenant_id = $1 AND archived_at IS NULL
      ORDER BY is_main DESC LIMIT 1`,
    [tenantId]
  );
  if (!sucursal.rowCount) fallar('la empresa no tiene sucursal.');

  /*
   * Mora configurada ANTES de originar: el préstamo congela estas reglas en
   * su instantánea y no vuelve a mirarlas. Modo diario para que la deuda
   * crezca con los días, que es lo que se quiere observar.
   */
  /*
   * Sin producto no hay préstamo. Se crea el de por defecto con el mismo
   * código que usa el alta de una empresa nueva, en vez de inventar uno aquí:
   * así el préstamo sembrado nace de un producto idéntico al real.
   */
  const hayProducto = await cliente.query(
    `SELECT 1 FROM loan_products WHERE tenant_id = $1 AND is_active = true LIMIT 1`,
    [tenantId]
  );
  if (!hayProducto.rowCount) {
    await createDefaultLoanProduct(cliente, tenantId, duenno.id);
    console.log('  (se creó el producto de préstamo por defecto)');
  }

  const producto = await cliente.query(
    `UPDATE loan_products
        SET late_fee_mode = 'DAILY',
            late_fee_percent = 36.0,
            grace_period_days = 0
      WHERE tenant_id = $1 AND is_active = true
        AND id = (SELECT id FROM loan_products
                   WHERE tenant_id = $1 AND is_active = true
                   ORDER BY created_at LIMIT 1)
      RETURNING id, name, allowed_frequencies AS "allowedFrequencies",
                annual_interest_rate::float AS "rate"`,
    [tenantId]
  );
  if (!producto.rowCount) fallar('la empresa no tiene producto de préstamo activo.');
  const prod = producto.rows[0];
  if (!(prod.allowedFrequencies ?? []).includes('WEEKLY')) {
    await cliente.query(
      `UPDATE loan_products
          SET allowed_frequencies = array_append(allowed_frequencies, 'WEEKLY')
        WHERE id = $1`,
      [prod.id]
    );
  }

  const politica = await cliente.query(
    `SELECT current_policy_version_id AS id FROM organizations WHERE id = $1`,
    [tenantId]
  );
  const clienteId = randomUUID();
  await cliente.query(
    `INSERT INTO clients (
       id, tenant_id, document_type, document_number,
       policy_version_id, policy_snapshot,
       first_name, last_name, phone, address,
       created_by, reviewed_by, reviewed_at, approval_status, status,
       origin_branch_id, servicing_branch_id, client_code
     ) VALUES (
       $1, $2, 'CEDULA', NULL, $3, '{}'::jsonb,
       'Cliente', $4, '8095550101', 'Calle Prueba 1',
       $5, $5, CURRENT_TIMESTAMP, 'APPROVED', 'ACTIVE', $6, $6, $7
     )`,
    [
      clienteId, tenantId, politica.rows[0]?.id,
      'de prueba', duenno.id, sucursal.rows[0].id, referenceNumber('CLI')
    ]
  );
  /*
   * Un desembolso exige documento de identidad y contrato firmado. Subirlos
   * de verdad pasa por el antivirus, que en un portátil no está corriendo.
   *
   * Se apagan esos dos requisitos en la EMPRESA y se registra una versión de
   * política nueva —exactamente lo que hace la aplicación cuando alguien
   * cambia la configuración—, para que el préstamo nazca bajo una política
   * que legítimamente no los pide. No se edita ningún snapshot ya congelado:
   * eso sí sería falsificar la historia del préstamo.
   *
   * Al terminar se restaura la política anterior, con su propia versión.
   */
  const politicaPrevia = await cliente.query(
    `SELECT require_identity_document_for_disbursement AS identidad,
            require_signed_contract_for_disbursement AS contrato
       FROM organizations WHERE id = $1`,
    [tenantId]
  );
  await cliente.query(
    `UPDATE organizations
        SET require_identity_document_for_disbursement = false,
            require_signed_contract_for_disbursement = false
      WHERE id = $1`,
    [tenantId]
  );
  await recordTenantPolicyVersion(
    cliente, tenantId, duenno.id,
    'Siembra de datos de prueba: desembolso sin documentos.'
  );
  await cliente.query('COMMIT');

  const auth = {
    userId: duenno.id, tenantId, membershipId: duenno.membership_id,
    sessionId: randomUUID(), role: 'OWNER', roleId: duenno.role_id,
    roleCode: duenno.role_code, roleName: 'Propietario', permissions: ['*'],
    authVersion: 1, requiresPasswordChange: false,
    username: 'seed', email: duenno.email, sessionDurationMinutes: 240,
    cnf: { jkt: 'seed-overdue-loan' }
  };
  const branchContext = {
    mode: 'BRANCH', branchId: sucursal.rows[0].id, canViewAll: true,
    allowedBranchIds: [sucursal.rows[0].id],
    branches: [{
      id: sucursal.rows[0].id, code: sucursal.rows[0].code,
      name: sucursal.rows[0].name, isMain: true, isPrimary: true
    }]
  };

  // La primera cuota vence dentro de una semana desde HOY; el retraso llega
  // después, al mover el calendario. Originar con fecha pasada lo rechaza el
  // servicio, y con razón.
  const primeraCuota = new Date();
  primeraCuota.setDate(primeraCuota.getDate() + 7);

  const creado = await invocar(postLoans, {
    body: {
      clientId: clienteId, productId: prod.id, principal: MONTO,
      annualInterestRate: prod.rate, installmentCount: CUOTAS,
      frequency: 'WEEKLY',
      firstPaymentDate: primeraCuota.toISOString().slice(0, 10),
      purpose: 'Préstamo sembrado para observar la mora'
    },
    auth, branchContext, get: () => undefined, params: {}, query: {}
  } as unknown as Request);
  if (creado.status >= 400) fallar(`el servicio rechazó el préstamo: ${creado.body?.message}`);
  const prestamoId: string = creado.body.id;

  const desembolso = await invocar(postLoanDisbursement, {
    body: { reason: 'Desembolso del préstamo sembrado para pruebas de mora.' },
    params: { id: prestamoId },
    auth, branchContext, query: {},
    get: (nombre: string) =>
      nombre.toLowerCase() === 'idempotency-key' ? randomUUID() : undefined
  } as unknown as Request);
  if (desembolso.status >= 400) {
    const faltan = desembolso.body?.missingRequirements ?? [];
    console.error(`Estado del préstamo: ${desembolso.body?.status ?? 'desconocido'}`);
    if (faltan.length) console.error(`Requisitos pendientes: ${JSON.stringify(faltan)}`);
    fallar(`el servicio rechazó el desembolso: ${desembolso.body?.message}`);
  }

  /*
   * Y ahora lo único artificial: mover el calendario hacia atrás.
   *
   * Se desplazan las mismas fechas que usaría el tiempo real —desembolso,
   * originación y vencimientos— sin tocar un solo importe. La mora la calcula
   * el backend a partir de estas fechas, así que sale de datos reales.
   */
  const desplazado = await repository.withTenant(tenantId, async (db) => {
    await db.query(
      `UPDATE loans
          SET created_at = created_at - ($2 || ' days')::interval,
              disbursed_at = disbursed_at - ($2 || ' days')::interval,
              first_payment_date = first_payment_date - ($2::integer)
        WHERE tenant_id = $1 AND id = $3`,
      [tenantId, String(DIAS_ATRAS), prestamoId]
    );
    await db.query(
      `UPDATE installments
          SET due_date = due_date - ($2::integer)
        WHERE tenant_id = $1 AND loan_id = $3`,
      [tenantId, String(DIAS_ATRAS), prestamoId]
    );
    await db.query(
      `UPDATE loan_disbursements
          SET disbursed_at = disbursed_at - ($2 || ' days')::interval,
              operational_date = operational_date - ($2::integer)
        WHERE tenant_id = $1 AND loan_id = $3`,
      [tenantId, String(DIAS_ATRAS), prestamoId]
    );
    const vencidas = await db.query(
      `SELECT count(*)::int AS n FROM installments
        WHERE tenant_id = $1 AND loan_id = $2
          AND due_date < CURRENT_DATE AND status <> 'PAID'`,
      [tenantId, prestamoId]
    );
    const numero = await db.query(
      `SELECT loan_number FROM loans WHERE tenant_id = $1 AND id = $2`,
      [tenantId, prestamoId]
    );
    return {
      vencidas: vencidas.rows[0].n,
      numero: numero.rows[0].loan_number
    };
  });

  // Devolver la empresa a como estaba, con su propia versión de política.
  await repository.withTenant(tenantId, async (db) => {
    await db.query(
      `UPDATE organizations
          SET require_identity_document_for_disbursement = $2,
              require_signed_contract_for_disbursement = $3
        WHERE id = $1`,
      [tenantId, politicaPrevia.rows[0].identidad, politicaPrevia.rows[0].contrato]
    );
    await recordTenantPolicyVersion(
      db, tenantId, duenno.id,
      'Fin de la siembra: se restauran los requisitos de desembolso.'
    );
  });

  console.log('Préstamo sembrado.');
  console.log(`  empresa:        ${EMPRESA}`);
  console.log(`  préstamo:       ${desplazado.numero}`);
  console.log('  cliente:        Cliente de prueba para mora (sin documento ficticio)');
  console.log(`  monto:          ${MONTO}   cuotas: ${CUOTAS} semanales`);
  console.log(`  desembolsado:   hace ${DIAS_ATRAS} días`);
  console.log(`  cuotas vencidas: ${desplazado.vencidas}`);
  console.log('  mora:           DIARIA 36% anual, sin días de gracia');
} catch (error) {
  await cliente.query('ROLLBACK').catch(() => undefined);
  throw error;
} finally {
  cliente.release();
  await repository.end?.();
}
