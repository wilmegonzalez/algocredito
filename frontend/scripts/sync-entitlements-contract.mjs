import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const source = new URL('../../backend/src/shared/entitlements.contract.ts', import.meta.url);
const destination = new URL('../src/app/shared/models/entitlements.contract.ts', import.meta.url);
const generated = '// Generated from backend/src/shared/entitlements.contract.ts; do not edit.\n'
  + readFileSync(source, 'utf8');
if (process.argv.includes('--check')) {
  if (readFileSync(destination, 'utf8') !== generated) {
    throw new Error('Entitlement contract drift. Run node frontend/scripts/sync-entitlements-contract.mjs');
  }
} else {
  writeFileSync(fileURLToPath(destination), generated);
}
