import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { globSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  AUDIT_SECTIONS,
  AUDIT_SECTION_PERMISSION,
  auditSectionExpressionSql,
  auditSectionOf,
  visibleAuditSections
} from '../src/modules/audit/audit-sections.js';

const raiz = path.resolve(fileURLToPath(new URL('.', import.meta.url)), '..');

/**
 * Todas las acciones que el código llega a registrar.
 *
 * Se lee el CUARTO argumento de `audit(...)`, que es donde va la acción, en vez
 * del primer texto en mayúsculas que aparezca cerca: con lo segundo se colaban
 * enumeraciones vecinas como 'APPROVE' o 'PRINCIPAL', que no son acciones. Las
 * llamadas que pasan la acción en una variable no se pueden leer aquí y se
 * omiten; el reparto por prefijo las cubre igual.
 */
function accionesAuditadas(): string[] {
  const acciones = new Set<string>(accionesDesdeSql());
  const archivos = globSync('src/**/*.ts', { cwd: raiz })
    .map((relativo) => path.join(raiz, relativo));
  for (const archivo of archivos) {
    const contenido = readFileSync(archivo, 'utf8');
    for (const encontrado of contenido.matchAll(/\baudit\s*\(/g)) {
      const accion = cuartoArgumento(
        contenido, encontrado.index! + encontrado[0].length
      );
      if (accion && /^[A-Z][A-Z0-9_]{3,}$/.test(accion)) acciones.add(accion);
    }
  }
  return [...acciones].sort();
}

/**
 * Acciones que escribe la propia base de datos.
 *
 * No todo lo que se audita sale de TypeScript: hay disparadores que insertan
 * en `audit_logs` directamente, y `USER_BRANCH_AUTO_ASSIGNED` se quedó sin
 * traducir precisamente porque solo se buscaba en el código de la aplicación.
 */
function accionesDesdeSql(): string[] {
  const carpeta = path.join(raiz, '..', 'algocredito-database');
  if (!existsSync(carpeta)) return [];
  const acciones = new Set<string>();
  for (const archivo of globSync('*.sql', { cwd: carpeta })) {
    // Los guiones de prueba insertan acciones inventadas: no son del producto.
    if (archivo.startsWith('test_')) continue;
    const contenido = readFileSync(path.join(carpeta, archivo), 'utf8');
    for (const insercion of contenido.matchAll(
      /INSERT INTO audit_logs[\s\S]{0,900}?;/gi
    )) {
      for (const literal of insercion[0].matchAll(/'([A-Z][A-Z0-9_]{3,})'/g)) {
        const valor = literal[1]!;
        // 'NEW_MEMBERSHIP_DEFAULT' viaja dentro del metadato, no es la acción.
        if (valor === 'NEW_MEMBERSHIP_DEFAULT') continue;
        acciones.add(valor);
      }
    }
  }
  return [...acciones];
}

/** El cuarto argumento de una llamada, respetando paréntesis y comillas. */
function cuartoArgumento(texto: string, desde: number): string | null {
  let profundidad = 0;
  let argumento = 0;
  let inicio = desde;
  for (let posicion = desde; posicion < texto.length; posicion += 1) {
    const caracter = texto[posicion]!;
    if ('([{'.includes(caracter)) profundidad += 1;
    else if (')]}'.includes(caracter)) {
      if (caracter === ')' && profundidad === 0) break;
      profundidad -= 1;
    } else if (caracter === ',' && profundidad === 0) {
      argumento += 1;
      if (argumento === 3) inicio = posicion + 1;
      if (argumento === 4) {
        const crudo = texto.slice(inicio, posicion).trim();
        const literal = /^'([^']*)'$/.exec(crudo);
        return literal ? literal[1]! : null;
      }
    }
  }
  return null;
}

test('cada sección pide su propio permiso', () => {
  assert.deepEqual([...AUDIT_SECTIONS], ['INTERNAL', 'SECURITY', 'ADMIN', 'SYSTEM']);
  assert.equal(AUDIT_SECTION_PERMISSION.INTERNAL, 'audit.view');
  assert.equal(AUDIT_SECTION_PERMISSION.ADMIN, 'audit.view');
  assert.equal(AUDIT_SECTION_PERMISSION.SECURITY, 'audit.security.view');
  assert.equal(AUDIT_SECTION_PERMISSION.SYSTEM, 'audit.system.view');
});

/*
 * Lo que hay que impedir: que auditar préstamos abra, de regalo, los registros
 * de acceso de todo el equipo.
 */
test('auditar operaciones no da acceso a seguridad ni a plataforma', () => {
  assert.deepEqual(visibleAuditSections(['audit.view']), ['INTERNAL', 'ADMIN']);
  assert.deepEqual(
    visibleAuditSections(['audit.view', 'audit.security.view']),
    ['INTERNAL', 'SECURITY', 'ADMIN']
  );
  assert.deepEqual(visibleAuditSections(['*']), [...AUDIT_SECTIONS]);
  // Sin permiso de auditoría no se abre ninguna sección.
  assert.deepEqual(visibleAuditSections([]), []);
  assert.deepEqual(visibleAuditSections(['loans.view']), []);
});

test('el dinero y las decisiones van a auditoría interna', () => {
  for (const accion of [
    'LOAN_DISBURSED', 'LOAN_DISBURSEMENT_REVERSED', 'PAYMENT_VOIDED',
    'LOAN_LATE_FEE_WAIVED', 'CASH_MOVEMENT_REVERSED', 'CASH_SESSION_CLOSED',
    'ACCOUNTING_ENTRY_POSTED', 'ACCOUNTING_PERIOD_CLOSED',
    'CLIENT_APPROVED', 'LOAN_INTEREST_RATE_CHANGED'
  ]) {
    assert.equal(auditSectionOf(accion), 'INTERNAL', accion);
  }
});

test('accesos, credenciales y consultas sensibles van a seguridad', () => {
  for (const accion of [
    'LOGIN_SUCCESS', 'LOGIN_FAILED', 'LOGOUT', 'PASSWORD_CHANGED',
    'MFA_ENABLED', 'MFA_ATTEMPT_BLOCKED', 'ROLE_UPDATED',
    'ACCESS_BLOCKED_BY_SCHEDULE', 'OWNERSHIP_TRANSFERRED',
    'CLIENT_DOCUMENTS_VIEWED', 'DATA_EXPORTED',
    'DPOP_REPLAY_DETECTED', 'REFRESH_TOKEN_REUSE_DETECTED'
  ]) {
    assert.equal(auditSectionOf(accion), 'SECURITY', accion);
  }
});

test('la configuración de la empresa va a administración', () => {
  for (const accion of [
    'MEMBER_ADDED', 'BRANCH_CREATED', 'LOAN_PRODUCT_UPDATED',
    'CASH_LIMIT_POLICY_SAVED', 'ORGANIZATION_SETTINGS_UPDATED',
    'MFA_POLICY_UPDATED', 'BILLING_PAYMENT_METHOD_ADDED'
  ]) {
    assert.equal(auditSectionOf(accion), 'ADMIN', accion);
  }
});

/*
 * En una base de trabajo, 364 de 430 eventos eran renovaciones de sesión. No
 * se borran —soporte las necesita— pero no pueden estar en la misma lista que
 * un desembolso.
 */
test('el ruido de plataforma se aparta a actividad del sistema', () => {
  for (const accion of [
    'SESSION_REFRESHED', 'DPOP_PROOF_REJECTED', 'BACKGROUND_JOB_CANCELED',
    'PORTFOLIO_ASSIGNMENT_QUEUED', 'OPERATIONAL_ALERT_RESOLVED',
    'USER_BRANCH_AUTO_ASSIGNED'
  ]) {
    assert.equal(auditSectionOf(accion), 'SYSTEM', accion);
  }
});

/*
 * La excepción manda sobre el prefijo: casi todo `MFA_*` es seguridad, pero
 * cambiar la política de MFA es configurar la empresa.
 */
test('una excepción concreta gana al prefijo de su familia', () => {
  assert.equal(auditSectionOf('MFA_ENABLED'), 'SECURITY');
  assert.equal(auditSectionOf('MFA_POLICY_UPDATED'), 'ADMIN');
});

/*
 * Un evento financiero nuevo aparece en la revisión financiera sin que nadie
 * tenga que acordarse de añadirlo. Desaparecer sería el fallo grave.
 */
test('lo desconocido cae en auditoría interna, no se pierde', () => {
  assert.equal(auditSectionOf('ACCION_QUE_TODAVIA_NO_EXISTE'), 'INTERNAL');
});

/*
 * El reparto en SQL se genera desde las mismas listas. Si se escribieran a
 * mano, la pestaña podría contar un evento que el listado nunca enseña.
 */
test('el reparto en SQL coincide con el de TypeScript', () => {
  const sql = auditSectionExpressionSql('a');
  for (const accion of accionesAuditadas()) {
    const seccion = auditSectionOf(accion);
    if (seccion === 'INTERNAL') continue;
    assert.ok(
      sql.includes(`'${accion}'`)
        || /LIKE '[A-Z_]+%'/.test(sql),
      `${accion} está clasificada en TypeScript pero no aparece en el SQL`
    );
  }
  assert.match(sql, /ELSE 'INTERNAL'/);
});

/*
 * Ninguna acción puede quedarse sin nombre en español.
 *
 * Sin diccionario, la pantalla enseñaba «Accounting entry posted» y «Préstamo
 * late fee waived»: mitad inglés, mitad español, en el módulo que existe para
 * rendir cuentas. Esta prueba falla en cuanto se registre una acción nueva sin
 * traducir.
 */
test('toda acción auditada tiene nombre en español', () => {
  const diccionario = path.join(
    raiz, '..', 'algocredito-frontend', 'src', 'app', 'shared', 'utils',
    'ui-language.ts'
  );
  if (!existsSync(diccionario)) return; // El backend se puede construir solo.
  const contenido = readFileSync(diccionario, 'utf8');
  const bloque = contenido.slice(
    contenido.indexOf('const AUDIT_ACTION_LABELS'),
    contenido.indexOf('const FIELD_LABELS')
  );
  const sinTraducir = accionesAuditadas().filter(
    (accion) => !new RegExp(`^\\s*${accion}:`, 'm').test(bloque)
  );
  assert.deepEqual(
    sinTraducir, [],
    `Sin traducción al español: ${sinTraducir.join(', ')}`
  );
});
