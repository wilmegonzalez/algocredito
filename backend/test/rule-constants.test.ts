import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import test from 'node:test';
import {
  NOTES_MIN_LENGTH,
  REASON_MIN_LENGTH,
  SENSITIVE_REASON_MIN_LENGTH,
  notesText,
  reasonText,
  sensitiveReasonText
} from '../src/shared/http/request-helpers.js';

/**
 * Los umbrales de texto viven en un sitio, no en cada esquema.
 *
 * Había tres familias mezcladas y ninguna con nombre: los motivos bajaron a
 * tres en la migración 076, pero once campos de caja y el motivo de anulación
 * seguían escritos a mano como `min(5)`. Al no distinguirse, las pantallas
 * bloqueaban a cinco lo que la API aceptaba con tres, y la persona veía el
 * botón apagado sin saber por qué.
 *
 * Esta prueba falla si alguien vuelve a escribir el número a mano.
 */

const schemaRoot = new URL('../src/modules/', import.meta.url).pathname;

function schemaFiles(directory: string): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(directory)) {
    const path = `${directory}${entry}`;
    if (statSync(path).isDirectory()) {
      found.push(...schemaFiles(`${path}/`));
    } else if (entry.endsWith('.schemas.ts')) {
      found.push(path);
    }
  }
  return found;
}

test('los mínimos de motivo y nota salen de la constante compartida', () => {
  /*
   * Solo los campos de esta familia. Un nombre de sucursal o un código de
   * moneda también llevan `min`, y su umbral es asunto suyo: lo que no puede
   * repetirse es el de los textos explicativos, que son los que la migración
   * 076 movió y los que las pantallas replican.
   */
  const explanatoryField =
    /(reason|notes|explanation|resolution|observations|description|justification)/i;
  // Incluye los alias locales —`const reason = ...`—, que es justo donde se
  // escondía el umbral de cinco del módulo de caja.
  const offenders: string[] = [];
  for (const file of schemaFiles(schemaRoot)) {
    const source = readFileSync(file, 'utf8');
    for (const match of source.matchAll(
      /(?:const\s+)?([A-Za-z]+)\s*[:=]\s*(?:z\.preprocess\([^,]+,\s*)?z\.string\(\)[^;:=]*?\.min\(\s*(\d+)/gs
    )) {
      if (!explanatoryField.test(match[1]!)) continue;
      offenders.push(`${file.replace(schemaRoot, '')}: ${match[1]} min(${match[2]})`);
    }
  }
  assert.deepEqual(
    offenders,
    [],
    'un esquema escribe el mínimo a mano en lugar de usar '
    + 'reasonText / notesText / sensitiveReasonText:\n' + offenders.join('\n')
  );
});

test('cada familia mantiene su umbral y su orden', () => {
  // Un motivo cabe en una palabra; una explicación no; una operación de alto
  // riesgo tampoco. El orden importa más que los números concretos.
  assert.ok(REASON_MIN_LENGTH < NOTES_MIN_LENGTH);
  assert.ok(NOTES_MIN_LENGTH < SENSITIVE_REASON_MIN_LENGTH);
  assert.equal(REASON_MIN_LENGTH, 3);
  assert.equal(NOTES_MIN_LENGTH, 5);
  assert.equal(SENSITIVE_REASON_MIN_LENGTH, 10);
});

test('cada constructor aplica su propio umbral', () => {
  assert.equal(reasonText().safeParse('Baja').success, true);
  assert.equal(reasonText().safeParse('ab').success, false);
  assert.equal(notesText().safeParse('Baja').success, false);
  assert.equal(notesText().safeParse('Cierre').success, true);
  assert.equal(sensitiveReasonText().safeParse('Cierre').success, false);
  assert.equal(
    sensitiveReasonText().safeParse('Solicitud del titular').success,
    true
  );
});

test('anular un pago pide un motivo, no un relato', async () => {
  // La base de datos acepta tres desde la 076; la API pedía cinco y era el
  // único sitio que lo hacía.
  const { paymentVoidSchema } = await import(
    '../src/modules/payments/payments.schemas.js'
  );
  assert.equal(paymentVoidSchema.safeParse({ reason: 'Dup' }).success, true);
  assert.equal(paymentVoidSchema.safeParse({ reason: 'ab' }).success, false);
});
