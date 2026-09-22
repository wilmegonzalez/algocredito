# Invariantes — no romper

## Multitenancy

- Tenant viene de sesión/configuración backend, nunca de payload cliente.
- Datos tenant-owned usan tenant scope, RLS y `FORCE ROW LEVEL SECURITY`.
- No introducir `BYPASSRLS`, consultas cross-tenant ni fallback global.

## Dinero y préstamos

- Usar `numeric`/decimales; nunca float binario como autoridad financiera.
- Pago confirmado conserva allocations; suma asignada = pago.
- Waterfall: mora, interés, cargos, capital.
- Frecuencias: `WEEKLY`, `BIWEEKLY`, `MONTHLY`; mensual parte de fecha ya
  ajustada al último día válido.
- Fecha operativa/zonahoraria procede de empresa/backend.
- Void/reverso conserva original y registra compensación auditable.
- Mora, aging, saldo, capital, interés, cargos y contabilidad no se calculan
  como autoridad en frontend.

## Caja y contabilidad

- Custodia, caja, cajero, sucursal y jornada son conceptos independientes.
- Maker != checker para workflows que requieren doble control; permiso no
  permite autoaprobar propia operación.
- Solo una función operativa efectiva: `GENERAL`, `CASHIER`, `CASH_OFFICER`,
  `BUSINESS_OFFICER`. No coexistencia incompatible ni solapamiento de vigencias.
- No cambiar invariantes contables sin defecto reproducible y pruebas reales.

## Identidad y auditoría

- `PERSON`/`CEDULA`; `COMPANY`/`RNC`.
- No reescribir snapshots, documentos, recibos, contratos ni auditoría para
  reflejar estado actual.
- Idempotencia protege comandos repetibles; auditoría registra decisiones.

## Migraciones

- Nunca editar migration publicada. Crear siguiente migration.
- Antes de constraint sobre datos existentes: preflight no mutante.
- Cada cambio schema: migration, verify, baseline/manifest/checksum,
  `EXPECTED_SCHEMA_VERSION`, fresh install y matriz proporcional.
- Baseline vigente no contiene datos operativos; se genera desde historia
  canónica, no DB de desarrollo.
