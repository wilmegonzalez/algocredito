# AlgoCrédito — instrucciones para agentes

## Inicio obligatorio

Lee, en este orden, antes de trabajar:

1. [docs/PROJECT_STATE.md](docs/PROJECT_STATE.md)
2. [docs/AI_CONTEXT.md](docs/AI_CONTEXT.md)
3. Identifica módulo afectado y lee solo documentación específica necesaria.
4. [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md), [docs/DECISIONS.md](docs/DECISIONS.md), [docs/INVARIANTS.md](docs/INVARIANTS.md) y [docs/TESTING.md](docs/TESTING.md) cuando aplique.

Después inspecciona únicamente código afectado y dependencias inmediatas.

## Regla de alcance

No reconstruyas conocimiento completo del proyecto en cada tarea. `PROJECT_STATE.md`
es baseline autoritativo del estado validado. Para cambios locales, analiza solo
módulo afectado y dependencias directas.

Amplía a análisis global solo si usuario solicita auditoría, tests contradicen
documentación, aparece defecto transversal reproducible, o cambio toca invariante
arquitectónica/financiera importante.

## Versiones de schema inmutables

Una versión de schema es inmutable desde que se crea y queda lista para
aplicar. Prohibido editar una existente (por ejemplo, tocar la 100 o la 144
para un cambio nuevo): crea la siguiente versión (`NNN+1`) con su preflight y
verify, y aplícala en el próximo upgrade. Sin excepciones por comodidad,
limpieza o idempotencia; ver [docs/INVARIANTS.md](docs/INVARIANTS.md).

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
