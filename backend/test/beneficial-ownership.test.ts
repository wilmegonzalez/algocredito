import assert from 'node:assert/strict';
import test from 'node:test';
import {
  determineBeneficialOwners,
  fractionToPercent,
  normalizePercent,
  percentUnits,
  structureFingerprint,
  type StructureRelationship
} from '../src/modules/customers/beneficial-ownership.js';

const ROOT = 'root';
let seq = 0;
const person = (id: string) => ({ kind: 'RELATED_PERSON' as const, id, name: `Persona ${id}` });
const entity = (id: string) => ({ kind: 'RELATED_ENTITY' as const, id, name: `Entidad ${id}` });
const own = (holder: string | null, counterpart: StructureRelationship['counterpart'], percent: string, fileId = ROOT): StructureRelationship => ({
  id: `r${++seq}`, fileId, holderEntityId: holder, type: 'SHAREHOLDER', counterpart, ownershipPercent: percent,
  controlBasis: null, positionTitle: null, managementRank: null
});
const role = (type: StructureRelationship['type'], counterpart: StructureRelationship['counterpart'], extra: Partial<StructureRelationship> = {}): StructureRelationship => ({
  id: `r${++seq}`, fileId: ROOT, holderEntityId: null, type, counterpart, ownershipPercent: null,
  controlBasis: null, positionTitle: null, managementRank: null, ...extra
});
const run = (rels: StructureRelationship[], noShareCapital = false) => determineBeneficialOwners(ROOT, 'Empresa raíz', rels, { noShareCapital });
/** Socios menores que completan el 100 % sin acercarse al umbral. */
const minor = (total: number) => Array.from({ length: total / 5 }, (_, i) => own(null, person(`m${i}`), '5'));
const codes = (result: ReturnType<typeof run>) => result.issues.map((i) => i.code).sort();

test('porcentajes exactos: conversión y presentación sin redondeo intermedio', () => {
  assert.equal(percentUnits('20'), 20_000_000n);
  assert.equal(percentUnits('19.999999'), 19_999_999n);
  assert.throws(() => percentUnits('1.0000001'));
  assert.deepEqual(fractionToPercent({ num: 1n, den: 3n }), { text: '33.333333', exact: false });
  assert.deepEqual(fractionToPercent({ num: 1n, den: 5n }), { text: '20', exact: true });
  assert.equal(normalizePercent('40.000000'), '40');
  assert.equal(normalizePercent('12.500000'), '12.5');
  assert.equal(normalizePercent(null), null);
});

test('20 % exacto califica; 19,99 % no', () => {
  const result = run([own(null, person('a'), '20'), own(null, person('b'), '19.99'), own(null, person('c'), '60.01')]);
  assert.equal(result.method, 'OWNERSHIP');
  assert.deepEqual(result.owners.map((o) => o.party.id).sort(), ['a', 'c']);
  assert.equal(result.ownership.find((o) => o.party.id === 'b')!.effectivePercent, '19.99');
  assert.equal(result.blocking, false);
});

test('participación indirecta: producto de la cadena y suma de varios caminos', () => {
  // A tiene 10 % directo y 50 % de E, que tiene 20 % de la raíz: 10 + 10 = 20 % → califica.
  const result = run([
    own(null, person('a'), '10'), own(null, entity('e'), '20'), own(null, person('x'), '70'),
    own('e', person('a'), '50'), own('e', person('y'), '50')
  ]);
  const a = result.ownership.find((o) => o.party.id === 'a')!;
  assert.equal(a.effectivePercent, '20');
  assert.equal(a.exact, true);
  assert.equal(a.paths.length, 2);
  assert.ok(result.owners.some((o) => o.party.id === 'a'));
  assert.ok(!result.owners.some((o) => o.party.id === 'y'), 'Y tiene 10 % indirecto');
});

test('cadena justo por debajo del umbral por un millonésimo no califica', () => {
  // 40 % × 49,999999 % = 19,9999996 % → no alcanza el 20 %.
  const result = run([own(null, entity('e'), '40'), own(null, person('z'), '60'),
    own('e', person('a'), '49.999999'), own('e', person('b'), '50.000001')]);
  assert.ok(!result.owners.some((o) => o.party.id === 'a'));
  assert.ok(result.owners.some((o) => o.party.id === 'b'), '40 × 50,000001 = 20,0000004 %');
});

test('ciclo entre entidades: bloqueo de revisión', () => {
  const result = run([own(null, entity('e1'), '100'), own('e1', entity('e2'), '100'), own('e2', entity('e1'), '100')]);
  assert.ok(codes(result).includes('CYCLE'));
  assert.equal(result.blocking, true);
});

test('entidad intermedia sin socios: cadena incompleta y bloqueo', () => {
  const result = run([own(null, entity('e'), '60'), own(null, person('a'), '40')]);
  assert.ok(codes(result).includes('INCOMPLETE_CHAIN'));
  assert.equal(result.blocking, true);
  assert.deepEqual(result.owners.map((o) => o.party.id), ['a']);
});

test('más del 100 % en un nivel bloquea', () => {
  assert.ok(codes(run([own(null, person('a'), '70'), own(null, person('b'), '40')])).includes('OVER_100'));
});

test('participación no identificada: bloquea si puede cambiar el resultado, solo avisa si no', () => {
  // 50 % sin identificar: alguien no declarado podría tener el 20 %.
  const half = run([own(null, person('a'), '50')]);
  assert.ok(codes(half).includes('UNIDENTIFIED_SHARE'));
  assert.equal(half.blocking, true);
  // 5 % sin identificar y la mayor participación por debajo del umbral es 10 %: 15 % no alcanza.
  const small = run([own(null, person('a'), '60'), own(null, person('b'), '10'), ...minor(25)]);
  assert.deepEqual(codes(small), ['PARTIAL_DECLARATION']);
  assert.equal(small.blocking, false);
  // 5 % sin identificar con alguien en 16 %: si fuera suyo llegaría al 21 %.
  const close = run([own(null, person('a'), '60'), own(null, person('b'), '16'), own(null, person('c'), '5'),
    own(null, person('d'), '5'), own(null, person('e'), '5'), own(null, person('f'), '4')]);
  assert.ok(codes(close).includes('UNIDENTIFIED_SHARE'));
  // Lo no identificado dentro de una cadena cuenta por su porcentaje efectivo: 40 % × 30 % = 12 %, más 10 %.
  const chain = run([own(null, entity('e'), '40'), own(null, person('x'), '50'), own(null, person('y'), '10'),
    own('e', person('z'), '70')]);
  assert.ok(codes(chain).includes('UNIDENTIFIED_SHARE'), JSON.stringify(chain.issues));
});

test('empresa sin socios: bloquea salvo que declare no tener capital social', () => {
  const managers = [role('SENIOR_MANAGER', person('g'), { managementRank: 1 })];
  assert.ok(codes(run(managers)).includes('UNIDENTIFIED_SHARE'));
  const foundation = run(managers, true);
  assert.equal(foundation.blocking, false);
  assert.equal(foundation.method, 'SENIOR_MANAGEMENT');
  assert.deepEqual(codes(foundation), ['NO_SHARE_CAPITAL']);
});

test('sin propiedad ≥ 20 %: control por otros medios', () => {
  const result = run([
    own(null, person('a'), '10'), own(null, person('b'), '10'), ...minor(80),
    role('CONTROLLER_OTHER_MEANS', person('c'), { controlBasis: 'Pacto de accionistas con veto' }),
    role('SENIOR_MANAGER', person('d'), { managementRank: 1 })
  ]);
  assert.equal(result.method, 'CONTROL');
  assert.equal(result.blocking, false);
  assert.deepEqual(result.owners.map((o) => [o.party.id, o.detail]), [['c', 'Pacto de accionistas con veto']]);
});

test('sin propiedad ni control: el cargo gerencial de mayor rango', () => {
  const result = run([
    own(null, person('a'), '15'), ...minor(85),
    role('SENIOR_MANAGER', person('g'), { managementRank: 2, positionTitle: 'Gerente financiero' }),
    role('SENIOR_MANAGER', person('h'), { managementRank: 1, positionTitle: 'Gerente general' })
  ]);
  assert.equal(result.method, 'SENIOR_MANAGEMENT');
  assert.deepEqual(result.owners.map((o) => o.party.id), ['h']);
  const unranked = run([role('SENIOR_MANAGER', person('g')), role('SENIOR_MANAGER', person('h'))]);
  assert.ok(codes(unranked).includes('MANAGEMENT_RANK_MISSING'));
});

test('sin nadie: indeterminado y bloqueado', () => {
  const result = run([own(null, person('a'), '5')]);
  assert.equal(result.method, 'UNDETERMINED');
  assert.ok(codes(result).includes('NO_BENEFICIAL_OWNER'));
  assert.equal(result.blocking, true);
});

test('cliente empresa socio: sus socios salen de su propio expediente; ciclo entre expedientes', () => {
  const company = { kind: 'COMPANY_CLIENT' as const, id: 'other', name: 'Otra empresa' };
  const result = run([own(null, company, '50'), own(null, person('a'), '50'), own(null, person('b'), '100', 'other')]);
  assert.equal(result.ownership.find((o) => o.party.id === 'b')!.effectivePercent, '50');
  const root = { kind: 'COMPANY_CLIENT' as const, id: ROOT, name: 'Empresa raíz' };
  const cyclic = run([own(null, company, '100'), own(null, root, '100', 'other')]);
  assert.ok(codes(cyclic).includes('CYCLE'));
});

test('la huella cambia con la estructura y no con el orden', () => {
  const rels = [own(null, person('a'), '60'), own(null, person('b'), '40')];
  assert.equal(structureFingerprint(rels), structureFingerprint([...rels].reverse()));
  assert.notEqual(structureFingerprint(rels), structureFingerprint([rels[0]!, { ...rels[1]!, ownershipPercent: '39' }]));
});
