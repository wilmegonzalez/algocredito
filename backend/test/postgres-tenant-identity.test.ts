import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import type { PoolClient } from 'pg';
import { assertSchemaIncludes } from './helpers/schema-version.js';
import { purgeTenant } from './helpers/purge-tenant.js';

/**
 * Invariantes de PostgreSQL (133) sobre la identidad del titular:
 *
 *   - una identidad declarada cumple PERSON→CEDULA / COMPANY→RNC, con el
 *     número válido y solo en dígitos; las combinaciones imposibles, el
 *     documento vacío y el formato sin normalizar se rechazan en la base;
 *   - una identidad declarada es única en el sistema; los tenants anteriores
 *     (sin declaración) conservan sus datos tal cual, incluso duplicados o
 *     con guiones, y siguen pudiendo quedarse «sin identificación».
 *
 * Todo se ejecuta con el rol runtime real, sin BYPASSRLS.
 */
const enabled = process.env.RUN_POSTGRES_TESTS === '1';

test('PostgreSQL 133: identidad declarada del titular', { skip: !enabled }, async (t) => {
  const { pool } = await import('../src/core/database/database.js');
  const created: string[] = [];
  const setup = await pool.connect();
  try { await assertSchemaIncludes(setup, 133); } finally { setup.release(); }
  t.after(async () => {
    const cleanup = await pool.connect();
    try { for (const tenant of created) await purgeTenant(cleanup, tenant); }
    finally { cleanup.release(); await pool.end(); }
  });

  async function insert(client: PoolClient, input: {
    entity: 'PERSON' | 'COMPANY'; type: 'CEDULA' | 'RNC' | null; number: string | null; declared: boolean; legalName?: string | null;
  }): Promise<string> {
    const id = randomUUID();
    await client.query(
      `INSERT INTO organizations (id, name, slug, legal_name, entity_type, tax_id_type, tax_id, currency, timezone, identity_declared_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'DOP', 'America/Santo_Domingo', CASE WHEN $8::boolean THEN now() END)`,
      [id, `Identidad ${id.slice(0, 8)}`, `identidad-${id}`, input.legalName === undefined ? `Titular ${id.slice(0, 8)}` : input.legalName,
        input.entity, input.type, input.number, input.declared]
    );
    created.push(id);
    return id;
  }
  const rejects = (client: PoolClient, input: Parameters<typeof insert>[1], reason: string) =>
    assert.rejects(insert(client, input), (error: any) => {
      // Cada rechazo viene de la base, con el nombre de la regla que lo produjo.
      return String(error.constraint ?? error.message).includes(reason);
    }, `debería rechazarse: ${JSON.stringify(input)}`);

  const client = await pool.connect();
  try {
    // --- Declaradas válidas: PERSON+CEDULA y COMPANY+RNC, en dígitos. ---------------
    const person = await insert(client, { entity: 'PERSON', type: 'CEDULA', number: '00112345673', declared: true });
    const company = await insert(client, { entity: 'COMPANY', type: 'RNC', number: '130862346', declared: true });
    assert.ok(person && company);

    // --- Combinaciones imposibles y datos incompletos: rechazo en la base. ---------
    const coherent = 'organizations_identity_declared_coherent_133';
    await rejects(client, { entity: 'PERSON', type: 'RNC', number: '130862354', declared: true }, coherent);
    await rejects(client, { entity: 'COMPANY', type: 'CEDULA', number: '40200000004', declared: true }, coherent);
    await rejects(client, { entity: 'PERSON', type: 'CEDULA', number: null, declared: true }, coherent);
    await rejects(client, { entity: 'PERSON', type: 'CEDULA', number: '', declared: true }, 'organizations');
    await rejects(client, { entity: 'COMPANY', type: null, number: null, declared: true }, coherent);
    // Sin normalizar (guiones) no entra como declarada: la aplicación normaliza antes.
    await rejects(client, { entity: 'PERSON', type: 'CEDULA', number: '402-0000000-4', declared: true }, coherent);
    // Verificador inválido: tampoco.
    await rejects(client, { entity: 'PERSON', type: 'CEDULA', number: '40200000005', declared: true }, 'organizations');
    await rejects(client, { entity: 'COMPANY', type: 'RNC', number: '130862347', declared: true }, 'organizations');
    // Razón social vacía en una declarada: no.
    await rejects(client, { entity: 'COMPANY', type: 'RNC', number: '130862362', declared: true, legalName: '' }, coherent);

    // --- Unicidad: una identidad declarada pertenece a un solo tenant. ------------
    await rejects(client, { entity: 'COMPANY', type: 'RNC', number: '130862346', declared: true }, 'organizations_declared_identity_unique_133');
    await rejects(client, { entity: 'PERSON', type: 'CEDULA', number: '00112345673', declared: true }, 'organizations_declared_identity_unique_133');

    // --- Legacy: sin declaración todo sigue como estaba. -----------------------------
    const legacyNone = await insert(client, { entity: 'COMPANY', type: null, number: null, declared: false });
    const legacyHyphen = await insert(client, { entity: 'COMPANY', type: 'RNC', number: '130-86234-6', declared: false });
    const legacyDuplicate = await insert(client, { entity: 'COMPANY', type: 'RNC', number: '130862346', declared: false });
    const legacyPersonRnc = await insert(client, { entity: 'PERSON', type: 'RNC', number: '130862354', declared: false });
    assert.ok(legacyNone && legacyHyphen && legacyDuplicate && legacyPersonRnc, 'los datos históricos se preservan sin backfill');
    // Y un legacy puede seguir editándose, incluso a «sin identificación».
    await client.query(`UPDATE organizations SET tax_id_type = NULL, tax_id = NULL WHERE id = $1`, [legacyHyphen]);

    // --- Una declarada sin facturación aún puede corregirse; nunca perder la identidad. --
    await client.query(`UPDATE organizations SET tax_id = '40200000004' WHERE id = $1`, [person]);
    await assert.rejects(
      client.query(`UPDATE organizations SET tax_id_type = NULL, tax_id = NULL WHERE id = $1`, [person]),
      (error: any) => error.constraint === coherent
    );

    // --- Con AlgoBack provisionado, la identidad queda bloqueada en la base. --------
    await client.query(`SELECT set_config('app.tenant_id', $1, false)`, [company]);
    await client.query(
      `INSERT INTO algoback_tenant_links (tenant_id, external_reference, algoback_tenant_id, provisioning_status)
       VALUES ($1, $1, 71999, 'TENANT_CREATED')`, [company]
    );
    for (const change of [
      `UPDATE organizations SET tax_id = '130862354' WHERE id = $1`,
      `UPDATE organizations SET entity_type = 'PERSON', tax_id_type = 'CEDULA', tax_id = '40200000004' WHERE id = $1`,
      `UPDATE organizations SET identity_declared_at = NULL WHERE id = $1`
    ]) {
      await assert.rejects(client.query(change, [company]), (error: any) => String(error.message).includes('TENANT_IDENTITY_LOCKED_133'));
    }
    // El resto del perfil no está bloqueado.
    await client.query(`UPDATE organizations SET address = 'Calle 1' WHERE id = $1`, [company]);
    const after = await client.query(`SELECT entity_type, tax_id_type, tax_id FROM organizations WHERE id = $1`, [company]);
    assert.deepEqual(after.rows[0], { entity_type: 'COMPANY', tax_id_type: 'RNC', tax_id: '130862346' });
  } finally {
    client.release();
  }
});
