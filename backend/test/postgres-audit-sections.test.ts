import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import pg, { type PoolClient } from 'pg';
import { findAuditLogs } from '../src/modules/audit/audit.repository.js';
import { visibleAuditSections } from '../src/modules/audit/audit-sections.js';

const enabled = process.env.RUN_POSTGRES_TESTS === '1';
const connectionString = process.env.APP_TEST_DATABASE_URL
  ?? process.env.DATABASE_URL
  ?? 'postgresql://algocredito:algocredito_dev@localhost:5432/algocredito';
const databaseUrl = new URL(connectionString);
const { Pool } = pg;
const useLocalSocket = process.env.APP_TEST_USE_TCP !== '1'
  && ['localhost', '127.0.0.1', '::1'].includes(databaseUrl.hostname);
const poolOptions = useLocalSocket
  ? {
      host: '/tmp',
      port: Number(databaseUrl.port || 5432),
      database: databaseUrl.pathname.slice(1),
      user: decodeURIComponent(databaseUrl.username),
      password: decodeURIComponent(databaseUrl.password)
    }
  : { connectionString };

const FILTROS = {
  page: 1, limit: 50, action: '', entityType: '', result: '' as const,
  actorId: '', search: '', from: '', to: '', group: '' as const,
  section: '' as const, branchId: ''
};

async function contexto(client: PoolClient, tenantId: string) {
  await client.query(
    `SELECT set_config('app.tenant_id', $1, false),
            set_config('app.branch_scope_enabled', 'false', false)`,
    [tenantId]
  );
}

/*
 * Lo que se comprueba aquí no es cómo se ve la auditoría, sino que no se pueda
 * leer lo que no toca. Esconder una pestaña no impide pedir sus eventos, y los
 * de seguridad son los accesos y las credenciales de toda la empresa.
 */
test('PostgreSQL: las secciones de auditoría recortan la consulta, no solo la pantalla', {
  skip: !enabled
}, async () => {
  const pool = new Pool({ ...poolOptions, max: 2 });
  const client = await pool.connect();
  await client.query('BEGIN');
  try {
    const tenant = await client.query(
      `INSERT INTO organizations (name, slug) VALUES ($1, $2) RETURNING id`,
      ['Auditoría de prueba', `auditoria-${randomUUID().slice(0, 8)}`]
    );
    const tenantId = tenant.rows[0].id as string;
    await contexto(client, tenantId);

    const usuario = await client.query(
      `INSERT INTO users (name, username, email, password_hash)
       VALUES ($1, $2, $3, 'x') RETURNING id`,
      [
        'Auditor de prueba',
        `auditor.${randomUUID().slice(0, 8)}`,
        `auditor.${randomUUID().slice(0, 8)}@example.com`
      ]
    );
    const userId = usuario.rows[0].id as string;
    /*
     * El registro exige que quien actúa pertenezca a la empresa: sin la
     * membresía, `audit_logs` rechaza la fila. Es justo la garantía que impide
     * que un evento se atribuya a alguien de otra empresa.
     */
    const rolId = randomUUID();
    await client.query(
      `INSERT INTO roles (id, tenant_id, code, name, permissions, is_system, is_owner)
       VALUES ($1, $2, 'OWNER', 'Propietario', ARRAY['*']::text[], true, true)`,
      [rolId, tenantId]
    );
    await client.query(
      `INSERT INTO memberships (tenant_id, user_id, role, role_id, operational_type)
       VALUES ($1, $2, 'OWNER', $3, 'GENERAL')`,
      [tenantId, userId, rolId]
    );

    const eventos: Array<[string, string]> = [
      ['LOAN_DISBURSED', 'loan'],
      ['LOAN_LATE_FEE_WAIVED', 'loan'],
      ['LOGIN_SUCCESS', 'user'],
      ['PASSWORD_CHANGED', 'user'],
      ['MEMBER_ADDED', 'membership'],
      ['SESSION_REFRESHED', 'auth_session']
    ];
    for (const [action, entityType] of eventos) {
      await client.query(
        `INSERT INTO audit_logs (tenant_id, user_id, action, entity_type, entity_id, metadata)
         VALUES ($1, $2, $3, $4, $5, '{}'::jsonb)`,
        [tenantId, userId, action, entityType, randomUUID()]
      );
    }

    const sembradas = new Set(eventos.map(([accion]) => accion));
    const soloAuditoria = visibleAuditSections(['audit.view']);
    const conSeguridad = visibleAuditSections(['audit.view', 'audit.security.view']);
    const todo = visibleAuditSections(['*']);

    const financiera = await findAuditLogs(
      client, tenantId, FILTROS, '', '', soloAuditoria
    );
    const acciones = financiera.items.map((fila: any) => fila.action).sort();
    assert.deepEqual(
      acciones.filter((accion: string) => sembradas.has(accion)),
      ['LOAN_DISBURSED', 'LOAN_LATE_FEE_WAIVED', 'MEMBER_ADDED'],
      'quien solo audita operaciones no puede leer accesos ni ruido de plataforma'
    );

    /*
     * Y pedir la sección explícitamente tampoco la abre: el permiso se aplica
     * antes que el filtro, no después.
     */
    const intentando = await findAuditLogs(
      client, tenantId, { ...FILTROS, section: 'SECURITY' }, '', '', soloAuditoria
    );
    assert.equal(
      intentando.items.length, 0,
      'pedir la sección de seguridad sin permiso no puede devolver nada'
    );
    assert.equal(intentando.summary.securitySectionEvents, 0);

    const seguridad = await findAuditLogs(
      client, tenantId, { ...FILTROS, section: 'SECURITY' }, '', '', conSeguridad
    );
    assert.deepEqual(
      seguridad.items.map((fila: any) => fila.action).sort(),
      ['LOGIN_SUCCESS', 'PASSWORD_CHANGED']
    );

    /*
     * Las cifras de las pestañas se cuentan con el mismo recorte que el
     * listado. Una pestaña que anuncie eventos que al abrirla no aparecen es
     * peor que no tener pestañas.
     */
    const completo = await findAuditLogs(client, tenantId, FILTROS, '', '', todo);
    /*
     * Se cuentan los eventos sembrados, no el total: crear la empresa deja
     * además sus propios registros —la asignación automática de sucursal, por
     * ejemplo— y fijar un total exacto haría que esta prueba se rompiera cada
     * vez que el alta de una empresa registre algo nuevo.
     */
    const porSeccion = (seccion: string) => completo.items
      .filter((fila: any) => sembradas.has(fila.action) && fila.section === seccion)
      .map((fila: any) => fila.action).sort();
    assert.deepEqual(porSeccion('INTERNAL'), ['LOAN_DISBURSED', 'LOAN_LATE_FEE_WAIVED']);
    assert.deepEqual(porSeccion('SECURITY'), ['LOGIN_SUCCESS', 'PASSWORD_CHANGED']);
    assert.deepEqual(porSeccion('ADMIN'), ['MEMBER_ADDED']);
    assert.deepEqual(porSeccion('SYSTEM'), ['SESSION_REFRESHED']);
    // Y el resumen cuadra con lo que el listado enseña, sección por sección.
    assert.equal(
      completo.summary.internalEvents
        + completo.summary.securitySectionEvents
        + completo.summary.adminEvents
        + completo.summary.systemEvents,
      completo.summary.total,
      'las cuatro pestañas tienen que sumar el total: ningún evento se pierde'
    );

    // El ruido de plataforma existe, pero vive en su propia sección.
    const sistema = await findAuditLogs(
      client, tenantId, { ...FILTROS, section: 'SYSTEM' }, '', '', todo
    );
    assert.equal(
      sistema.items.every((fila: any) => fila.section === 'SYSTEM'), true
    );
    assert.equal(
      sistema.items.some((fila: any) => fila.action === 'SESSION_REFRESHED'), true
    );

    /*
     * Las opciones de los desplegables se calculan dentro de la sección: una
     * acción de otra sección siempre devolvería cero resultados.
     */
    assert.deepEqual(
      seguridad.options.actions.filter((accion: string) => sembradas.has(accion)),
      ['LOGIN_SUCCESS', 'PASSWORD_CHANGED']
    );
    assert.equal(
      financiera.options.actions.includes('LOGIN_SUCCESS'), false,
      'no se ofrecen acciones que esta persona no puede ver'
    );
  } finally {
    await client.query('ROLLBACK').catch(() => undefined);
    client.release();
    await pool.end();
  }
});
