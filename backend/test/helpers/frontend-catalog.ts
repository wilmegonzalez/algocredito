import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/** El catálogo de errores del frontend, para comprobar contratos compartidos. */
export function ERROR_CATALOG_FILE(): string {
  return fs.readFileSync(
    path.join(root, '..', 'algocredito-frontend', 'src', 'app', 'shared', 'utils', 'error-catalog.ts'),
    'utf8'
  );
}
