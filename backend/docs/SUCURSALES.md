# Sucursales

## Diagnóstico inicial

Antes de la migración `041` existían referencias parciales a `BRANCH` como un
tipo de destino genérico de gestión de cartera. No existía una entidad
relacional de sucursal, alcance de usuarios, integridad tenant+sucursal ni
semántica separada para origen, administración y recepción de pagos.

| Área | Estado inicial | Riesgo detectado | Estado actual |
|---|---|---|---|
| Entidad sucursal | Ausente | Texto/destino no reutilizable | `branches` tenant-owned |
| Usuarios | Ausente | Sin alcance por sucursal | M:N con una principal activa |
| Clientes | Ausente | Duplicación futura | Origen + atención actual |
| Préstamos | Parcial | `BRANCH` era destino genérico | Origen + administración + transferencias |
| Pagos | Ausente | Se perdía lugar histórico de cobro | Sucursal de recepción inmutable |
| Cartera | Parcial | Destino ambiguo | Sucursal real separada de equipo/ruta/campaña |
| Metas | Preparado, no activo | Alcance incompleto | Una o varias sucursales |
| Aging/tasa ponderada | UI incompleta | Filtro sin fuente | Filtro y snapshot relacional |
| Dashboard/reportes | Parcial | Sin contexto común | RLS de sucursal + métricas comparativas |
| Auditoría | Parcial | Sin alcance de lectura por sucursal | Eventos relacionados y RLS restrictivo por sucursal |

## Modelo

- `branches`: catálogo por tenant; código único por empresa y una sucursal
  principal activa.
- `user_branch_assignments`: alcance M:N, asignación principal y revocación.
- `client_branch_transfers`: historial de la sucursal que atiende al cliente.
- `loan_branch_transfers`: historial de administración de la cartera.
- `collection_goal_branch_scopes`: metas dirigidas a una o varias sucursales.

Columnas directas:

- clientes: `origin_branch_id`, `servicing_branch_id`;
- préstamos: `origin_branch_id`, `servicing_branch_id`;
- pagos: `collection_branch_id`, `collection_branch_source`;
- gestiones y promesas: `servicing_branch_id`;
- snapshots analíticos: origen y administración;
- asignaciones masivas: sucursal anterior y nueva.

Datos heredados:

- cuotas, contratos, garantías y documentos heredan la sucursal del préstamo;
- recibos heredan la sucursal del pago;
- auditoría conserva el recurso y los valores de sucursal del evento.

## Acceso

El tenant continúa siendo el límite principal. El middleware resuelve las
sucursales autorizadas desde la sesión, nunca desde un tenant enviado por
Angular. El encabezado `X-Branch-Id` solo selecciona una sucursal previamente
autorizada o `ALL` para usuarios con `branches.view-all`.

PostgreSQL aplica una política RLS restrictiva adicional sobre las tablas con
sucursal directa. Los jobs internos conservan el contexto tenant y pueden
operar consolidados sin aceptar alcance desde clientes externos.

El owner ve todas las sucursales. Administradores necesitan permisos
explícitos. Un usuario no puede ampliar su propio alcance y una sucursal no
puede desactivarse si dejaría empleados sin otra sucursal activa.

## Operaciones

- En una vista consolidada, una nueva operación usa la sucursal principal del
  usuario; en una vista de sucursal usa esa sucursal.
- Transferir un cliente cambia solo su sucursal de atención.
- Transferir un préstamo cambia solo su sucursal administradora.
- La sucursal de origen nunca se sobrescribe.
- El pago conserva dónde fue recibido aunque luego se transfiera el préstamo.
- Archivar conserva datos e historial y bloquea operaciones nuevas.

## Migraciones

1. `041`: entidad, backfill, relaciones, restricciones, historial y permisos.
2. `042`: defaults seguros para inserciones heredadas.
3. `043`: contexto de request, RLS restrictivo y sucursal histórica del pago.
4. `044`: sucursal principal y asignación automática para tenants/usuarios
   creados después del backfill.
5. `045`: sucursal histórica de auditoría con backfill solo determinístico.
6. `046`: RLS restrictivo de lectura para auditoría operativa.
7. `047`: sucursal auditable en nuevas asignaciones automáticas de miembros.

Cada migración posee verificación independiente. La recuperación usa el
respaldo previo normal: no debe borrarse una sucursal aplicada ni revertirse
una transferencia financiera mediante eliminación.

## Límites deliberados

- Una sucursal no es una caja ni una sesión de caja.
- Caja y conciliación operativa se implementan en las migraciones `048` y
  `049`, conservando sucursal administradora y sucursal real de cobro como
  conceptos diferentes.
- Un canal bancario/digital puede usar una caja virtual o una unidad central
  autorizada sin cambiar la sucursal histórica del préstamo.
- Centros de costo y conciliación contra estados de cuenta bancarios se
  añadirán con migraciones separadas.
- Los índices adicionales deben justificarse con planes reales.
