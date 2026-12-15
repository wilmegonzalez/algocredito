import assert from 'node:assert/strict';
import test from 'node:test';

/**
 * Auditoría de seguridad 2026-10-31: frontera entre el runtime público y las
 * autoridades de plataforma, comprobada con el rol runtime real (no dueño, sin
 * BYPASSRLS) que prepara deployment/tests/postgres-complete.test.sh. Ninguna
 * sentencia afecta filas: el privilegio se evalúa antes de leer o escribir.
 */
const enabled = process.env.RUN_POSTGRES_TESTS === '1';
const runtimeUrl = process.env.ACCOUNTS_RUNTIME_DATABASE_URL;
const ownerUrl = process.env.APP_TEST_DATABASE_URL ?? process.env.DATABASE_URL;

/** Funciones SECURITY DEFINER que el runtime puede ejecutar a propósito; cualquier otra es un hallazgo. */
const RUNTIME_DEFINER_ALLOWLIST = new Set([
  'accounting_entry_mark_reversed_124(uuid,uuid,uuid)',
  'accounting_period_blockers_124(uuid,uuid)',
  'accounting_period_close_124(uuid,uuid,uuid,character varying)',
  'accounting_period_for_date_124(uuid,date)',
  'accounting_period_reopen_124(uuid,uuid,uuid,character varying)',
  'accounting_period_soft_close_139(uuid,uuid,uuid,character varying)',
  'accounting_period_soft_reopen_139(uuid,uuid,uuid,character varying)',
  'accounting_settings_fiscal_year_139()',
  'audit_erase_client_147(uuid)',
  'audit_purge_expired_147(uuid)',
  // K6.1: the canonical worker receives only a scoped eligibility result.
  'business_savings_mandate_ok_211(uuid,uuid,uuid,uuid,numeric,text)',
  // Predicado de RLS sobre stored_files; evalúa el tenant y el oficial vigente.
  'compliance_investigation_file_visible_202(uuid,text)',
  // Both commands require a live actor, branch scope and the authorized request/order.
  'external_interest_reservation_command_226(uuid,uuid,uuid,uuid,timestamp with time zone,text)',
  'interest_bank_simulate_227(uuid,uuid,uuid,uuid,text)',
  'platform_installation_id_161()'
]);

test('frontera de autoridad de plataforma frente al runtime público', { skip: !enabled }, async (t) => {
  assert.equal(process.env.APP_TEST_DISPOSABLE_DATABASE, '1');
  assert.ok(runtimeUrl, 'Se requiere el runtime restringido del arnés');
  const { default: pg } = await import('pg');
  const owner = new pg.Client({ connectionString: ownerUrl });
  const runtime = new pg.Client({ connectionString: runtimeUrl });
  await owner.connect(); await runtime.connect();
  t.after(async () => { await owner.end(); await runtime.end(); });
  const runtimeRole = (await runtime.query('SELECT current_user AS role')).rows[0].role as string;
  const tenant = '00000000-0000-4000-8000-000000000180';
  const denied = /permission denied/;

  await t.test('el runtime no es dueño, superusuario, BYPASSRLS ni miembro de un rol elevado', async () => {
    const row = (await owner.query(`SELECT r.rolsuper,r.rolbypassrls,r.rolcreaterole,r.rolcreatedb,
        EXISTS(SELECT 1 FROM pg_auth_members m WHERE m.member=r.oid) AS member,
        EXISTS(SELECT 1 FROM pg_class c WHERE c.relnamespace='public'::regnamespace AND pg_has_role(r.rolname,c.relowner,'MEMBER')) AS owns
      FROM pg_roles r WHERE r.rolname=$1`, [runtimeRole])).rows[0];
    assert.deepEqual(row, { rolsuper: false, rolbypassrls: false, rolcreaterole: false, rolcreatedb: false, member: false, owns: false });
  });

  await t.test('no ejecuta el contrato de decisión institucional aunque falsifique la identidad administrativa', async () => {
    await runtime.query('BEGIN');
    try {
      await runtime.query(`SELECT set_config('app.tenant_id',$1,true),set_config('app.admin_actor_id',$1,true),
        set_config('app.admin_actor_roles','["SUPERADMIN"]',true)`, [tenant]);
      await assert.rejects(runtime.query('SELECT platform_admin_institution_decision_179($1,$1,$2,1,$1,$3)',
        [tenant, 'APPROVE', 'Autoaprobación desde el runtime público']), { message: denied });
    } finally { await runtime.query('ROLLBACK'); }
    for (const fn of ['platform_admin_institution_decision_179(uuid,uuid,text,integer,uuid,text)', 'admin_integration_memberships_179()',
      'admin_integration_audit_179()', 'platform_admin_pending_institution_links_178(integer,integer)', 'platform_admin_tenant_counts_178()',
      'account_authorization_import_161(uuid,text,varchar,char,varchar,varchar)']) {
      const exists = (await owner.query('SELECT to_regprocedure($1) IS NOT NULL AS ok', [fn])).rows[0].ok;
      if (!exists) continue;
      assert.equal((await owner.query("SELECT has_function_privilege($1,$2,'EXECUTE') AS ok", [runtimeRole, fn])).rows[0].ok, false, fn);
    }
  });

  await t.test('no escribe las columnas de revisión de plataforma de una vinculación', async () => {
    for (const column of ['reviewed_by_platform', 'review_reason', 'reviewed_at', 'ended_by_platform', 'tax_id', 'legal_name', 'document_ids', 'requested_by']) {
      assert.equal((await owner.query("SELECT has_column_privilege($1,'account_institution_links',$2,'UPDATE') AS ok", [runtimeRole, column])).rows[0].ok, false, column);
    }
    for (const column of ['status', 'ended_by', 'end_reason', 'version']) {
      assert.equal((await owner.query("SELECT has_column_privilege($1,'account_institution_links',$2,'UPDATE') AS ok", [runtimeRole, column])).rows[0].ok, true, column);
    }
    await assert.rejects(runtime.query(`UPDATE account_institution_links SET status='APPROVED',reviewed_by_platform=gen_random_uuid(),
      review_reason='Autoaprobación',version=version+1 WHERE false`), { message: denied });
    await assert.rejects(runtime.query(`UPDATE account_institution_links SET status='REVOKED',ended_by_platform=gen_random_uuid(),
      end_reason='Revocación falsa',version=version+1 WHERE false`), { message: denied });
    await assert.rejects(runtime.query('DELETE FROM account_institution_links WHERE false'), { message: denied });
    await assert.rejects(runtime.query('UPDATE account_institution_link_events SET tenant_id=tenant_id WHERE false'), { message: denied });
  });

  await t.test('no fabrica autorizaciones regulatorias, catálogos ni la identidad de instalación', async () => {
    await assert.rejects(runtime.query('INSERT INTO account_signed_authorizations SELECT * FROM account_signed_authorizations WHERE false'), { message: denied });
    await assert.rejects(runtime.query('UPDATE account_signed_authorizations SET tenant_id=tenant_id WHERE false'), { message: denied });
    await assert.rejects(runtime.query('UPDATE platform_installation_identity SET installation_id=installation_id WHERE false'), { message: denied });
    await assert.rejects(runtime.query('SELECT 1 FROM interest_bank_sim_key_227 WHERE false'), { message: denied });
    await assert.rejects(runtime.query('UPDATE account_movement_types SET code=code WHERE false'), { message: denied });
    for (const table of ['account_type_declarations', 'account_enablement_documents', 'tenant_operator_versions']) {
      assert.equal((await owner.query("SELECT has_table_privilege($1,$2,'UPDATE') OR has_table_privilege($1,$2,'DELETE') AS ok", [runtimeRole, table])).rows[0].ok, false, table);
    }
  });

  await t.test('no usa el puente Admin ni existen identidades del panel en la base principal', async () => {
    for (const table of ['admin_integration_receipts', 'admin_security_interlocks', 'admin_security_interlock_closures']) {
      await assert.rejects(runtime.query(`SELECT 1 FROM ${table} LIMIT 1`), { message: denied }, table);
    }
    const panel = (await owner.query(`SELECT count(*)::int AS n FROM unnest(ARRAY['platform_admin_users','platform_admin_sessions',
      'platform_admin_requests','platform_admin_audit_log','platform_admin_role_grants']) t WHERE to_regclass('public.'||t) IS NOT NULL`)).rows[0].n;
    assert.equal(panel, 0);
  });

  await t.test('toda función SECURITY DEFINER ejecutable por el runtime está inventariada y fija search_path', async () => {
    const rows = (await owner.query(`SELECT p.oid::regprocedure::text AS fn,
        EXISTS(SELECT 1 FROM unnest(coalesce(p.proconfig,'{}')) c WHERE c LIKE 'search_path=%') AS fixed
      FROM pg_proc p WHERE p.pronamespace='public'::regnamespace AND p.prosecdef
        AND has_function_privilege($1,p.oid,'EXECUTE') ORDER BY 1`, [runtimeRole])).rows as Array<{ fn: string; fixed: boolean }>;
    assert.deepEqual(rows.filter(r => !RUNTIME_DEFINER_ALLOWLIST.has(r.fn)).map(r => r.fn), []);
    assert.deepEqual(rows.filter(r => !r.fixed).map(r => r.fn), []);
    // Las rutinas propias del esquema pierden el EXECUTE por defecto tras restaurar sin ACL.
    const publicRoutines = (await owner.query(`SELECT p.oid::regprocedure::text AS fn FROM pg_proc p
      WHERE p.pronamespace='public'::regnamespace AND p.prokind IN ('f','a','w')
        AND NOT EXISTS (SELECT 1 FROM pg_depend d
          WHERE d.classid='pg_proc'::regclass AND d.objid=p.oid AND d.deptype='e')
        AND EXISTS(SELECT 1 FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a WHERE a.grantee=0 AND a.privilege_type='EXECUTE')`)).rows;
    assert.deepEqual(publicRoutines, []);
  });

  await t.test('la reserva y el simulador de intereses exigen un expediente y autoridad del mismo tenant', async () => {
    await runtime.query('BEGIN');
    try {
      await runtime.query("SELECT set_config('app.tenant_id', $1, true)", [tenant]);
      const foreign = '00000000-0000-4000-8000-000000000181';
      await assert.rejects(runtime.query(
        'SELECT external_interest_reservation_command_226($1,$1,$1,$1,NULL,NULL)', [foreign]
      ), /EXTERNAL_INTEREST_FORBIDDEN_226/);
      await runtime.query('ROLLBACK');
      await runtime.query('BEGIN');
      await runtime.query("SELECT set_config('app.tenant_id', $1, true)", [tenant]);
      await assert.rejects(runtime.query(
        "SELECT interest_bank_simulate_227($1,$1,$1,$1,'CONFIRMED')", [foreign]
      ), /BANK_INTEREST_FORBIDDEN_227/);
    } finally {
      await runtime.query('ROLLBACK');
    }
  });
});
