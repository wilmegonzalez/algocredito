import type { PoolClient } from 'pg';

/**
 * Borra todo lo que una empresa dejó atrás y después la empresa.
 *
 * Las claves foráneas hacia `organizations` son RESTRICT a propósito: una
 * empresa no desaparece por accidente arrastrando su historial. Para una
 * prueba que no puede envolverse en una transacción —porque el código bajo
 * prueba abre sus propias conexiones— eso obliga a vaciar las tablas hijas
 * primero, y el orden depende de las dependencias entre ellas.
 *
 * En vez de fijar una lista, que se rompería con cada tabla nueva, se
 * repiten pasadas sobre todas las tablas con `tenant_id`, saltando las que
 * todavía tienen dependencias, hasta que una pasada completa no borre nada.
 */
export async function purgeTenant(
  client: PoolClient,
  tenantId: string
): Promise<void> {
  // Los savepoints que saltan las tablas bloqueadas exigen una transacción.
  await client.query('BEGIN');
  try {
    await client.query(
      `SELECT set_config('app.tenant_id', $1, false),
              set_config('app.branch_scope_enabled', 'true', false),
              set_config('app.branch_all', 'true', false),
              set_config('app.branch_ids', '', false)`,
      [tenantId]
    );
    await client.query(
      `SELECT set_config('app.credit_assessment_actor',
                     coalesce((SELECT user_id::text FROM memberships WHERE tenant_id=$1 LIMIT 1), ''), true),
              set_config('app.credit_assessment_portfolio','all',true),
              set_config('app.business_savings_guard_211','on',true),
              set_config('app.compliance_actor',
                     coalesce((SELECT m.user_id::text FROM memberships m JOIN roles r ON r.id=m.role_id
                       WHERE m.tenant_id=$1 AND r.is_owner LIMIT 1), ''), true)`,
      [tenantId]
    );
    // La empresa apunta a su política vigente y la política apunta a la
    // empresa: hay que soltar un extremo del ciclo antes de borrar nada.
    await client.query(
      `UPDATE organizations SET current_policy_version_id = NULL WHERE id = $1`,
      [tenantId]
    );
    const tables = await client.query<{ name: string }>(
      `SELECT table_name AS name
       FROM information_schema.columns c
       WHERE c.table_schema = 'public' AND c.column_name = 'tenant_id'
         AND EXISTS (SELECT 1 FROM information_schema.tables t
           WHERE (t.table_schema,t.table_name)=(c.table_schema,c.table_name) AND t.table_type='BASE TABLE')
       ORDER BY table_name`
    );
    /*
     * Los libros financieros son de solo añadir.
     *
     * Desde el upgrade 113 hay guardas que rechazan UPDATE y DELETE sobre los
     * movimientos de caja y bóveda, las entregas, los cierres y el inventario
     * de billetes: esa es exactamente la propiedad que se quiere, y significa
     * que una prueba no puede limpiar detrás de sí borrando filas.
     *
     * Vaciar la empresa de una base de pruebas es una operación
     * administrativa, no una corrección de historia, así que se sueltan las
     * guardas mientras dura y se vuelven a poner al terminar —también si algo
     * falla en medio—. Exige ser dueño de la tabla, que es el límite correcto:
     * esto no lo puede hacer una petición cualquiera de la aplicación.
     *
     * Y cuando el rol de la prueba NO es dueño —el arnés algoback-p0 corre
     * como un runtime restringido a propósito— no se sueltan: la empresa se
     * borra igual si no dejó libros, y si los dejó, el DELETE falla como
     * fallaría en producción. Solo se toman las tablas cuyo dueño es el rol.
     */
    const guarded = await client.query<{ name: string }>(
      `SELECT DISTINCT c.relname AS name
         FROM pg_trigger t
         JOIN pg_class c ON c.oid = t.tgrelid
         JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND NOT t.tgisinternal
          AND pg_get_userbyid(c.relowner) = current_user
        ORDER BY c.relname`
    );
    for (const table of guarded.rows) {
      await client.query(`ALTER TABLE ${table.name} DISABLE TRIGGER USER`);
    }
    // 197: las filas confidenciales de Cumplimiento solo las ve el oficial
    // designado. Vaciar la empresa (operación administrativa de prueba) quita
    // FORCE RLS a esas tablas mientras dura, solo si el rol es su dueño.
    const confidential = await client.query<{ name: string }>(
      `SELECT DISTINCT c.relname AS name FROM pg_policy p JOIN pg_class c ON c.oid = p.polrelid
        WHERE c.relnamespace = 'public'::regnamespace AND c.relforcerowsecurity
          AND pg_get_userbyid(c.relowner) = current_user
          AND pg_get_expr(p.polqual, p.polrelid) LIKE '%compliance_confidential_actor_197%'`
    );
    for (const table of confidential.rows) {
      await client.query(`ALTER TABLE ${table.name} NO FORCE ROW LEVEL SECURITY`);
    }

    // El hecho contable y su asiento se apuntan mutuamente (120): las claves
    // son diferibles y aquí se difieren para poder soltar el ciclo.
    await client.query('SET CONSTRAINTS ALL DEFERRED');
    // Préstamo → workout → documento firmado → préstamo es otro ciclo, con
    // claves que no se difieren: se suelta el extremo del préstamo.
    await client.query(
      'UPDATE loans SET workout_id = NULL WHERE tenant_id = $1 AND workout_id IS NOT NULL',
      [tenantId]
    );
    let pending = tables.rows.map((row) => row.name);
    while (pending.length > 0) {
      const blocked: string[] = [];
      for (const table of pending) {
        await client.query('SAVEPOINT purge_step');
        try {
          await client.query(
            `DELETE FROM ${table} WHERE tenant_id = $1`, [tenantId]
          );
          await client.query('RELEASE SAVEPOINT purge_step');
        } catch {
          await client.query('ROLLBACK TO SAVEPOINT purge_step');
          await client.query('RELEASE SAVEPOINT purge_step');
          blocked.push(table);
        }
      }
      // Sin progreso en una pasada entera no lo habrá en la siguiente. Se
      // repite el primer borrado atascado sin capturar el error para que
      // salga su causa real: si no, la limpieza terminaba en silencio y el
      // fallo aparecía después como una violación de clave foránea sobre
      // `organizations`, que no dice nada sobre qué tabla lo impidió.
      if (blocked.length === pending.length) {
        await client.query(
          `DELETE FROM ${blocked[0]} WHERE tenant_id = $1`, [tenantId]
        );
        break;
      }
      pending = blocked;
    }
    await client.query('DELETE FROM organizations WHERE id = $1', [tenantId]);
    // Las comprobaciones diferidas se ejecutan ahora: con eventos pendientes
    // PostgreSQL no deja volver a activar los disparadores.
    await client.query('SET CONSTRAINTS ALL IMMEDIATE');
    for (const table of guarded.rows) {
      await client.query(`ALTER TABLE ${table.name} ENABLE TRIGGER USER`);
    }
    for (const table of confidential.rows) {
      await client.query(`ALTER TABLE ${table.name} FORCE ROW LEVEL SECURITY`);
    }
    await client.query('COMMIT');
  } catch (error) {
    // El ROLLBACK devuelve los disparadores a su sitio junto con todo lo
    // demás: el ALTER TABLE es transaccional en PostgreSQL.
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  }
}
