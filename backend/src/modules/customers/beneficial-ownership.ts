import { createHash } from 'node:crypto';

/**
 * K2 — cálculo de beneficiarios finales de un cliente empresa.
 *
 * Regla (Ley 155-17 art. 2.5; Reglamento 408-17 arts. 4 y 38), en tres pasos:
 *  1. Propiedad: persona física con participación directa o indirecta igual o superior al 20 %.
 *     La indirecta es el producto de los porcentajes a lo largo de cada cadena, sumando cadenas.
 *  2. Si nadie la alcanza, quien ejerce el control por otros medios.
 *  3. Si tampoco, la persona física de mayor rango gerencial.
 *
 * Aritmética exacta: cada porcentaje (hasta seis decimales) se lleva a entero y las cadenas se
 * suman como fracciones de BigInt, sin redondeo intermedio. El cálculo propone; ciclos, cadenas
 * incompletas y niveles que superan el 100 % se presentan como bloqueos y nunca se corrigen solos.
 */
export const BENEFICIAL_OWNER_RULE = { code: 'DO-L155-17-R408-17', thresholdPercent: '20' } as const;

/** Persona física (cliente persona o persona relacionada), entidad intermedia o cliente empresa. */
export type StructureParty =
  | { kind: 'PERSON_CLIENT'; id: string; name: string }
  | { kind: 'RELATED_PERSON'; id: string; name: string }
  | { kind: 'RELATED_ENTITY'; id: string; name: string }
  | { kind: 'COMPANY_CLIENT'; id: string; name: string };

/** Relación vigente tal como la guarda el expediente. `fileId` es la empresa cuyo expediente la contiene. */
export type StructureRelationship = {
  id: string;
  fileId: string;
  holderEntityId: string | null;
  type: 'LEGAL_REPRESENTATIVE' | 'ATTORNEY_IN_FACT' | 'SHAREHOLDER' | 'PARTNER' | 'DIRECTOR' | 'SENIOR_MANAGER' | 'CONTROLLER_OTHER_MEANS';
  counterpart: StructureParty;
  ownershipPercent: string | null;
  controlBasis: string | null;
  positionTitle: string | null;
  managementRank: number | null;
};

export type StructureIssue = {
  code: 'CYCLE' | 'INCOMPLETE_CHAIN' | 'OVER_100' | 'PARTIAL_DECLARATION' | 'UNIDENTIFIED_SHARE' | 'NO_SHARE_CAPITAL'
    | 'MANAGEMENT_RANK_MISSING' | 'NO_BENEFICIAL_OWNER' | 'DEPTH_LIMIT';
  blocking: boolean;
  holder: string;
  detail: string;
};

export type OwnershipPath = { steps: Array<{ name: string; percent: string }> };

export type BeneficialOwner = {
  party: { kind: 'PERSON_CLIENT' | 'RELATED_PERSON'; id: string; name: string };
  basis: 'OWNERSHIP' | 'CONTROL' | 'SENIOR_MANAGEMENT';
  /** Porcentaje efectivo con seis decimales, truncado solo para mostrar; la decisión usa la fracción exacta. */
  effectivePercent: string | null;
  exact: boolean;
  paths: OwnershipPath[];
  detail: string | null;
};

export type BeneficialOwnerResult = {
  rule: typeof BENEFICIAL_OWNER_RULE;
  method: 'OWNERSHIP' | 'CONTROL' | 'SENIOR_MANAGEMENT' | 'UNDETERMINED';
  owners: BeneficialOwner[];
  /** Todas las personas físicas con participación efectiva, alcancen o no el umbral. */
  ownership: BeneficialOwner[];
  issues: StructureIssue[];
  blocking: boolean;
};

const UNIT = 1_000_000n; // seis decimales
const FULL = 100n * UNIT; // 100 %
const MAX_DEPTH = 25;

type Fraction = { num: bigint; den: bigint };
const gcd = (a: bigint, b: bigint): bigint => { while (b) [a, b] = [b, a % b]; return a < 0n ? -a : a; };
const reduce = (f: Fraction): Fraction => { const g = gcd(f.num, f.den) || 1n; return { num: f.num / g, den: f.den / g }; };
const add = (a: Fraction, b: Fraction): Fraction => reduce({ num: a.num * b.den + b.num * a.den, den: a.den * b.den });

/** «12.5», «20», «0.000001» → unidades de 0,000001 %. Rechaza más de seis decimales. */
export function percentUnits(value: string): bigint {
  const match = /^(\d{1,3})(?:\.(\d{1,6}))?$/.exec(value.trim());
  if (!match) throw new Error(`Porcentaje no válido: ${value}`);
  return BigInt(match[1]!) * UNIT + BigInt((match[2] ?? '').padEnd(6, '0'));
}

/** «40.000000» → «40», «12.500000» → «12.5»: el mismo valor, escrito como lo diría una persona. */
export function normalizePercent(value: string | null): string | null {
  if (value === null) return null;
  const units = percentUnits(value);
  return fractionToPercent({ num: units, den: FULL }).text;
}

/** Fracción (0..1) como porcentaje con seis decimales, truncado. */
export function fractionToPercent(f: Fraction): { text: string; exact: boolean } {
  const scaled = f.num * FULL;
  const units = scaled / f.den;
  const exact = scaled % f.den === 0n;
  const whole = units / UNIT;
  const decimals = (units % UNIT).toString().padStart(6, '0').replace(/0+$/, '');
  return { text: decimals ? `${whole}.${decimals}` : `${whole}`, exact };
}

const holderKey = (fileId: string, entityId: string | null) => (entityId ? `${fileId}:entity:${entityId}` : `${fileId}:root`);
const isOwnership = (r: StructureRelationship) => r.type === 'SHAREHOLDER' || r.type === 'PARTNER';
const personKey = (p: StructureParty) => `${p.kind}:${p.id}`;

/**
 * Calcula sobre la estructura vigente. `rootId` es la empresa; `files` incluye su expediente y el de
 * cada cliente empresa que aparezca como socio (sus socios se toman de su propio expediente).
 */
export type DeterminationOptions = {
  /** La empresa declara que no tiene capital social (fundación, asociación): sin socios no hay participación oculta. */
  noShareCapital?: boolean;
};

export function determineBeneficialOwners(rootId: string, rootName: string, relationships: StructureRelationship[],
  options: DeterminationOptions = {}): BeneficialOwnerResult {
  const byHolder = new Map<string, StructureRelationship[]>();
  for (const r of relationships) {
    if (!isOwnership(r)) continue;
    const key = holderKey(r.fileId, r.holderEntityId);
    byHolder.set(key, [...(byHolder.get(key) ?? []), r]);
  }
  const issues: StructureIssue[] = [];
  const reported = new Set<string>();
  const report = (issue: StructureIssue) => {
    const key = `${issue.code}|${issue.holder}|${issue.detail}`;
    if (!reported.has(key)) { reported.add(key); issues.push(issue); }
  };
  const effective = new Map<string, { party: StructureParty; total: Fraction; paths: OwnershipPath[] }>();
  // Participación efectiva que nadie declaró: la que falta hasta el 100 % en cada nivel, por su cadena.
  let unidentified: Fraction = { num: 0n, den: 1n };

  // Recorre cada cadena: cada camino multiplica sus porcentajes; caminos al mismo titular se suman.
  const walk = (key: string, name: string, share: Fraction, steps: OwnershipPath['steps'], stack: string[]) => {
    const edges = byHolder.get(key) ?? [];
    if (!edges.length) {
      // La empresa sin socios declarados pasa a control y gerencia (puede no tenerlos: fundaciones,
      // asociaciones); una entidad intermedia sin socios deja la cadena sin terminar.
      if (stack.length === 1 && options.noShareCapital) {
        report({ code: 'NO_SHARE_CAPITAL', blocking: false, holder: name, detail: `${name} declara no tener capital social.` });
      } else if (stack.length === 1) {
        unidentified = add(unidentified, share);
        report({ code: 'PARTIAL_DECLARATION', blocking: false, holder: name, detail: `${name} no tiene socios ni accionistas declarados.` });
      } else {
        report({ code: 'INCOMPLETE_CHAIN', blocking: true, holder: name, detail: `${name} no tiene socios ni accionistas declarados.` });
      }
      return;
    }
    if (stack.length > MAX_DEPTH) {
      report({ code: 'DEPTH_LIMIT', blocking: true, holder: name, detail: `La cadena supera ${MAX_DEPTH} niveles.` });
      return;
    }
    const total = edges.reduce((sum, r) => sum + percentUnits(r.ownershipPercent!), 0n);
    if (total > FULL) {
      report({ code: 'OVER_100', blocking: true, holder: name,
        detail: `Las participaciones declaradas de ${name} suman ${fractionToPercent({ num: total, den: FULL }).text} %.` });
    } else if (total < FULL) {
      unidentified = add(unidentified, reduce({ num: share.num * (FULL - total), den: share.den * FULL }));
      report({ code: 'PARTIAL_DECLARATION', blocking: false, holder: name,
        detail: `Las participaciones declaradas de ${name} suman ${fractionToPercent({ num: total, den: FULL }).text} %; el resto no está identificado.` });
    }
    for (const edge of edges) {
      const next = reduce({ num: share.num * percentUnits(edge.ownershipPercent!), den: share.den * FULL });
      const path = [...steps, { name: edge.counterpart.name, percent: edge.ownershipPercent! }];
      const party = edge.counterpart;
      if (party.kind === 'PERSON_CLIENT' || party.kind === 'RELATED_PERSON') {
        const current = effective.get(personKey(party));
        effective.set(personKey(party), {
          party,
          total: current ? add(current.total, next) : next,
          paths: [...(current?.paths ?? []), { steps: path }]
        });
        continue;
      }
      const childKey = party.kind === 'COMPANY_CLIENT' ? holderKey(party.id, null) : holderKey(edge.fileId, party.id);
      if (childKey === key || stack.includes(childKey)) {
        report({ code: 'CYCLE', blocking: true, holder: party.name,
          detail: `La cadena vuelve a ${party.name}: ${[...steps.map((s) => s.name), party.name].join(' → ')}.` });
        continue;
      }
      walk(childKey, party.name, next, path, [...stack, childKey]);
    }
  };
  const rootKey = holderKey(rootId, null);
  walk(rootKey, rootName, { num: 1n, den: 1n }, [], [rootKey]);

  const threshold = percentUnits(BENEFICIAL_OWNER_RULE.thresholdPercent);
  const ownership = [...effective.values()]
    .map(({ party, total, paths }) => {
      const shown = fractionToPercent(total);
      return {
        party: party as BeneficialOwner['party'],
        basis: 'OWNERSHIP' as const,
        effectivePercent: shown.text,
        exact: shown.exact,
        paths,
        detail: null,
        total,
        // total ≥ umbral ⇔ num · 100 % ≥ umbral · den
        qualifies: total.num * FULL >= threshold * total.den
      };
    })
    .sort((a, b) => {
      const diff = b.total.num * a.total.den - a.total.num * b.total.den;
      return diff > 0n ? 1 : diff < 0n ? -1 : a.party.name.localeCompare(b.party.name);
    });
  // Lo no identificado bloquea si podría cambiar el resultado: sumado a la mayor participación que no
  // llega al umbral (o por sí solo), alcanzaría el 20 %. Puede ser de una persona ya declarada o de otra.
  if (unidentified.num > 0n) {
    const largestBelow = ownership.filter((o) => !o.qualifies)[0]?.total ?? { num: 0n, den: 1n };
    const reach = add(unidentified, largestBelow);
    if (reach.num * FULL >= threshold * reach.den) {
      report({ code: 'UNIDENTIFIED_SHARE', blocking: true, holder: rootName,
        detail: `El ${fractionToPercent(unidentified).text} % de la propiedad no está identificado y podría cambiar quién es beneficiario final.` });
    }
  }
  const qualified = ownership.filter((o) => o.qualifies).map(({ qualifies: _q, total: _t, ...owner }) => owner);
  const allOwnership = ownership.map(({ qualifies: _q, total: _t, ...owner }) => owner);

  let method: BeneficialOwnerResult['method'] = 'OWNERSHIP';
  let owners: BeneficialOwner[] = qualified;
  const direct = relationships.filter((r) => r.fileId === rootId && r.holderEntityId === null);
  const natural = (r: StructureRelationship) => r.counterpart.kind === 'PERSON_CLIENT' || r.counterpart.kind === 'RELATED_PERSON';
  if (!owners.length) {
    const controllers = direct.filter((r) => r.type === 'CONTROLLER_OTHER_MEANS' && natural(r));
    if (controllers.length) {
      method = 'CONTROL';
      owners = controllers.map((r) => ({ party: r.counterpart as BeneficialOwner['party'], basis: 'CONTROL', effectivePercent: null,
        exact: true, paths: [], detail: r.controlBasis }));
    }
  }
  if (!owners.length) {
    const managers = direct.filter((r) => r.type === 'SENIOR_MANAGER' && natural(r));
    if (managers.length) {
      method = 'SENIOR_MANAGEMENT';
      const ranked = managers.filter((r) => r.managementRank !== null);
      if (managers.length > 1 && ranked.length < managers.length) {
        report({ code: 'MANAGEMENT_RANK_MISSING', blocking: true, holder: rootName,
          detail: 'Hay varios cargos gerenciales sin rango: indica cuál es el de mayor nivel.' });
      }
      const top = ranked.length ? Math.min(...ranked.map((r) => r.managementRank!)) : null;
      owners = (top === null ? managers : managers.filter((r) => r.managementRank === top)).map((r) => ({
        party: r.counterpart as BeneficialOwner['party'], basis: 'SENIOR_MANAGEMENT', effectivePercent: null, exact: true,
        paths: [], detail: r.positionTitle
      }));
    }
  }
  if (!owners.length) {
    method = 'UNDETERMINED';
    report({ code: 'NO_BENEFICIAL_OWNER', blocking: true, holder: rootName,
      detail: 'Nadie alcanza el 20 % y no hay control por otros medios ni cargo gerencial declarado.' });
  }
  return { rule: BENEFICIAL_OWNER_RULE, method, owners, ownership: allOwnership, issues, blocking: issues.some((i) => i.blocking) };
}

/** Huella de la estructura usada: si cambia, la determinación quedó desactualizada. */
export function structureFingerprint(relationships: StructureRelationship[]): string {
  const canonical = [...relationships]
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((r) => [r.id, r.fileId, r.holderEntityId, r.type, r.counterpart.kind, r.counterpart.id, r.ownershipPercent,
      r.controlBasis, r.positionTitle, r.managementRank]);
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}
