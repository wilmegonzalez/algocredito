import assert from 'node:assert/strict';
import test from 'node:test';
import {
  resolveInterestRate,
  type ProductRateTerms
} from '../src/modules/loans/interest-rate.service.js';

const tasaFija: ProductRateTerms = {
  annualInterestRate: 24,
  minimumInterestRate: null,
  maximumInterestRate: null
};

const conRango: ProductRateTerms = {
  annualInterestRate: 24,
  minimumInterestRate: 18,
  maximumInterestRate: 36
};

test('un producto sin rango se comporta como antes de la 087', () => {
  /*
   * Esta es la garantía de que nada existente cambia. Todos los productos de
   * producción tienen las dos columnas del rango en NULL, y todas las
   * peticiones del cliente web mandan la tasa del propio producto.
   */
  const sinPedir = resolveInterestRate({
    product: tasaFija, requested: undefined, canOverride: false
  });
  assert.deepEqual(sinPedir, { ok: true, rate: 24, source: 'PRODUCT' });

  const pidiendoLaMisma = resolveInterestRate({
    product: tasaFija, requested: 24, canOverride: false
  });
  assert.deepEqual(pidiendoLaMisma, { ok: true, rate: 24, source: 'PRODUCT' });
});

test('sin rango y sin permiso, otra tasa se rechaza', () => {
  const resultado = resolveInterestRate({
    product: tasaFija, requested: 30, canOverride: false
  });
  assert.equal(resultado.ok, false);
  assert.equal(
    resultado.ok === false ? resultado.error : '',
    'RATE_OVERRIDE_FORBIDDEN'
  );
});

test('dentro del rango cualquiera puede elegir, sin permiso especial', () => {
  for (const tasa of [18, 24, 30, 36]) {
    const resultado = resolveInterestRate({
      product: conRango, requested: tasa, canOverride: false
    });
    assert.equal(resultado.ok, true, `${tasa}% debería admitirse`);
    if (resultado.ok) {
      assert.equal(resultado.rate, tasa);
      // La del producto sigue marcándose como PRODUCT aunque haya rango: no
      // es una elección, es el valor por defecto.
      assert.equal(resultado.source, tasa === 24 ? 'PRODUCT' : 'RANGE');
    }
  }
});

test('los límites del rango son inclusivos y lo de fuera no pasa', () => {
  for (const tasa of [17.99, 36.01, 0, 500]) {
    const resultado = resolveInterestRate({
      product: conRango, requested: tasa, canOverride: false
    });
    assert.equal(resultado.ok, false, `${tasa}% no debería admitirse`);
  }
});

test('el permiso permite salir del rango y lo marca como excepción', () => {
  const fuera = resolveInterestRate({
    product: conRango, requested: 42, canOverride: true
  });
  assert.deepEqual(fuera, { ok: true, rate: 42, source: 'OVERRIDE' });

  const sinRango = resolveInterestRate({
    product: tasaFija, requested: 12, canOverride: true
  });
  assert.deepEqual(sinRango, { ok: true, rate: 12, source: 'OVERRIDE' });
});

test('tener el permiso no convierte en excepción lo que ya era válido', () => {
  /*
   * Si a quien puede autorizar se le marcara todo como OVERRIDE, la auditoría
   * dejaría de distinguir una excepción real de un préstamo corriente hecho
   * por un gerente.
   */
  const dentro = resolveInterestRate({
    product: conRango, requested: 30, canOverride: true
  });
  assert.deepEqual(dentro, { ok: true, rate: 30, source: 'RANGE' });

  const laDelProducto = resolveInterestRate({
    product: tasaFija, requested: 24, canOverride: true
  });
  assert.deepEqual(laDelProducto, { ok: true, rate: 24, source: 'PRODUCT' });
});

test('la comparación tolera el redondeo de numeric(7,4)', () => {
  // La base guarda 24.0000 y devuelve 24; una diferencia de milésimas no es
  // una tasa distinta y no debe pedir autorización.
  const resultado = resolveInterestRate({
    product: tasaFija, requested: 24.00001, canOverride: false
  });
  assert.equal(resultado.ok, true);
  if (resultado.ok) assert.equal(resultado.source, 'PRODUCT');
});
