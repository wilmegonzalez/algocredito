# ADR-012 — Integridad del origen de un hecho contable

- Estado: vigente desde la migración 127 (septiembre de 2026).
- Complementa y corrige: ADR-011 (correcciones de la auditoría), en concreto
  la prueba del origen de un hecho contable.

## Contexto

La auditoría de solo lectura posterior a la 124 confirmó trece de los catorce
hallazgos corregidos y encontró que el decimocuarto —todo hecho contable
prueba su hecho de negocio— seguía abierto por dos caminos. Los dos exigen
SQL directo con el rol de la aplicación: ningún servicio del producto los
recorre. Ese es justamente el escenario para el que la 124 puso la guarda en
la base, así que la guarda no cumplía lo que prometía.

1. **La sombra en `pg_temp`.** `accounting_source_exists_124` y las guardas de
   inserción leían las tablas de negocio sin calificar y sin `search_path`
   propio. PostgreSQL recorre el esquema temporal de la sesión **antes** que
   el resto cuando `pg_temp` no aparece en el `search_path`, y el rol de la
   aplicación puede crear tablas temporales. Bastaba

   ```sql
   CREATE TEMP TABLE payments (id uuid, tenant_id uuid);
   INSERT INTO pg_temp.payments VALUES ('<inventado>', '<empresa>');
   ```

   para que la comprobación diera por bueno un cobro inexistente y entrara un
   asiento de puro resultado (Dr gasto / Cr ingreso) sobre un origen que no
   existe. El bloqueador `ORPHAN_ACCOUNTING_EVENTS` lo detectaba e impedía
   cerrar, pero la balanza y el mayor ya llevaban la cifra inventada.

   Las funciones de la 124 que sí fijaban `search_path = pg_catalog, public`
   tampoco estaban a salvo: al no nombrar `pg_temp`, seguía yendo primero.

2. **El segundo hecho sobre el mismo cobro.** La idempotencia del motor es
   `<tipo de operación>:<origen>:<id>`, y el único índice único era el de esa
   clave. Un segundo hecho contable sobre un cobro ya contabilizado, con otro
   tipo de operación y otra clave, entraba, se asentaba y ningún bloqueador lo
   veía: su origen existe, su asiento cuadra y la cobertura solo pregunta si
   el hecho de negocio tiene *algún* hecho contable. El período cerraba limpio
   con un resultado que ningún hecho de negocio explicaba.

## Decisión

**El `search_path` de una función contable no lo elige quien la llama.** Toda
función `accounting_*` fija `search_path = pg_catalog, public, pg_temp`, con
`pg_temp` nombrado y en último lugar, y las guardas del camino de escritura
citan sus tablas como `public.<tabla>`. Ninguna pasa a `SECURITY DEFINER`: la
comprobación del origen tiene que seguir viendo solo la empresa que escribe,
bajo su propia RLS, y convertirla en definidor le daría la visión del dueño
del esquema sin necesidad demostrada.

**Un hecho de negocio tiene un solo hecho contable vivo.** Dos índices únicos
parciales sobre `(tenant_id, source_type, source_id)`:

- `accounting_event_one_live_per_source_127`, para los hechos que no son
  reverso ni reclasificación;
- `accounting_event_one_reclassification_per_source_127`, para la
  reclasificación histórica de la 124, que convive con el hecho del cobro
  pero tampoco se repite.

El reverso queda fuera de los dos: lleva `reversal_of_event_id` y
`accounting_event_one_reversal_120` ya lo limita a uno por hecho revertido.
El predicado no se inventó: sale de los datos: el único caso real de dos
hechos vivos sobre el mismo origen es `LOAN_PAYMENT` +
`LOAN_PAYMENT_RECLASSIFICATION` sobre un cobro anterior a la 120. Y como esa
reclasificación es un hecho histórico que solo escribió el relleno de la 124,
la guarda de inserción rechaza desde la 127 cualquier intento de crear otra
(`ACCOUNTING_EVENT_OPERATION_NOT_ALLOWED`): así no queda un hueco libre por
cobro para colar un hecho de más.

**La migración aborta, no corrige.** Si la base ya trae dos hechos contables
vivos sobre el mismo hecho de negocio, la 127 falla con el número de casos y
las empresas afectadas, y no toca nada. Decidir cuál sobra —y revertirlo o
cancelarlo— es contable, no algo que un relleno pueda resolver solo.

## Consecuencias

- El rol de la aplicación ya no puede fabricar un origen ni duplicar un hecho
  contable, tenga o no acceso a SQL directo. La defensa deja de depender de
  que el `search_path` de la sesión sea el esperado.
- Una instalación con duplicados no migra hasta que alguien los resuelve. Es
  deliberado: avanzar dejaría el defecto dentro de un esquema que promete lo
  contrario.
- La reclasificación de cobros anteriores a la 120 queda cerrada a la
  migración que la escribió. Si algún día hiciera falta rehacerla, será con
  una migración nueva que la habilite explícitamente.
- Sin cambios en servicios, API ni pantallas: el camino honesto pasa por los
  mismos códigos y las mismas cifras.

## Alternativas descartadas

- **Convertir la comprobación del origen en `SECURITY DEFINER`.** Resolvía la
  sombra, pero le daba la visión del dueño del esquema a una función que se
  llama en cada inserción y que debe quedarse dentro de la empresa que
  escribe. Fijar el `search_path` basta.
- **Retirar al runtime el privilegio de crear objetos temporales.** Cierra
  este vector concreto, no la clase: cualquier función que resolviera nombres
  sin calificar seguiría dependiendo del `search_path` de la sesión. Puede
  añadirse como refuerzo, no como la corrección.
- **Un único índice sobre `(tenant_id, source_type, source_id)` sin
  excepciones.** Habría que borrar o reescribir las reclasificaciones de la
  124, que son historia contable legítima.
- **Corregir los duplicados en la propia migración.** Elegir qué hecho
  sobrevive cambia el resultado del período; no es una decisión de un relleno.
