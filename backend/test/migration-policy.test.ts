import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import test from 'node:test';

const policy = new URL('../../deployment/scripts/lib/migration-policy.sh', import.meta.url).pathname;
function findings(sql: string): string {
  const directory = mkdtempSync(join(tmpdir(), 'migration-policy-'));
  try {
    const file = join(directory, 'fixture.sql');
    writeFileSync(file, sql);
    return execFileSync('bash', ['-c', 'source "$1"; app_migration_destructive_findings "$2"', 'policy-test', policy, file], { encoding: 'utf8' });
  } finally { rmSync(directory, { recursive: true, force: true }); }
}

test('migration policy recognizes BEFORE TRUNCATE trigger events without accepting destructive SQL', () => {
  const header = 'CREATE TRIGGER immutable BEFORE TRUNCATE ON history FOR EACH STATEMENT EXECUTE FUNCTION protect()';
  assert.equal(findings(`${header};`), '');
  assert.equal(findings(`EXECUTE format('${header}', tab);`), '');
  assert.equal(findings(header.replace('immutable', 'operational_round_no_truncate_152')), '');
  assert.equal(findings('create trigger "Immutable"\n before\n truncate\n on history for each statement execute function protect();'), '');
  for (const statement of [
    'TRUNCATE TABLE history;', 'TRUNCATE history;', 'TRUNCATE ONLY history;',
    'DROP TABLE history;', 'ALTER TABLE history DROP COLUMN value;',
    'DROP TYPE history_type;', 'DROP SCHEMA history_schema;',
    'ALTER TABLE history RENAME COLUMN value TO legacy_value;', 'ALTER TABLE history RENAME TO legacy_history;',
    `${header}; TRUNCATE TABLE history;`, `${header}; DROP TABLE history;`,
    `EXECUTE format('${header}'); EXECUTE 'TRUNCATE TABLE history';`,
    'BEFORE TRUNCATE ON history; TRUNCATE history;'
  ]) assert.notEqual(findings(statement), '', statement);
});

test('published migration 152 retains its protective trigger without destructive findings', () => {
  const file = new URL('../../database/algocredito_upgrade_152_operational_closing_rounds.sql', import.meta.url).pathname;
  assert.equal(execFileSync('bash', ['-c', 'source "$1"; app_migration_destructive_findings "$2"', 'policy-test', policy, file], { encoding: 'utf8' }), '');
});

test('rejecting TRUNCATE via TG_OP does not hide destructive SQL nearby', () => {
  const guard = "  IF TG_OP IN ('DELETE','TRUNCATE') THEN RAISE EXCEPTION 'IMMUTABLE'; END IF;";
  assert.equal(findings(guard), '');
  assert.notEqual(findings(guard + ' TRUNCATE history;'), '');
  assert.notEqual(findings(guard + "\nEXECUTE 'TRUNCATE history';"), '');
  assert.notEqual(findings(guard.replace("RAISE EXCEPTION 'IMMUTABLE'", 'TRUNCATE history')), '');
});
