#!/usr/bin/env node
/** Read-only schema evidence, exclusively against the disposable test database. */
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
const require = createRequire(new URL('../../backend/package.json', import.meta.url));
const {Client} = require('pg');
assert.equal(process.env.APP_TEST_DISPOSABLE_DATABASE, '1', 'Solo base desechable');
const url = new URL(process.env.ACCOUNTS_RUNTIME_DATABASE_URL ?? '');
assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname), 'Solo loopback');
assert.equal(decodeURIComponent(url.pathname), '/algocredito_test');
const client = new Client({connectionString: url.href});
await client.connect();
try {
  await client.query('BEGIN READ ONLY');
  const identity = (await client.query(`SELECT current_database() AS database,current_user AS role,
    (SELECT max(version) FROM schema_migrations) AS schema,
    (SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname=current_user) AS privileged,
    (SELECT count(*)::int FROM pg_class WHERE relnamespace='public'::regnamespace AND relowner=(SELECT oid FROM pg_roles WHERE rolname=current_user)) AS owned_objects`)).rows[0];
  assert.equal(identity.database, 'algocredito_test');
  assert.equal(identity.privileged, false); assert.equal(identity.owned_objects, 0);
  const tables = ['customer_accounts','customer_account_movements','cash_movements','cash_sessions','cash_branch_vaults',
    'accounting_account_roles','accounting_events','accounting_journal_entries','accounting_journal_lines','accounting_periods',
    'customer_account_vouchers','customer_account_statements','account_institution_links','account_type_declarations'];
  const columns = (await client.query(`SELECT table_name,column_name,data_type FROM information_schema.columns
    WHERE table_schema='public' AND table_name=ANY($1::text[]) ORDER BY table_name,ordinal_position`, [tables])).rows;
  const foreignKeys = (await client.query(`SELECT conrelid::regclass::text AS source_table,confrelid::regclass::text AS target_table,
    pg_get_constraintdef(oid) AS definition FROM pg_constraint
    WHERE contype='f' AND conrelid IN (SELECT oid FROM pg_class WHERE relnamespace='public'::regnamespace AND relname=ANY($1::text[]))
    ORDER BY conrelid::regclass::text,conname`, [tables])).rows;
  const indexes = (await client.query(`SELECT tablename,indexname,indexdef FROM pg_indexes
    WHERE schemaname='public' AND tablename IN ('accounting_account_roles','cash_branch_vaults','cash_sessions') ORDER BY tablename,indexname`)).rows;
  const rls = (await client.query(`SELECT relname,relrowsecurity,relforcerowsecurity FROM pg_class
    WHERE relnamespace='public'::regnamespace AND relname=ANY($1::text[]) ORDER BY relname`, [tables])).rows;
  const financialTables = tables.filter(t => !['account_institution_links','account_type_declarations'].includes(t));
  // This is diagnostic evidence, not a certification that metadata alone would suffice.
  const explicitInstitutionForeignKeys = foreignKeys.filter(f => financialTables.includes(f.source_table)
    && ['account_institution_links','account_type_declarations'].includes(f.target_table));
  console.log(JSON.stringify({identity,columns,foreignKeys,indexes,rls,explicitInstitutionForeignKeys,
    limitation: 'Schema evidence only. Economic balance and issuer/beneficiary attribution are different requirements.'}, null, 2));
  await client.query('ROLLBACK');
} finally { await client.end(); }
