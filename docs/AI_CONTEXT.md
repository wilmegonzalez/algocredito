# Contexto rápido de IA — AlgoCrédito

## Integración final de los reportes · Candidato 230

El cierre funcional de los reportes se integra en el principal con 50 fichas,
150 formatos y 53 lectores programables. La cadena 218–230 continúa después
del baseline 217. Admin004 admite el candidato mediante un parche de revisión.
[Continuidad y procedimiento](REPORTS_R4_INTEGRATION_230.md).

## Panel Admin: proyecto independiente —2026-10-31

El frontend, backend y schema propios del panel se mantienen exclusivamente en
`/Users/wilmegonzalez/Documents/GitHub/algocredito-admin`.
No editar ni reconstruir Admin en este checkout público. Aquí permanecen el
API público, workers, Financial Core, historial principal, puente SQL y custodio
documental. Las utilidades compartidas necesarias se copiaron al proyecto Admin.
Las pruebas cruzadas se componen en temporales desde ambos checkouts; no hay
imports runtime ni fuentes enlazadas entre proyectos. [Guía Admin](../../algocredito-admin/README.md).


**FINANCIAL CORE PROTECTED** protege semántica financiera certificada, no
archivos enteros por ruta. Antes de un cambio con posible impacto, consulta la
[política](FINANCIAL_CORE_PROTECTED_BASELINE.md) y el
[inventario](FINANCIAL_CORE_SCOPE.json); determina el efecto real. Los cambios
separados que no alteran esa semántica —incluidos metadatos globales de schema
para una migration exclusivamente no financiera— pueden continuar sin
autorización financiera especial. Es protección documental; no certifica
producción ni añade bloqueos técnicos.

## Baselines y upgrades inmutables desde desarrollo local

Todo baseline/upgrade ya creado y probado satisfactoriamente es inmutable,
incluso sin publicación ni commit. Incluye SQL, preflight, verify, manifiestos,
checksums y artefactos de principal y Admin, con historiales independientes.
Antes de editar, aplicar el [control obligatorio](DATABASE_HISTORY_IMMUTABILITY.md):
comprobar evidencia, conservar la versión y crear la siguiente si corresponde.
No reescribir ledger, huellas ni baselines históricos. Trabajo solo local;
ninguna migración ni modificación en producción por agentes.

## Producto y repositorio

AlgoCrédito administra crédito, cartera, cobranza, caja y contabilidad para
empresas. Monorepo vigente:

```text
backend/     API Express + TypeScript, reglas de dominio
frontend/    Angular, UX y clientes HTTP
database/    PostgreSQL, migraciones, verify y baseline
deployment/  build, instalación, backup y gates operativos
```

Este es el único layout soportado; scripts, tests y docs usan esas rutas
directamente. El layout anterior bajo `outputs/` no existe ni tiene compatibilidad.
Carpetas `algocredito/` y `work/` son legado/respaldo; no son producto vigente.

## Flujo autoritativo

`Angular / móvil → API Node.js → servicio transaccional → PostgreSQL`.

Frontend nunca decide saldo, aging, mora, interés, cargos, waterfall,
contabilidad, tenant, permisos ni fecha operativa. Backend resuelve sesión,
tenant y autorización; PostgreSQL garantiza integridad, RLS y concurrencia.

## Módulos críticos

- Identidad: auth, sesiones DPoP, MFA, usuarios, roles, sucursales y políticas.
- Crédito: clientes, productos, préstamos, contratos, garantías y desembolsos.
- Pagos/caja: pagos confirmados, recibos históricos, caja, custodia,
  conciliación, jornadas, maker-checker.
- Cartera: asignación de oficiales, cobranza, mora, aging, metas y reportes.
- Contabilidad/auditoría: hechos inmutables, períodos, libro y trazabilidad.
- Suscripción: catálogo/entitlements externos AlgoBack; no mezcla pagos SaaS
  con pagos de préstamos.

## Conceptos que no deben confundirse

- Persona: `PERSON` usa `CEDULA`; empresa: `COMPANY` usa `RNC`.
- Rol/permisos autorizan acciones. Función operativa describe trabajo:
  `GENERAL`, `CASHIER`, `CASH_OFFICER`, `BUSINESS_OFFICER`.
- Caja física, cajero, sucursal y sesión de caja son entidades diferentes.
- Recibos y contratos conservan snapshots históricos; no se recalculan desde
  estado actual.

## Lectura siguiente

- Estado validado y límites conocidos: [PROJECT_STATE.md](PROJECT_STATE.md).
- Arquitectura y rutas de documentación profunda: [ARCHITECTURE.md](ARCHITECTURE.md).
- Restricciones: [INVARIANTS.md](INVARIANTS.md).
- Validación proporcional: [TESTING.md](TESTING.md).

## Propiedad documental

| Documento | Responde |
| --- | --- |
| `PROJECT_STATE.md` | Qué existe y estado presente validado |
| `DECISIONS.md` | Por qué decisión importante ya fue tomada |
| `INVARIANTS.md` | Qué no puede romperse |
| `ARCHITECTURE.md` | Cómo está construido y dónde profundizar |
| `TESTING.md` | Cómo validar cambio proporcionalmente |
| Este archivo | Mapa de entrada, no enciclopedia |

## Continuidad y trabajo conjunto entre agentes

Regla expresa del propietario (2026-10-20): el trabajo de cualquier agente de IA
debe formar parte de un esfuerzo compartido, con estado comprensible y accesible
para los demás agentes, sin depender de memoria privada ni de un chat concreto.

1. Antes de actuar, leer el estado vigente y las instrucciones del proyecto;
   revisar los cambios existentes y el alcance afectado para reconocer trabajo
   paralelo. No asumir que lo recordado de una sesión sigue vigente.
2. Antes de editar un archivo compartido, volver a leer su contenido actual.
   Preservar aportes ajenos; no sobrescribirlos, revertirlos ni atribuirlos como
   propios. Si existe una interferencia real, resolverla por el mecanismo de
   coordinación disponible o comunicar el bloqueo antes de alterar ese trabajo.
3. Dejar en el documento dueño qué cambió, por qué, qué se verificó y con qué
   resultado, qué queda pendiente y cuál es el siguiente paso. Distinguir
   implementación de diseño y PASS, FAIL, SKIP y NOT RUN; enlazar evidencia
   revisable sin secretos. Registrar autorizaciones y límites que afecten la
   continuación, sin inferir ni ampliar permisos.
4. Actualizar el estado compartido al cerrar una etapa relevante y antes de
   entregar, interrumpir o transferir trabajo. Si una tarea queda incompleta,
   dejar alcance, archivos afectados, resultados disponibles y pasos seguros
   para retomarla. No presentar una prueba o proceso todavía en curso como PASS.
5. Mantener una fuente de verdad por tema: PROJECT_STATE para estado vigente;
   DECISIONS para decisiones; INVARIANTS para restricciones; ARCHITECTURE y
   contratos de módulo para interfaces; TESTING para validación. Para cambios
   locales sin impacto global basta el documento del módulo o informe pertinente;
   no duplicar resultados ni crear bitácoras paralelas por agente.
6. Distinguir cortes históricos del estado actual. Al cambiar una conclusión,
   actualizar la conclusión vigente y señalar qué evidencia anterior sustituye,
   conservando trazabilidad. No dejar bloqueos ya resueltos como pendientes
   actuales ni declarar resueltos los que no se hayan comprobado.

La respuesta final al usuario resume el resultado, pero no sustituye este
registro compartido. Esta regla no autoriza cambios financieros, migraciones,
commits, despliegues ni mensajes a terceros fuera del alcance aprobado.

## Control de obsolescencia

Versión, schema, baseline, estado validado y pendientes conocidos se declaran
solo en `PROJECT_STATE.md`. Otros documentos los referencian, no los repiten;
duplicarlos crea contradicción. Si un documento contradice `PROJECT_STATE.md`,
`PROJECT_STATE.md` gana y el otro documento se corrige en el mismo commit.

`AGENTS.md` y `CLAUDE.md` son instrucciones, no bases de conocimiento. Cambio
funcional que cambie una respuesta anterior actualiza documento dueño en mismo
commit. Cambio local sin impacto global no toca docs globales.
