# AlgoCrédito — contexto compartido para Claude Code

El panel Admin ya no vive aquí. Su código, pruebas específicas, migraciones e
instrucciones se mantienen en `/Users/wilmegonzalez/Documents/GitHub/algocredito-admin`.
Este proyecto conserva exclusivamente la aplicación pública y sus contratos de
integración. Para cambios del panel, trabajar en el proyecto hermano y leer su AGENTS.md.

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

## Trabajo conjunto entre agentes — obligatorio

Aplica el [protocolo compartido de continuidad](docs/AI_CONTEXT.md#continuidad-y-trabajo-conjunto-entre-agentes).
Todo trabajo debe quedar comprensible para Codex, Claude y cualquier otro agente,
sin depender del historial de un chat. Preserva trabajo paralelo y documenta
cambios, validaciones, decisiones y pendientes en su documento dueño.

## Financial Core protegido por semántica

**FINANCIAL CORE PROTECTED** protege comportamiento, contratos, datos,
invariantes y arquitectura financiera certificada, no archivos completos por
ruta. Consulta la política importada y `docs/FINANCIAL_CORE_SCOPE.json` para
clasificar el efecto real. Un archivo compartido admite cambios no financieros
separados; en particular, una migration legítima de Authentication/Passkeys
puede actualizar `EXPECTED_SCHEMA_VERSION` y el manifiesto global del baseline,
preservando semánticamente las estructuras financieras. Las migrations
históricas publicadas siguen siendo inmutables y las regresiones financieras
deben permanecer verdes. **BLOCKED BY PROTECTED FINANCIAL CORE** aplica solo si
el cambio altera semántica financiera certificada sin autorización específica.
Esta regla es documental, sin bloqueo técnico.

## Versiones de schema inmutables

Todo baseline o upgrade creado y probado satisfactoriamente en desarrollo
local queda **INMUTABLE**, aunque no esté publicado, desplegado ni registrado
en Git. Se conserva también la protección de versiones listas para aplicar.
La regla cubre SQL, preflight, verify, artefactos, manifiestos, checksums y
cualquier componente de esa versión, tanto en PostgreSQL principal como en
AlgoCrédito Admin, con historiales independientes.

Antes de editar, comprobar evidencia local, estado compartido e historial:
si ya fue probado, crear el siguiente upgrade secuencial de la base afectada.
Ante evidencia insuficiente, no asumir que es un borrador editable. Prohibido
reescribir historia, recalcular checksums para encubrir cambios, rebaselinear
retroactivamente o reiniciar el ledger. Los catálogos acumulativos solo se
extienden para la versión nueva, conservando todas las entradas históricas.

Aplicar el [control obligatorio de cambios](docs/DATABASE_HISTORY_IMMUTABILITY.md)
y las pruebas de instalación limpia, upgrade e idempotencia pertinentes.
Los agentes trabajan exclusivamente en local: nunca ejecutan migraciones ni
realizan cambios en producción. Ver [INVARIANTS](docs/INVARIANTS.md).

## Cierre obligatorio

Antes de responder, comprueba versión, schema, baseline, API, arquitectura,
invariantes, reglas de negocio, testing, pendientes y estado READY/BLOCKED.
Si no cambiaron, no edites docs. Si cambiaron, actualiza documento correcto:
`PROJECT_STATE` para presente/versión/schema/baseline/estado; `ARCHITECTURE` y
contrato para API; `DECISIONS` para por qué; `INVARIANTS` para regla permanente;
`TESTING` para validación. Incluye actualización necesaria en mismo commit
funcional; nunca commit de contexto aislado. Nunca incluyas secretos.
