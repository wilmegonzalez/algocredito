# AlgoCrédito — instrucciones para agentes

El panel Admin ya no vive aquí. Su código, pruebas específicas, migraciones e
instrucciones se mantienen en `/Users/wilmegonzalez/Documents/GitHub/algocredito-admin`.
Este proyecto conserva exclusivamente la aplicación pública y sus contratos de
integración. Para cambios del panel, trabajar en el proyecto hermano y leer su AGENTS.md.

## Inicio obligatorio

Lee, en este orden, antes de trabajar:

1. [docs/PROJECT_STATE.md](docs/PROJECT_STATE.md)
2. [docs/AI_CONTEXT.md](docs/AI_CONTEXT.md)
3. Identifica módulo afectado y lee solo documentación específica necesaria.
4. [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md), [docs/DECISIONS.md](docs/DECISIONS.md), [docs/INVARIANTS.md](docs/INVARIANTS.md) y [docs/TESTING.md](docs/TESTING.md) cuando aplique.

Después inspecciona únicamente código afectado y dependencias inmediatas.

## Trabajo conjunto entre agentes — obligatorio

Todo trabajo de Codex, Claude u otro agente de IA debe dejar contexto compartido
suficiente para que los demás continúen sin depender de este chat. Aplica el
[protocolo de continuidad](docs/AI_CONTEXT.md#continuidad-y-trabajo-conjunto-entre-agentes):
consultar el estado vigente, preservar trabajo paralelo y dejar cambios, pruebas,
decisiones, pendientes y límites de autorización en el documento correspondiente.
No dar por enterados a otros agentes solo por haberlo explicado al usuario.

## Regla de alcance

No reconstruyas conocimiento completo del proyecto en cada tarea. `PROJECT_STATE.md`
es baseline autoritativo del estado validado. Para cambios locales, analiza solo
módulo afectado y dependencias directas.

Amplía a análisis global solo si usuario solicita auditoría, tests contradicen
documentación, aparece defecto transversal reproducible, o cambio toca invariante
arquitectónica/financiera importante.

## Financial Core protegido por semántica

### FINANCIAL CORE — PROTECTED / CLOSED

**FINANCIAL CORE READY. FINANCIAL CORE PROTECTED.** En el alcance certificado:
P0 abiertos demostrados: **0**; P1 abiertos demostrados: **0**. La evidencia
vigente registrada es P0-1 21/21 PASS, P0-2 149/149 PASS, P0-3 200/200 PASS,
P0-4 31/31 PASS, PostgreSQL 493/493 PASS (0 FAIL, 0 SKIP), backend 953 PASS,
frontend 1109/1109 PASS y schema 145. Estos resultados son evidencia local
registrada, no una nueva ejecución. **Esto no significa READY FOR PRODUCTION.**

La protección aplica a la semántica financiera certificada: comportamiento,
contratos, datos, invariantes y arquitectura que determinan resultados
financieros. No congela archivos enteros por contener referencias financieras
ni bloquea automáticamente por ruta. Antes de un cambio con posible impacto,
lee la [política canónica](docs/FINANCIAL_CORE_PROTECTED_BASELINE.md) y el
[inventario de alcance](docs/FINANCIAL_CORE_SCOPE.json); clasifica el cambio por
su efecto real, no solo por los archivos que toca.

Continúan protegidos, según los nombres reales del repositorio:

- Loans y amortización.
- Payments, allocations y reversos de pagos.
- Cash, custodia, denominaciones, transferencias y cierres.
- Accounting, accounting events/components, ledger, journals, reversos,
  períodos y Financial Reporting.
- Integraciones financieras de Payroll, Operational Expenses y conciliación.
- Suites financieras P0 y Financial E2E relacionadas con P0-1/P0-2/P0-3/P0-4.

La semántica de estos dominios y sus pruebas P0 está **CERRADA / PROTEGIDA**.
Los agentes y modelos **NO ESTÁN AUTORIZADOS** a modificarla por refactor, optimización,
limpieza, estilo, warnings, modernización, arquitectura, reducción de
duplicación, actualización de dependencias, tareas no relacionadas ni prompts
genéricos como «mejora el sistema», «optimiza el backend», «refactoriza»,
«limpia el código» o «corrige warnings». Tampoco se infiere autorización por
contexto, recomendación del agente, test fallido o cambio indirecto cuando la
modificación altera dicha semántica.

Un archivo compartido puede modificarse sin autorización financiera especial
si el cambio está separado y no altera comportamiento, contratos, datos,
invariantes ni arquitectura financiera certificada. Esto incluye actualizar
`EXPECTED_SCHEMA_VERSION` y `database/algocredito_baseline.json` para una
migración legítima exclusivamente no financiera, como Authentication,
Passkeys/WebAuthn o Users. Las migraciones nuevas no financieras están
permitidas; las migraciones financieras publicadas siguen siendo inmutables.
La integridad de migraciones y las regresiones financieras globales deben
validarse, y las estructuras financieras existentes deben permanecer
semánticamente iguales.

Antes de detener una tarea, determina si el cambio modifica realmente la
semántica protegida. Si sí, solo se modifica el Financial Core con autorización
explícita del usuario para un defecto, requisito funcional, vulnerabilidad o
incompatibilidad concreta. Sin ella, **DETENTE** y reporta
**BLOCKED BY PROTECTED FINANCIAL CORE**, indicando el comportamiento o contrato
financiero afectado, el motivo y la autorización específica necesaria. Si no,
continúa con el cambio no financiero y su validación apropiada.

Con autorización explícita: reproduce primero el defecto (RED cuando aplique),
cambia lo mínimo, reutiliza/mejora/extiende el motor, ledger y auditoría
existentes —nunca crees sistemas financieros paralelos—, preserva datos e
historia, actualiza pruebas sin reducirlas y ejecuta P0-1/P0-2/P0-3/P0-4,
PostgreSQL completo y regresiones afectadas. No borres casos P0, no conviertas
fallos en skips ni relajes assertions para ocultar regresiones. Documenta la
razón si cambia una expectativa por un contrato autorizado. Actualiza la
evidencia y solo vuelve a declarar READY/PROTECTED tras recertificar; un P0/P1
abierto impide declararlo.

Es una protección documental: **no** añadir hashes, guardas CI, hooks,
permisos read-only ni otros bloqueos técnicos. No rebaselinear automáticamente.
Los requisitos separados de instalación, restore, release, servicios externos
y smoke post-deploy siguen determinando READY FOR PRODUCTION.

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

## Durante tarea

`PROJECT_STATE.md`, `DECISIONS.md` e `INVARIANTS.md` son autoridad hasta que
evidencia real indique contrario. No revalides estados READY ni reconstruyas
auditoría por defecto. Excepciones: defecto reproducible, test fallando,
contradicción real o solicitud explícita.

### Despliegue fácil de operar

- Diseña instalación y actualización para que una persona junior pueda seguir
  un camino corto, con defaults seguros y sin preparar claves o herramientas
  que no sean imprescindibles. Explica cada prerrequisito en lenguaje directo.
- Mantén un único flujo recomendado con scripts y documenta la ejecución
  manual equivalente en los mismos pasos. El flujo manual no debe omitir
  respaldos, validación de migraciones, salud, integridad ni rollback seguro.
- Las firmas de paquetes son opcionales; las huellas SHA-256 y el origen de
  descarga confiable siguen siendo obligatorios. Si un paquete está firmado, la
  firma debe validarse y un fallo debe detener instalación o actualización.
- Antes de añadir otra exigencia, demuestra por qué es necesaria y automatiza
  su preparación cuando sea posible.

## Reglas inviolables

- Código vigente vive en `backend/`, `frontend/`, `database/` y `deployment/`
  en la raíz del repositorio. No existe layout `outputs/` alternativo.
- Angular presenta; backend y PostgreSQL deciden tenant, permisos, dinero,
  fecha operativa y transiciones.
- Tenant nunca viene del cliente. Mantén RLS/FORCE RLS, aislamiento, auditoría,
  transacciones e idempotencia.
- No modifiques migraciones publicadas. Nueva migración requiere preflight si
  endurece datos existentes, verify, baseline, versión esperada y pruebas.
- No cambies reglas financieras, contables, contratos externos ni invariantes
  sin alcance explícito y evidencia reproducible.
- No expongas secretos, tokens, credenciales ni datos privados en código, docs
  o resultados.

## Cierre obligatorio

Antes de finalizar, comprueba si cambió versión, schema, baseline, API,
arquitectura, decisiones, invariantes, reglas de negocio, comandos/testing,
estado READY/BLOCKED o pendiente conocido.

| Cambio real | Actualiza |
| --- | --- |
| Schema/baseline | `PROJECT_STATE`; `INVARIANTS`, `TESTING` y DB docs si aplica |
| Contrato API | `ARCHITECTURE` y contrato específico |
| Decisión/regla permanente | `DECISIONS`; `INVARIANTS` si no puede romperse |
| Versión/estado/pendiente | `PROJECT_STATE` |
| Cambio local sin impacto global | Ningún documento global |

Documentación necesaria forma parte del mismo commit funcional. No crear commit
posterior de “actualización de contexto” ni editar docs por rutina.
