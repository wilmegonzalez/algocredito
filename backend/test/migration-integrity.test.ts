import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import test from 'node:test';

/**
 * Las migraciones deben poder reejecutarse y aplicarse en cualquier orden.
 *
 * Las dos cosas fallaron de verdad el 22 de agosto: la `080` se registró a
 * las 18:07 y la `079` a las 18:08, y el segundo intento de aplicar la `079`
 * murió en su `CREATE TABLE`. Como todo va en una sola transacción, ese
 * aborto arrastró la relajación de los `CHECK` de notificaciones que ya
 * había funcionado, y el worker quedó fallando en bucle.
 *
 * Nada de esto lo detecta una prueba de comportamiento: la aplicación
 * arranca, sirve peticiones y el panel dice que el esquema está al día.
 */

const databaseRoot = new URL('../../database/', import.meta.url).pathname;

function upgradeFiles(): string[] {
  return readdirSync(databaseRoot)
    .filter((name) => /^algocredito_upgrade_\d+.*\.sql$/.test(name))
    .sort();
}

// 106 ya fue publicada antes de introducir esta regla y es inmutable. Toda
// migración nueva desde 107 debe poder reanudarse sin repetir efectos.
const REPEATABLE_GUARD_FROM = 107;

/**
 * Migraciones posteriores a la regla listas para aplicación que no usan una
 * guarda de catálogo porque su transacción atómica garantiza rollback completo.
 *
 * Una migración distribuida no se edita: una base que ya la registró la
 * rechazaría por huella distinta. Por eso la excepción no es por nombre sino
 * por contenido: vale solo mientras el archivo conserve exactamente la huella
 * publicada, y la prueba de abajo falla si alguien lo toca. Cualquier
 * corrección va en una migración nueva.
 *
 * 141 (publicada en 1.3.5) y 153 van enteras entre BEGIN y COMMIT: un fallo
 * deshace también su fila de schema_migrations, así que nunca quedan a medias
 * ni se reejecutan sobre sí mismas. La excepción queda ligada a su checksum.
 */
const PUBLISHED_UNREPEATABLE: Readonly<Record<string, string>> = {
  // New atomic migration: ledger and DDL roll back together, as in153.
  'algocredito_upgrade_154_cloud_onboarding.sql':
    '061d771322c5d7cc559156b6d859630f5b4ee008acea0fa1a19077b2b29aa167',
  'algocredito_upgrade_141_operational_accounting.sql':
    '88235c756dd4561af9b73a01266d80e8c3224028da9e048832ad5c3af2bc8f24',
  'algocredito_upgrade_153_payroll_bonus_tax_bases.sql':
    '45a56b5b2a17ad4573451ab96a247fd90c56ce5e2819772f56b3ec67dc227edb',
  // Publicadas y aplicadas antes de 1.6.3. El migrador vuelve a comprobar
  // sus huellas y omite el SQL aplicado. El DDL y su registro son atómicos.
  'algocredito_upgrade_232_client_access.sql':
    'ed72ea793c6d16b5bfdae8d68a10d859e56f30feafb306855ccb8d7c75e07783',
  'algocredito_upgrade_233_client_lookup_budget.sql':
    'e9849d1ad62e57e21142322dcff0c586ab3c468cb7abb09a6063cfde8bc18934',
};

function sha256(file: string): string {
  return createHash('sha256').update(readFileSync(`${databaseRoot}${file}`)).digest('hex');
}

/** Exenta de reejecución solo si es la publicada, byte a byte. */
function publishedUnrepeatable(file: string): boolean {
  const published = PUBLISHED_UNREPEATABLE[file];
  return published !== undefined && sha256(file) === published;
}

test('las migraciones publicadas sin reejecución conservan su contenido', () => {
  for (const [file, published] of Object.entries(PUBLISHED_UNREPEATABLE)) {
    assert.equal(
      sha256(file),
      published,
      `${file} cambió después de publicarse; restáuralo y crea una migración nueva`
    );
    const sql = statements(readFileSync(`${databaseRoot}${file}`, 'utf8'));
    assert.match(sql, /^\s*BEGIN\s*;/m, `${file} debe ir en una transacción`);
    assert.match(sql, /^\s*COMMIT\s*;/m, `${file} debe ir en una transacción`);
    assert.doesNotMatch(sql, /\bCONCURRENTLY\b/i, `${file} no puede salir de la transacción`);
  }
});

/** Quita comentarios y literales para no confundirlos con sentencias. */
function statements(sql: string): string {
  return sql
    .replace(/--[^\n]*/g, '')
    .replace(/'(?:[^']|'')*'/g, "''");
}

function catalogGuardsPolicy(sql: string, name: string): boolean {
  const source = sql.replace(/\/\*[\s\S]*?\*\//g, '').replace(/--[^\n]*/g, '');
  return new RegExp(
    `IF\\s+NOT\\s+EXISTS\\s*\\(\\s*SELECT\\s+1\\s+FROM\\s+pg_policies\\s+WHERE\\s+schemaname\\s*=\\s*'public'\\s+AND\\s+tablename\\s*=\\s*([A-Za-z_][\\w]*)\\s+AND\\s+policyname\\s*=\\s*'${name}'\\s*\\)\\s+THEN\\s+EXECUTE\\s+format\\(\\$(\\w+)\\$CREATE\\s+POLICY\\s+${name}\\s+ON\\s+%I\\s+[\\s\\S]*?\\$\\2\\$,\\s*\\1\\s*\\)\\s*;\\s*END\\s+IF`, 'i'
  ).test(source);
}

/** A transactionally-created tenant-policy bundle may guard several policies for
 * the same table. Match the complete IF block and literal CREATE target, never
 * exempt a migration or unrelated DDL tail. The real replay suite also runs it. */
function catalogGuardsPolicyBundle(sql:string,name:string):boolean {
 const clean=sql.replace(/\/\*[\s\S]*?\*\//g,'').replace(/--[^\n]*/g,'');
 const blocks=[...clean.matchAll(/IF NOT EXISTS\(SELECT 1 FROM pg_policies WHERE tablename=([A-Za-z_][\w]*) AND policyname='tenant_isolation'\) THEN([\s\S]*?)END IF;/gi)];
 return blocks.some(b=>{
  const body=b[2]!;if(/\bIF\b/i.test(body))return false;
  const creates=[...body.matchAll(/EXECUTE format\((?:'CREATE POLICY ([A-Za-z_][\w]*) ON %I(?:[^']|'')*'|\$(\w+)\$CREATE POLICY ([A-Za-z_][\w]*) ON %I[\s\S]*?\$\2\$),\s*([A-Za-z_][\w]*)\)/gi)];
  return creates[0]?.[1]==='tenant_isolation'&&creates.every(c=>c[4]===b[1])&&creates.some(c=>(c[1]??c[3])===name);
 });
}
test('bundled policy guards stay within the same table and conditional block',()=>{
 const source="IF NOT EXISTS(SELECT 1 FROM pg_policies WHERE tablename=t AND policyname='tenant_isolation') THEN EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (true)',t); EXECUTE format($p$CREATE POLICY branch ON %I AS RESTRICTIVE USING(true)$p$,t); END IF;";
 assert.equal(catalogGuardsPolicyBundle(source,'branch'),true);
 assert.equal(catalogGuardsPolicyBundle(source.replace('$p$,t','$p$,other'),'branch'),false);
 assert.equal(catalogGuardsPolicyBundle(source.replace('EXECUTE format($p$', 'END IF; EXECUTE format($p$'),'branch'),false);
 assert.equal(catalogGuardsPolicyBundle('/*'+source+'*/ CREATE POLICY branch ON other USING(true)','branch'),false);
});

test('la guarda de política conserva nombre, tabla variable y bloque de ejecución', () => {
  const sql = "IF NOT EXISTS(SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename=tab AND policyname='tenant_isolation') THEN EXECUTE format($policy$CREATE POLICY tenant_isolation ON %I USING (tenant_id=(SELECT current_setting('app.tenant_id')::uuid))$policy$,tab); END IF;";
  assert.equal(catalogGuardsPolicy(sql, 'tenant_isolation'), true);
  assert.equal(catalogGuardsPolicy(sql.replace('$policy$,tab', '$policy$,other_tab'), 'tenant_isolation'), false);
  assert.equal(catalogGuardsPolicy(sql.replace("policyname='tenant_isolation'", "policyname='other_policy'"), 'tenant_isolation'), false);
  assert.equal(catalogGuardsPolicy(sql.replace('THEN', 'THEN RETURN;'), 'tenant_isolation'), false);
  assert.equal(catalogGuardsPolicy(sql.replace('ON %I', 'ON other_table'), 'tenant_isolation'), false);
  assert.equal(catalogGuardsPolicy(`/* ${sql} */ CREATE POLICY tenant_isolation ON closings USING (true)`, 'tenant_isolation'), false);
});

/** Idempotency also holds when the entire migration is one guarded transaction. */
function atomicLedgerGuard(source:string,version:number):boolean {
 const sql=source.replace(/\/\*[\s\S]*?\*\//g,'').replace(/--[^\n]*/g,'').replace(/^\\set[^\n]*/gm,'').trim();

 // psql also supports a ledger-guarded transaction. Match both meta-command
 // boundaries and the final ledger insert, while rejecting any unguarded tail.
 const conditional=/^BEGIN;\s*SELECT NOT EXISTS\s*\(SELECT\s+(?:1\s+)?FROM public\.schema_migrations WHERE version\s*=\s*(\d+)\) AS (\w+)[ \t]+\\gset\s*\\if :\2[ \t]*\n([\s\S]*?)\n\\endif\s*COMMIT;$/i.exec(sql);
 if(conditional) {
   const body=conditional[3]!;
   const ledger=/INSERT INTO public\.schema_migrations\s*\(version,\s*name\)\s*VALUES\s*\((\d+),\s*'[^']+'\);\s*$/i.exec(body);
   // PostgreSQL END is also a COMMIT alias, but CASE inside a dollar-quoted
   // PL/pgSQL body ends with the same token. Reject it only in top-level SQL.
   const topLevel = body.replace(/\$(\w*)\$[\s\S]*?\$\1\$/g, '');
   return Number(conditional[1])===version && Number(ledger?.[1])===version
     && !/^\s*\\/m.test(body) && !/^\s*(?:COMMIT|ROLLBACK)\s*;/mi.test(body)
     && !/^\s*END\s*;/mi.test(topLevel);
 }
 const outer=/^BEGIN;\s*DO\s+\$(\w*)\$([\s\S]*)\$\1\$;\s*COMMIT;$/i.exec(sql);
 if(!outer)return false;
 const body=outer[2]!.trim();
 const start=new RegExp('^(?:DECLARE\\s+(?:definition text;\\s*needle text:=\\x27[^\\x27]*\\x27;\\s*|(?:[A-Za-z_][\\w]* text;\\s*)+)?)?BEGIN\\s+IF EXISTS\\s*\\(SELECT 1 FROM schema_migrations WHERE version\\s*=\\s*'+version+'\\s*\\) THEN RETURN;\\s*END IF;', 'i');
 const end=new RegExp('INSERT INTO schema_migrations\\s*\\(version,\\s*name\\)\\s*VALUES\\s*\\('+version+',\\s*\\x27[^\\x27]+\\x27\\);\\s*END(?:\\s+\\w+)?;?$', 'i');
 return start.test(body)&&end.test(body);
}
/** The guarded DDL may be followed by independently repeatable functions/triggers.
 * Never exempt that tail: it goes through the original object/constraint checks. */
function unguardedSource(source:string,version:number):string{
 const clean=source.replace(/\/\*[\s\S]*?\*\//g,'').replace(/--[^\n]*/g,'').replace(/^\\set[^\n]*/gm,'').trim();
 const parts=/^BEGIN;\s*(DO\s+\$(\w*)\$[\s\S]*?\$\2\$;)([\s\S]*)COMMIT;$/i.exec(clean);
 return parts&&atomicLedgerGuard(`BEGIN;${parts[1]}COMMIT;`,version)?parts[3]!:source;
}
test('atomic repeatability requires full transaction, exact version, first guard and last ledger',()=>{
 const valid="BEGIN;DO $upgrade$ BEGIN IF EXISTS(SELECT 1 FROM schema_migrations WHERE version=999) THEN RETURN;END IF;CREATE TABLE example(id int);INSERT INTO schema_migrations(version,name) VALUES(999,'example');END $upgrade$;COMMIT;";
 assert.equal(atomicLedgerGuard(valid,999),true);
 assert.equal(atomicLedgerGuard(valid.replaceAll('$upgrade$',()=> '$$'),999),true);
 assert.equal(atomicLedgerGuard(valid.replaceAll('$upgrade$',()=> '$$').replace('version=999','version=998'),999),false);
 // 188: la misma guarda con espacios alrededor del igual y de la lista de columnas.
 assert.equal(atomicLedgerGuard("BEGIN;DO $upgrade$ BEGIN IF EXISTS (SELECT 1 FROM schema_migrations WHERE version = 999) THEN RETURN; END IF;CREATE TABLE example(id int);INSERT INTO schema_migrations(version, name) VALUES (999, 'example');END $upgrade$;COMMIT;",999),true);
 assert.equal(atomicLedgerGuard("BEGIN;DO $upgrade$ BEGIN IF EXISTS (SELECT 1 FROM schema_migrations WHERE version = 998) THEN RETURN; END IF;CREATE TABLE example(id int);INSERT INTO schema_migrations(version, name) VALUES (999, 'example');END $upgrade$;COMMIT;",999),false);
 for(const wrong of [valid.replace('version=999','version=998'),valid.replace('BEGIN;DO','DO'),valid+' DELETE FROM users;',valid.replace('BEGIN IF EXISTS','BEGIN CREATE TABLE other(id int);IF EXISTS'),valid.replace('THEN RETURN','THEN NULL'),valid.replace("VALUES(999,'example')","VALUES(998,'example')")])assert.equal(atomicLedgerGuard(wrong,999),false);
});

test('la guarda psql exige misma versión, bloque completo e inserción atómica',()=>{
 const valid=String.raw`BEGIN;
SELECT NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version=999) AS apply_999 \gset
\if :apply_999
CREATE TABLE example(id int);
INSERT INTO public.schema_migrations(version,name) VALUES(999,'example');
\endif
COMMIT;`;
 assert.equal(atomicLedgerGuard(valid,999),true);
 assert.equal(atomicLedgerGuard(valid.replace('SELECT 1 FROM', 'SELECT FROM'),999),true);
 const functionWithCase = 'CREATE FUNCTION example_state() RETURNS text LANGUAGE plpgsql AS $fn$ BEGIN\n'
   + "RETURN CASE WHEN true THEN 'OPEN'\nEND;\nEND $fn$;";
 assert.equal(atomicLedgerGuard(valid.replace('CREATE TABLE example(id int);',functionWithCase),999),true);
 assert.equal(atomicLedgerGuard(valid.replace('CREATE TABLE','END;\nCREATE TABLE'),999),false);
 for(const wrong of [valid.replace('version=999','version=998'),valid.replace(':apply_999',':other'),
   valid.replace('VALUES(999','VALUES(998'),valid.replace('CREATE TABLE','COMMIT;\nCREATE TABLE'),
   valid.replace('COMMIT;','DELETE FROM users;\nCOMMIT;'),valid.replace('CREATE TABLE',String.raw`\else`+'\nCREATE TABLE')])
   assert.equal(atomicLedgerGuard(wrong,999),false);
});
test('la cola de un bloque protegido conserva la validación de DDL no guardado',()=>{
 const block="BEGIN;DO $upgrade$ DECLARE t text; original text; BEGIN IF EXISTS(SELECT 1 FROM schema_migrations WHERE version=999) THEN RETURN; END IF;CREATE TABLE guarded(id int);INSERT INTO schema_migrations(version,name) VALUES(999,'test');END $upgrade$;CREATE TABLE unguarded(id int);COMMIT;";
 assert.equal(unguardedSource(block,999),'CREATE TABLE unguarded(id int);');assert.equal(unguardedSource(block,998),block);assert.equal(unguardedSource(block.replace('THEN RETURN','THEN NULL'),999),block.replace('THEN RETURN','THEN NULL'));
});
/**
 * Ignore only an adjacent dynamic DROP/CREATE pair using the same policy,
 * qualified table format and bare table variable. Any other CREATE remains
 * subject to the regular scan, including one with the same name.
 */
function withoutGuardedDynamicPolicies(source: string): string {
  const clean = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/--[^\n]*/g, '');
  const pair = /^[ \t]*EXECUTE\s+format\(\s*'DROP\s+POLICY\s+IF\s+EXISTS\s+(?<policy>[A-Za-z_]\w*)\s+ON\s+(?<table>public\.%I)'\s*,\s*(?<variable>[A-Za-z_]\w*)\s*\)\s*;\s*EXECUTE\s+format\(\s*\$(?<tag>\w+)\$CREATE\s+POLICY\s+\k<policy>\s+ON\s+\k<table>\s+(?<body>.*?)\$\k<tag>\$\s*,\s*\k<variable>\s*\)\s*;/gims;
  return clean.replace(pair, (match: string, ...args: unknown[]) => {
    const { body } = args.at(-1) as { body: string };
    // One CREATE in the format string. A multi-statement format is unproven.
    return body.includes(';') || /\b(?:CREATE|DROP|ALTER)\s+POLICY\b/i.test(body) ? match : '';
  });
}

test('dynamic policy replacement consumes only the adjacent matched DDL', () => {
  const drop = "EXECUTE format('DROP POLICY IF EXISTS example ON public.%I',relation);";
  const create = 'EXECUTE format($ddl$CREATE POLICY example ON public.%I USING (true)$ddl$,relation);';
  const pair = drop + '\n' + create;
  assert.equal(withoutGuardedDynamicPolicies(pair), '');
  for (const unguarded of [
    pair.replace('$ddl$,relation', '$ddl$,other'),
    pair.replace('CREATE POLICY example', 'CREATE POLICY other'),
    pair.replace('CREATE POLICY example ON public.', 'CREATE POLICY example ON other.'),
    drop + '\nIF flag THEN\n' + create,
    create + '\n' + drop,
    '/*' + drop + '*/\n' + create,
    pair.replace('USING (true)', 'USING (true); CREATE POLICY unsafe ON public.%I USING (true)')
  ]) assert.match(withoutGuardedDynamicPolicies(unguarded), /CREATE POLICY/);
  const unrelated = '\nCREATE POLICY example ON public.other USING (true);';
  assert.equal(withoutGuardedDynamicPolicies(pair + unrelated), unrelated);
});

/** Recognize only the guarded CREATE inside its matching same-table catalog check. */
function withoutCatalogGuardedStaticPolicies(sql: string): string {
  const guard = /^[ \t]*IF\s+NOT\s+EXISTS\s*\(\s*SELECT\s+1\s+FROM\s+pg_catalog\.pg_policies\s+WHERE\s+schemaname\s*=\s*'public'\s+AND\s+tablename\s*=\s*'(?<table>[a-z_]\w*)'\s+AND\s+policyname\s*=\s*'(?<policy>[a-z_]\w*)'\s*\)\s+THEN\s+CREATE\s+POLICY\s+\k<policy>\s+ON\s+public\.\k<table>\s+(?<body>[^;]+);\s*END\s+IF\s*;/gim;
  return sql.replace(guard, (match, _table, _policy, body: string) =>
    /\b(?:CREATE|DROP|ALTER)\s+POLICY\b/i.test(body) ? match : '');
}

test('static policy guards prove the table, policy and single conditional CREATE', () => {
  const guarded = "IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_policies WHERE schemaname='public' AND tablename='reports' AND policyname='scope') THEN\n"
    + 'CREATE POLICY scope ON public.reports AS RESTRICTIVE USING (true); END IF;';
  assert.equal(withoutCatalogGuardedStaticPolicies(guarded), '');
  for (const invalid of [
    guarded.replace('ON public.reports', 'ON public.other'),
    guarded.replace("policyname='scope'", "policyname='other'"),
    guarded.replace("schemaname='public'", "schemaname='other'"),
    guarded.replace('THEN\n', 'THEN SELECT 1;\n'),
    guarded.replace('END IF;', 'ELSE SELECT 1; END IF;'),
    guarded.replace('WHERE', 'WHERE true OR'),
  ]) assert.match(withoutCatalogGuardedStaticPolicies(invalid), /CREATE POLICY/);
  const unrelated = '\nCREATE POLICY scope ON public.other USING (false);';
  assert.equal(withoutCatalogGuardedStaticPolicies(guarded + unrelated), unrelated);
});

test('ninguna migración crea objetos sin poder repetirse', () => {
  /*
   * `CREATE TABLE`, `CREATE INDEX` y `CREATE POLICY` fallan si el objeto ya
   * existe. Hay dos formas válidas de evitarlo: `IF NOT EXISTS`, o un `DROP
   * ... IF EXISTS` del **mismo nombre** justo antes. La segunda es la única
   * forma directa para las políticas, que también pueden usar una guarda de
   * catálogo del mismo objeto en un bloque condicional.
   */
  const offenders: string[] = [];
  for (const file of upgradeFiles()) {
    const version = Number(file.match(/^algocredito_upgrade_(\d+)/)![1]);
    if (version < REPEATABLE_GUARD_FROM || publishedUnrepeatable(file)) continue;
    const source = readFileSync(`${databaseRoot}${file}`, 'utf8');
    if(atomicLedgerGuard(source,version))continue;
    const sql = statements(unguardedSource(source,version));
    // `CONCURRENTLY` puede aparecer entre el tipo de objeto y la guarda, en
    // el CREATE y en el DROP. Sin contemplarlo, el patrón tomaba esa palabra
    // por el nombre del índice y daba por infractora una migración correcta.
    //
    // La palabra también va repetida en el lookahead: sin eso el motor
    // deshace el grupo opcional al fallar la guarda y vuelve a capturarla.
    const dropped = (kind: string, name: string) => new RegExp(
      `DROP\\s+${kind}\\s+(?:CONCURRENTLY\\s+)?IF\\s+EXISTS\\s+${name}\\b`, 'i'
    ).test(sql);
    for (const match of sql.matchAll(
      /\bCREATE\s+(?:UNIQUE\s+)?(TABLE|INDEX)\s+(?:CONCURRENTLY\s+)?(?!IF\s+NOT\s+EXISTS|CONCURRENTLY\b)([A-Za-z_][\w]*)/gi
    )) {
      const kind = match[1]!.toUpperCase();
      if (dropped(kind, match[2]!)) continue;
      offenders.push(`${file}: CREATE ${kind} ${match[2]} sin IF NOT EXISTS`);
    }
    const policySql = statements(withoutCatalogGuardedStaticPolicies(withoutGuardedDynamicPolicies(unguardedSource(source, version))));
    const policies = [...policySql.matchAll(/\bCREATE\s+POLICY\s+([A-Za-z_][\w]*)/gi)];
    for (const policy of policies) {
      const guarded = new RegExp(
        `DROP\\s+POLICY\\s+IF\\s+EXISTS\\s+${policy[1]}\\b`, 'i'
      ).test(sql);
      if (!guarded && !catalogGuardsPolicy(source, policy[1]!) && !catalogGuardsPolicyBundle(source, policy[1]!)) {
        offenders.push(`${file}: CREATE POLICY ${policy[1]} sin DROP POLICY IF EXISTS previo`);
      }
    }
  }
  assert.deepEqual(
    offenders,
    [],
    'una migración no se puede reejecutar:\n' + offenders.join('\n')
  );
});

/**
 * Desde la 079 en adelante, `ADD CONSTRAINT` también va con su retirada.
 *
 * Las migraciones anteriores acumulan 96 sin guardar, repartidas en 29
 * archivos que llevan meses aplicados en producción. Reescribirlas en masa
 * arriesga más de lo que arregla: son historia, ya corrieron, y solo estorban
 * si alguien reejecuta una vieja. Lo que sí importa es que la cuenta no
 * crezca, así que la regla se aplica a lo nuevo y lo viejo queda anotado.
 */
const CONSTRAINT_GUARD_FROM = 79;

// A same-table/same-name catalog guard is additive and repeatable without
// dropping a constraint that may already protect references (H15-02).
function catalogGuardsConstraint(sql: string, name: string): boolean {
  return new RegExp(
    `IF\\s+NOT\\s+EXISTS\\s*\\(\\s*SELECT\\s+1\\s+FROM\\s+pg_constraint\\s+WHERE\\s+conrelid\\s*=\\s*'([A-Za-z_][\\w]*)'::regclass\\s+AND\\s+conname\\s*=\\s*'${name}'\\s*\\)\\s+THEN\\s+ALTER\\s+TABLE\\s+\\1\\s+ADD\\s+CONSTRAINT\\s+${name}\\b`, 'i'
  ).test(sql.replace(/\/\*[\s\S]*?\*\//g, '').replace(/--[^\n]*/g, ''));
}

test('la guarda aditiva de restricción exige el mismo catálogo, tabla, nombre y bloque', () => {
  const sql = "IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='closings'::regclass AND conname='same_key') THEN ALTER TABLE closings ADD CONSTRAINT same_key UNIQUE (id); END IF;";
  assert.equal(catalogGuardsConstraint(sql, 'same_key'), true);
  assert.equal(catalogGuardsConstraint(sql.replace('ALTER TABLE closings', 'ALTER TABLE other_table'), 'same_key'), false);
  assert.equal(catalogGuardsConstraint(sql.replace("conname='same_key'", "conname='other_key'"), 'same_key'), false);
  assert.equal(catalogGuardsConstraint(sql.replace('THEN', 'THEN RETURN;'), 'same_key'), false);
  assert.equal(catalogGuardsConstraint('ALTER TABLE closings ADD CONSTRAINT same_key UNIQUE(id)', 'same_key'), false);
  assert.equal(catalogGuardsConstraint(`-- ${sql}\nALTER TABLE closings ADD CONSTRAINT same_key UNIQUE(id)`, 'same_key'), false);
  assert.equal(catalogGuardsConstraint(`/* ${sql} */ ALTER TABLE closings ADD CONSTRAINT same_key UNIQUE(id)`, 'same_key'), false);
});

test('las migraciones nuevas pueden reejecutarse añadiendo restricciones', () => {
  const offenders: string[] = [];
  for (const file of upgradeFiles()) {
    const version = Number(file.match(/^algocredito_upgrade_(\d+)/)![1]);
    if (version < REPEATABLE_GUARD_FROM || publishedUnrepeatable(file)) continue;
    const source = readFileSync(`${databaseRoot}${file}`, 'utf8');
    if(atomicLedgerGuard(source,version))continue;
    const sql = statements(unguardedSource(source,version));
    for (const match of sql.matchAll(/\bADD\s+CONSTRAINT\s+([A-Za-z_][\w]*)/gi)) {
      const guarded = new RegExp(
        `DROP\\s+CONSTRAINT\\s+IF\\s+EXISTS\\s+${match[1]}\\b`, 'i'
      ).test(sql);
      if (!guarded && !catalogGuardsConstraint(source, match[1]!)) {
        offenders.push(`${file}: ADD CONSTRAINT ${match[1]} sin DROP previo`);
      }
    }
  }
  assert.deepEqual(offenders, [], offenders.join('\n'));
});

test('la deuda de migraciones antiguas no crece', () => {
  /*
   * Cuenta las restricciones sin guardar en lo ya publicado. Si alguien toca
   * una migración vieja y añade otra, esta cifra sube y la prueba lo dice.
   * Bajarla es bienvenido; subirla, no.
   */
  let unguarded = 0;
  for (const file of upgradeFiles()) {
    const version = Number(file.match(/^algocredito_upgrade_(\d+)/)![1]);
    if (version >= CONSTRAINT_GUARD_FROM) continue;
    const sql = statements(readFileSync(`${databaseRoot}${file}`, 'utf8'));
    for (const match of sql.matchAll(/\bADD\s+CONSTRAINT\s+([A-Za-z_][\w]*)/gi)) {
      const guarded = new RegExp(
        `DROP\\s+CONSTRAINT\\s+IF\\s+EXISTS\\s+${match[1]}\\b`, 'i'
      ).test(sql);
      if (!guarded) unguarded += 1;
    }
  }
  assert.ok(
    unguarded <= 96,
    `la deuda de migraciones antiguas subió a ${unguarded}; el tope era 96`
  );
});

test('cada migración registra su propia versión sin romper si ya está', () => {
  // Sin `ON CONFLICT`, reejecutar aborta en el `INSERT` final y deshace todo
  // lo anterior de la misma transacción.
  const offenders: string[] = [];
  for (const file of upgradeFiles()) {
    const version = Number(file.match(/^algocredito_upgrade_(\d+)/)![1]);
    if (version < REPEATABLE_GUARD_FROM) continue;
    const sql = readFileSync(`${databaseRoot}${file}`, 'utf8');
    if (!/INSERT\s+INTO\s+schema_migrations/i.test(sql)) continue;
    if(atomicLedgerGuard(sql,version))continue;
    if(unguardedSource(sql,version)!==sql && !/INSERT\s+INTO\s+schema_migrations/i.test(unguardedSource(sql,version)))continue;
    if (!/ON\s+CONFLICT\s*\(\s*version\s*\)\s*DO/i.test(sql)) {
      offenders.push(`${file}: INSERT en schema_migrations sin ON CONFLICT`);
    }
  }
  assert.deepEqual(offenders, [], offenders.join('\n'));
});

test('la comprobación de esquema mira los huecos, no solo el máximo', () => {
  /*
   * Con `max(version)` a secas, aplicar la 080 antes que la 079 deja el
   * máximo en 80 y la comprobación responde «listo» mientras las tablas de la
   * 079 no existen. Pasó, y duró 59 segundos sin que nada lo indicara.
   */
  const app = readFileSync(new URL('../src/app.ts', import.meta.url).pathname, 'utf8');
  assert.match(app, /generate_series/, 'la consulta debe recorrer el rango completo');
  assert.match(
    app,
    /missingMigrations === 0/,
    'un hueco en el historial tiene que dejar el esquema en error'
  );
});

/**
 * `migrate.sh` decide por número de versión y nunca reejecuta lo aplicado.
 *
 * Sin huella del archivo, editar una migración ya aplicada deja la corrección
 * en el repositorio sin que llegue nunca a la base, en silencio. Pasó con la
 * 079: se aplicó, se le añadió un evento al `CHECK` de notificaciones, y la
 * base se quedó con la versión anterior mientras el código esperaba la nueva.
 */
test('el script de migración compara la huella del archivo aplicado', () => {
  const script = readFileSync(
    new URL('../../deployment/scripts/migrate.sh', import.meta.url).pathname,
    'utf8'
  );
  assert.match(script, /sha256sum/, 'la huella se calcula con sha256');
  assert.match(
    script,
    /verify_checksum\s+"\$version"/,
    'toda migración ya aplicada tiene que compararse antes de saltarla'
  );
  assert.match(
    script,
    /return 65/,
    'una huella distinta debe detener el despliegue'
  );
  // Ni una variable de entorno puede volver a sellar texto que la base nunca
  // ejecutó. Corrección válida: restaurar archivo y crear migración nueva.
  assert.doesNotMatch(script, /APP_ALLOW_MIGRATION_EDITS/);
  // El sellado va después del bucle: la 082 —la que crea la columna— corre
  // detrás de la 079, la 080 y la 081.
  const sealIndex = script.indexOf('for entry in "${applied_now[@]');
  const loopEnd = script.indexOf('applied_any=true\ndone');
  assert.ok(sealIndex > loopEnd && loopEnd > 0,
    'el sellado tiene que ocurrir después de recorrer todas las migraciones');
});

test('el migrador local no repite upgrades cubiertos por un baseline', () => {
  const script = readFileSync(
    new URL('../../database/migrate-local.sh', import.meta.url).pathname,
    'utf8'
  );
  assert.match(script, /baseline_cutoff/);
  assert.match(script, /name ~ '\^baseline_v\[0-9\]\{3,\}\$'/);
  assert.match(script, /version <= baseline_cutoff/);
});

test('la migración que añade la huella admite bases ya pobladas', () => {
  // La columna es opcional: las migraciones aplicadas antes de la 082 no
  // tienen huella y no se puede inventar cuál era su texto.
  const sql = readFileSync(
    `${databaseRoot}algocredito_upgrade_082_migration_checksums.sql`,
    'utf8'
  );
  assert.match(sql, /ADD COLUMN IF NOT EXISTS checksum char\(64\)/);
  // Obligatoria sería `char(64) NOT NULL` o un `SET NOT NULL` posterior. El
  // `IS NOT NULL` de las restricciones es otra cosa y sí debe estar.
  assert.doesNotMatch(sql, /checksum\s+char\(64\)\s+NOT\s+NULL/i,
    'la columna no puede declararse obligatoria: rompería toda base existente');
  assert.doesNotMatch(sql, /ALTER\s+COLUMN\s+checksum\s+SET\s+NOT\s+NULL/i,
    'volver obligatoria la columna rompería toda base existente');
});
