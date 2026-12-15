# Membresías de roles y permisos efectivos · candidato local 236

## Contrato

235 recupera asignaciones que faltaban en la relación canónica y conserva la
unión histórica de permisos. 236 depura enlaces obsoletos de propietario, cierra
sesiones afectadas y registra la corrección. La transferencia posterior conserva
los cargos legítimos del antiguo propietario y retira el acceso total residual.

El lote de hasta 100 usuarios revalida sesión, permisos, alcance y catálogo
en la transacción. La confirmación se autentica con HMAC-SHA-256 y queda ligada
a actor, sesión, tenant, sucursal y plan calculado. Una confirmación obsoleta
o un integrante fuera de alcance invalida todo el lote. La escritura y la
revocación de las sesiones de las cuentas modificadas comparten la auditoría.

Los campos heredados siguen en API y sesión para clientes anteriores. A partir
de 236 la identidad de propietario de las rutas adaptadas se obtiene de
`roles.is_owner` a través de la membresía. El backend responde 503 al lote
en esquemas anteriores. La consulta inversa usa el catálogo, las asignaciones
de sucursales y el resolvedor existente de horarios. Las exportaciones exigen
permiso separado, el filtro vigente y hasta 500 filas. Se registra su uso.

## Matriz de aceptación

| Criterio | Evidencia local | Resultado |
| --- | --- | --- |
| Una sola relación para asignaciones y permisos efectivos | 234 con asignación incompleta conserva su unión tras 235. Se prueban altas, retiros, reemplazos y transferencias sobre la relación. | Cumple para RBAC efectivo. |
| Eliminar toda autorización por nombre o precedencia | Sesión, middleware, administración de permisos y notificaciones por rol leen la relación. Siguen consumidores de horario, cartera, Caja y Créditos con proyecciones heredadas y guardas oficiales de propiedad. | Parcial. |
| Separación entre función operativa y permisos | El resolvedor solo agrega claves de roles. El lote actualiza membresías y sesiones sin escribir funciones operativas. | Cumple en el flujo nuevo. |
| Administración bidireccional, previsualizada y masiva | WebApp y Mobile consumen el mismo contrato de lote. Los cambios que alterarían una guarda heredada al cambiar la proyección técnica se rechazan. | Parcial para las transiciones con guardas heredadas. |
| Alcance y origen en consulta inversa | Roles de origen, sucursales activas, cartera asignada y restricciones de cuenta y horario. Alcance institucional con autorización. | Cumple en la consulta de WebApp. |
| Exportaciones Excel y CSV | Prueba en PostgreSQL de autorización, auditoría, masking de nombres y ambas respuestas. | Cumple en WebApp. |
| Distinguir riesgo SoD de una restricción | Composición C-07, guarda de revisión de expediente KYB y guarda de reverso contable manual. La matriz no dispone del expediente ni el actor de un trámite para afirmar que un conflicto concreto ya ocurrió. | Parcial para verificaciones por expediente. |
| Preservar y revocar accesos con aislamiento y auditoría | 235 preserva permisos históricos. 236 retira el comodín obsoleto. El lote rechaza manipulación de confirmación, sesión revocada, autoasignación y recurso de otro tenant. | Cumple en escenarios focalizados. Sin certificación integral de los consumidores heredados. |
| Compatibilidad Admin004 | Admite 184–236, rechaza 237 y deniega asignaciones operativas del SaaS incluso ante una concesión de columna. | PASS local. |

## Evidencia reproducida

- PostgreSQL 17 desechable. Tres pruebas enfocadas aprobadas, restauración de 234, doble aplicación de 235/236,
  conservación del acceso heredado legítimo, reconciliación de propiedad,
  RLS/FORCE RLS, aislamiento y pruebas de lote y de consulta inversa.
- Reconstrucción oficial del historial hasta 236 y restauración limpia del
  baseline candidato. [Manifiesto](../database/staged/roles-236/algocredito_baseline.json).
- WebApp. `verify`, compilación Angular de plantillas sin emitir artefactos y
  48 pruebas enfocadas en Chromium.
- Mobile. Análisis focalizado y 36 pruebas de Usuarios.
- Backend completo. 1,324 aprobadas, 284 omitidas por dependencias externas
  y un fallo de sintaxis en `test/postgres-cash-services.test.ts:1021`,
  archivo con cambios de otra sesión. Las pruebas de roles, autenticación
  y guardas de migración pasaron.
- Admin004. 46 comprobaciones con PostgreSQL y HTTP, 5 preflight, contrato
  TypeScript y ensayo oficial de restauración. Las huellas de las 12 tablas
  administrativas coincidieron. Los respaldos sin checksum y alterados se
  rechazaron.

## Dictamen

**NO-GO para declarar cerrada la transición integral.** Hay guardas históricas
que aún dependen de las proyecciones heredadas, y el lote cierra el acceso si
el cambio de esa proyección podría afectar una guarda de horario o cartera.
Las rutas antiguas siguen exponiendo el contrato de compatibilidad. Los
comandos de CLI saturaron la memoria compartida en macOS. Ejecutar los
clústeres desechables en PostgreSQL 17 bajo Docker permitió completar los
ensayos de reconstrucción y restauración sin modificar el sistema operativo.

El baseline 236 queda como candidato. La intervención no aplicó cambios a
la base persistente, ni modificó las reglas de Financial Core o Billing Core.
