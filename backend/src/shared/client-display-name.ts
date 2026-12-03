/**
 * Nombre visible de un cliente (K0, preparación para clientes empresariales).
 *
 * Único lugar que decide cómo se presenta el nombre de un cliente en SQL y en
 * TypeScript. Persona natural: nombre y apellido separados por un espacio, sin
 * espacios sobrantes (lo mismo que producían las variantes anteriores a K0).
 * Empresa (K1, `party_type = 'COMPANY'`): su razón social. Una empresa guarda
 * además la razón social en `first_name` con `last_name` vacío, para que las
 * lecturas antiguas de nombre y apellido (aplicación móvil instalada) la
 * muestren igual; una empresa anonimizada ya no tiene razón social y se
 * presenta con el nombre anonimizado, como una persona.
 *
 * Solo presentación: no se usa para escribir ni para recalcular nombres de
 * documentos emitidos (contratos, recibos, comprobantes y estados de cuenta
 * conservan el nombre de su instantánea).
 */
const SQL_ALIAS = /^[a-z_][a-z0-9_]*$/;

/** Expresión SQL del nombre visible para el alias de una fila de `clients`. */
export function clientNameSql(alias: string): string {
  if (!SQL_ALIAS.test(alias)) throw new Error(`Alias SQL inválido: ${alias}`);
  return `COALESCE(${alias}.legal_name, btrim(${alias}.first_name || ' ' || ${alias}.last_name))`;
}

/** Texto de búsqueda: nombre visible, nombre comercial y documento. */
export function clientSearchTextSql(alias: string): string {
  if (!SQL_ALIAS.test(alias)) throw new Error(`Alias SQL inválido: ${alias}`);
  return `concat_ws(' ', ${clientNameSql(alias)}, ${alias}.trade_name, ${alias}.document_number)`;
}

/**
 * Orden por nombre: persona por apellido y nombre (como antes de K1), empresa
 * por razón social. Coincide con el índice `clients_tenant_sort_name_201`.
 */
export function clientSortSql(alias: string): string {
  if (!SQL_ALIAS.test(alias)) throw new Error(`Alias SQL inválido: ${alias}`);
  return `COALESCE(${alias}.legal_name, ${alias}.last_name), ${alias}.first_name`;
}

export interface ClientNameParts {
  firstName?: unknown;
  lastName?: unknown;
  legalName?: unknown;
}

/** El mismo nombre visible a partir de las partes ya leídas. */
export function clientDisplayName(parts: ClientNameParts): string {
  if (typeof parts.legalName === 'string' && parts.legalName.trim()) return parts.legalName.trim();
  return [parts.firstName, parts.lastName]
    .map((part) => (typeof part === 'string' ? part.trim() : ''))
    .filter(Boolean)
    .join(' ');
}
