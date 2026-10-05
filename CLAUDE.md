# AlgoCrédito — contexto compartido para Claude Code

@docs/PROJECT_STATE.md
@docs/AI_CONTEXT.md
@docs/INVARIANTS.md
@docs/DECISIONS.md
@docs/TESTING.md
@docs/FINANCIAL_CORE_PROTECTED_BASELINE.md

## Inicio obligatorio

1. Lee este archivo y `PROJECT_STATE.md`.
2. Identifica módulo afectado.
3. Lee solo documentación específica y los documentos importados que apliquen.
4. Inspecciona solo código afectado y dependencias inmediatas.

Lee `docs/ARCHITECTURE.md` antes de cambio arquitectónico, no por rutina.

No reconstruyas conocimiento completo del repositorio por tarea. Para cambio
local revisa módulo y dependencias directas. Análisis global solo si usuario lo
solicita, tests contradicen documentación, existe defecto transversal
reproducible o se modifica invariante arquitectónica/financiera.

`PROJECT_STATE.md` define estado vigente; `INVARIANTS.md` restricciones;
`DECISIONS.md` decisiones ya resueltas; `TESTING.md` validación proporcional.
No revalides estados READY por defecto. Solo amplía análisis ante defecto
reproducible, test fallando, contradicción real o solicitud explícita.

## Financial Core protegido

**FINANCIAL CORE PROTECTED**: consultar la política importada y
`docs/FINANCIAL_CORE_SCOPE.json` antes de editar. Core y pruebas P0 son NO TOCAR
sin autorización explícita del usuario para un defecto/requisito concreto;
un prompt genérico no la concede. Seguir la recertificación documentada antes
de volver a declarar protegido. Esta regla es documental, sin bloqueo técnico.

## Versiones de schema inmutables

Una versión de schema es inmutable desde que se crea y queda lista para
aplicar. Prohibido editar una existente (por ejemplo, tocar la 100 o la 144
para un cambio nuevo): crea la siguiente versión (`NNN+1`) con su preflight y
verify, y aplícala en el próximo upgrade. Sin excepciones por comodidad,
limpieza o idempotencia; ver [docs/INVARIANTS.md](docs/INVARIANTS.md).

## Cierre obligatorio

Antes de responder, comprueba versión, schema, baseline, API, arquitectura,
invariantes, reglas de negocio, testing, pendientes y estado READY/BLOCKED.
Si no cambiaron, no edites docs. Si cambiaron, actualiza documento correcto:
`PROJECT_STATE` para presente/versión/schema/baseline/estado; `ARCHITECTURE` y
contrato para API; `DECISIONS` para por qué; `INVARIANTS` para regla permanente;
`TESTING` para validación. Incluye actualización necesaria en mismo commit
funcional; nunca commit de contexto aislado. Nunca incluyas secretos.
