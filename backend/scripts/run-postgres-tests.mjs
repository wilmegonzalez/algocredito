import { spawnSync } from 'node:child_process';

const testUrl = process.env.APP_TEST_DATABASE_URL;
const applicationUrl = process.env.DATABASE_URL;
if (!testUrl) throw new Error('APP_TEST_DATABASE_URL es obligatoria para test:postgres.');
if (applicationUrl && testUrl === applicationUrl) {
  throw new Error('APP_TEST_DATABASE_URL debe ser distinta de DATABASE_URL.');
}
const target = new URL(testUrl);
if (target.pathname.slice(1) !== 'algocredito_test') {
  throw new Error('test:postgres solo puede usar la base algocredito_test.');
}

const result = spawnSync(process.execPath, [
  '--import', 'tsx', '--test', '--test-concurrency=1', 'test/postgres-*.test.ts'
], {
  cwd: new URL('../', import.meta.url),
  env: {
    ...process.env,
    NODE_ENV: 'test',
    DATABASE_URL: testUrl,
    APP_TEST_USE_TCP: process.env.APP_TEST_USE_TCP ?? '1',
    RUN_POSTGRES_TESTS: '1'
  },
  stdio: 'inherit',
  shell: true
});
process.exit(result.status ?? 1);
