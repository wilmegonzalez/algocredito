# Gestión y asignación de cartera

## Alcance

El módulo `portfolio-management` permite previsualizar, guardar y reutilizar
segmentos de préstamos, y asignar los resultados a un cobrador responsable con
un contexto operativo opcional: equipo, sucursal real, ruta o campaña.

No es un segundo motor financiero. Los saldos, vencimientos, mora, riesgo y
antigüedad proceden de la proyección vigente de `portfolio-aging`, calculada
por el backend con fecha operativa y zona horaria del tenant.

## Modelo operativo

- `portfolio_segments` conserva criterios configurables por tenant.
- `portfolio_targets` define equipos, rutas y campañas.
- `branches` define sucursales reales dentro del tenant.
- `portfolio_target_members` conserva sus integrantes.
- `portfolio_assignment_jobs` representa una operación masiva idempotente.
- `portfolio_assignment_job_items` materializa la selección estable antes de
  procesarla.
- `loan_portfolio_assignments` conserva el historial inmutable de responsables.
- `loans.assigned_to` continúa siendo el responsable efectivo utilizado por
  los controles vigentes de acceso del cobrador.

Un equipo, ruta o campaña aporta contexto y agrupación, pero no
reemplaza al cobrador responsable. La asignación exige siempre
`responsibleUserId`; pertenecer a un destino no concede acceso automático a
todos sus préstamos.

Asignar a una sucursal actualiza `loans.servicing_branch_id` y registra una
transferencia inmutable. No modifica `origin_branch_id`, saldo, cronograma,
contratos ni pagos históricos.

## Filtros

La consulta se ejecuta y pagina en PostgreSQL. Admite combinación de:

- monto original, capital pendiente y monto vencido;
- antigüedad, riesgo, estado y moneda;
- producto, garantía, valor y relación saldo/garantía;
- provincia, municipio y sector;
- responsable, sucursal, ruta y campaña;
- fechas de desembolso y próximo vencimiento;
- promesas de pago, gestiones recientes o préstamos sin gestión.

Los resúmenes se separan por moneda. Nunca se suman DOP, USD o EUR en un mismo
total.

## Asignación y concurrencia

Las operaciones grandes se procesan en segundo plano por lotes. La selección
queda materializada antes de iniciar para que los resultados no cambien a
mitad de la operación.

El worker:

1. reclama trabajos con `FOR UPDATE SKIP LOCKED`;
2. procesa elementos pendientes dentro del tenant;
3. conserva responsable anterior, nuevo, fechas y motivo;
4. evita asignaciones activas o programadas incompatibles mediante índices
   únicos;
5. actualiza `loans.assigned_to` únicamente cuando la asignación está activa;
6. puede reanudarse después de un reinicio sin duplicar efectos.

Una fecha futura crea una asignación programada. Al llegar la fecha operativa,
el reconciliador termina la asignación anterior y activa la nueva. Las fechas
no se derivan del dispositivo del usuario.

## Permisos

- `portfolio.segments.view`: consultar criterios, resultados e historial.
- `portfolio.segments.manage`: crear y modificar segmentos.
- `portfolio.targets.manage`: administrar destinos e integrantes.
- `portfolio.assign`: asignar y reasignar cartera.
- `portfolio.export`: exportar resultados autorizados.

El owner conserva acceso total. Administradores y supervisores requieren
permisos explícitos. Un cobrador no recibe estos permisos por defecto y solo
consulta clientes y préstamos cuyo responsable efectivo sea él.

Todas las rutas resuelven el tenant desde la sesión, aplican contexto RLS y no
aceptan un `tenantId` del frontend.

## Auditoría y trazabilidad

Se auditan:

- creación y modificación de segmentos y destinos;
- criterios de la selección;
- creación y resultado del trabajo;
- préstamo afectado, responsable anterior y nuevo;
- fechas, actor y motivo.

El historial operativo está disponible en la pantalla de gestión de cartera y
en `GET /api/portfolio-management/assignment-history`.

## Rendimiento y límites

- Paginación y filtros se ejecutan en PostgreSQL.
- Las asignaciones masivas son asíncronas e informan progreso.
- La exportación CSV sincrónica se limita a 10 000 filas; para un volumen mayor
  responde de forma controlada y debe incorporarse un exportador asíncrono.
- Los índices compuestos de la migración `034` comienzan por `tenant_id`.
- Antes de añadir nuevos índices deben revisarse planes reales con
  `EXPLAIN (ANALYZE, BUFFERS)`.

## Preparación futura

El historial y los destinos permiten añadir después metas por cartera,
incentivos, rutas geográficas, priorización y scoring de cobranza. Ninguna de
esas capacidades está activa todavía y no debe inferirse un pago de incentivos
desde una asignación.

## Verificación

```bash
npm run build
node --import tsx --test test/portfolio-management.test.ts
RUN_POSTGRES_TESTS=1 \
  node --import tsx --test test/postgres-portfolio-management.test.ts
```

La prueba PostgreSQL valida filtros combinados, historial, restricciones
concurrentes y aislamiento entre tenants. Debe ejecutarse en un entorno que
permita conectar al servidor PostgreSQL real.
