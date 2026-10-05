# Contexto rápido de IA — AlgoCrédito

**FINANCIAL CORE PROTECTED** protege semántica financiera certificada, no
archivos enteros por ruta. Antes de un cambio con posible impacto, consulta la
[política](FINANCIAL_CORE_PROTECTED_BASELINE.md) y el
[inventario](FINANCIAL_CORE_SCOPE.json); determina el efecto real. Los cambios
separados que no alteran esa semántica —incluidos metadatos globales de schema
para una migration exclusivamente no financiera— pueden continuar sin
autorización financiera especial. Es protección documental; no certifica
producción ni añade bloqueos técnicos.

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

## Control de obsolescencia

Versión, schema, baseline, estado validado y pendientes conocidos se declaran
solo en `PROJECT_STATE.md`. Otros documentos los referencian, no los repiten;
duplicarlos crea contradicción. Si un documento contradice `PROJECT_STATE.md`,
`PROJECT_STATE.md` gana y el otro documento se corrige en el mismo commit.

`AGENTS.md` y `CLAUDE.md` son instrucciones, no bases de conocimiento. Cambio
funcional que cambie una respuesta anterior actualiza documento dueño en mismo
commit. Cambio local sin impacto global no toca docs globales.
