/**
 * Actores técnicos del sistema (no son personas).
 *
 * El ejecutor de débitos automáticos (fase 2G, schema 171) registra los cobros
 * que el titular autorizó por mandato. Es un usuario global inactivo, sin
 * contraseña utilizable, con una membresía inactiva por empresa y un rol de
 * sistema sin permisos: las claves foráneas de auditoría y de pagos exigen que
 * el actor sea miembro de la empresa. No inicia sesión, no cuenta en el cupo de
 * usuarios y no aparece en Usuarios ni en Roles; su identidad en la base es
 * `account_autodebit_executor_171()`.
 */
export const AUTODEBIT_EXECUTOR_ID = 'a1710000-0000-4000-8000-000000000171';
export const AUTODEBIT_EXECUTOR_ROLE_CODE = 'SYSTEM_AUTODEBIT';

interface Queryable {
  query<R extends Record<string, unknown> = Record<string, unknown>>(text: string, values?: unknown[]): Promise<{ rows: R[] }>;
}

/** Usuario global del ejecutor: inactivo y con un hash que ninguna contraseña satisface. */
export async function ensureAutoDebitExecutor(db: Queryable) {
  await db.query(`INSERT INTO users(id, name, username, email, password_hash, is_active, must_change_password)
    VALUES($1, 'Débito automático (AlgoCrédito)', 'svc-autodebito-171', 'autodebito-171@service.invalid', '!autodebit-no-login', false, false)
    ON CONFLICT (id) DO NOTHING`, [AUTODEBIT_EXECUTOR_ID]);
}

/**
 * Membresía técnica del ejecutor en la empresa de la transacción: inactiva y con
 * un rol de sistema sin permisos. Solo existe para que auditoría y pagos
 * referencien a un miembro; no concede acceso ni cuenta en el cupo de usuarios.
 */
export async function ensureAutoDebitExecutorMembership(db: Queryable, tenantId: string) {
  const role = await db.query<{ id: string }>(`INSERT INTO roles(tenant_id, code, name, description, permissions, is_system, is_owner)
    VALUES($1, $2, 'Servicio de débito automático', 'Actor técnico de los débitos automáticos; no inicia sesión.', '{}'::text[], true, false)
    ON CONFLICT (tenant_id, code) DO UPDATE SET code = EXCLUDED.code RETURNING id`, [tenantId, AUTODEBIT_EXECUTOR_ROLE_CODE]);
  await db.query(`INSERT INTO memberships(tenant_id, user_id, role, role_id, is_active)
    VALUES($1, $2, 'CUSTOM', $3, false) ON CONFLICT (tenant_id, user_id) DO NOTHING`, [tenantId, AUTODEBIT_EXECUTOR_ID, role.rows[0]!.id]);
}

/**
 * Ejecutor de los intereses de ahorro (fase 3A, schema 173): devenga y acredita
 * los períodos regulares. Mismo patrón que el ejecutor de débitos automáticos
 * (usuario global inactivo, membresía inactiva, rol de sistema sin permisos);
 * su identidad en la base es `account_interest_executor_173()`.
 */
export const INTEREST_EXECUTOR_ID = 'a1730000-0000-4000-8000-000000000173';
export const INTEREST_EXECUTOR_ROLE_CODE = 'SYSTEM_INTEREST';

export const FEE_EXECUTOR_ID = 'a1880000-0000-4000-8000-000000000188';
export const FEE_EXECUTOR_ROLE_CODE = 'SYSTEM_FEES';

/** Actores técnicos que nunca aparecen en Usuarios ni sus roles en Roles. */
export const SYSTEM_ACTOR_IDS = [AUTODEBIT_EXECUTOR_ID, INTEREST_EXECUTOR_ID, FEE_EXECUTOR_ID] as const;
export const SYSTEM_ROLE_CODES = [AUTODEBIT_EXECUTOR_ROLE_CODE, INTEREST_EXECUTOR_ROLE_CODE, FEE_EXECUTOR_ROLE_CODE] as const;

export async function ensureInterestExecutor(db: Queryable) {
  await db.query(`INSERT INTO users(id, name, username, email, password_hash, is_active, must_change_password)
    VALUES($1, 'Intereses de ahorro (AlgoCrédito)', 'svc-intereses-173', 'intereses-173@service.invalid', '!interest-no-login', false, false)
    ON CONFLICT (id) DO NOTHING`, [INTEREST_EXECUTOR_ID]);
}

export async function ensureInterestExecutorMembership(db: Queryable, tenantId: string) {
  const role = await db.query<{ id: string }>(`INSERT INTO roles(tenant_id, code, name, description, permissions, is_system, is_owner)
    VALUES($1, $2, 'Servicio de intereses de ahorro', 'Actor técnico del devengo y la acreditación de intereses; no inicia sesión.', '{}'::text[], true, false)
    ON CONFLICT (tenant_id, code) DO UPDATE SET code = EXCLUDED.code RETURNING id`, [tenantId, INTEREST_EXECUTOR_ROLE_CODE]);
  await db.query(`INSERT INTO memberships(tenant_id, user_id, role, role_id, is_active)
    VALUES($1, $2, 'CUSTOM', $3, false) ON CONFLICT (tenant_id, user_id) DO NOTHING`, [tenantId, INTEREST_EXECUTOR_ID, role.rows[0]!.id]);
}

/** 188: ejecutor técnico de las comisiones de mantenimiento (mismo patrón que intereses). */
export async function ensureFeeExecutor(db: Queryable) {
  await db.query(`INSERT INTO users(id, name, username, email, password_hash, is_active, must_change_password)
    VALUES($1, 'Comisiones de cuentas (AlgoCrédito)', 'svc-comisiones-188', 'comisiones-188@service.invalid', '!fees-no-login', false, false)
    ON CONFLICT (id) DO NOTHING`, [FEE_EXECUTOR_ID]);
}

export async function ensureFeeExecutorMembership(db: Queryable, tenantId: string) {
  const role = await db.query<{ id: string }>(`INSERT INTO roles(tenant_id, code, name, description, permissions, is_system, is_owner)
    VALUES($1, $2, 'Servicio de comisiones de cuentas', 'Actor técnico del cobro de comisiones de mantenimiento; no inicia sesión.', '{}'::text[], true, false)
    ON CONFLICT (tenant_id, code) DO UPDATE SET code = EXCLUDED.code RETURNING id`, [tenantId, FEE_EXECUTOR_ROLE_CODE]);
  await db.query(`INSERT INTO memberships(tenant_id, user_id, role, role_id, is_active)
    VALUES($1, $2, 'CUSTOM', $3, false) ON CONFLICT (tenant_id, user_id) DO NOTHING`, [tenantId, FEE_EXECUTOR_ID, role.rows[0]!.id]);
}
