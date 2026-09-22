# Antigüedad de cartera

## Regla financiera

El módulo `portfolio-aging` clasifica cada préstamo desembolsado que conserve
saldo. Los días de atraso se calculan comparando la fecha operativa del tenant
con la fecha de la cuota activa más antigua que aún tiene saldo programado:

```text
días de atraso = max(fecha operativa - cuota pendiente más antigua, 0)
```

Una cuota que vence en la fecha operativa tiene cero días de atraso.
La hora o zona horaria del navegador no participa.

## Componentes

- `portfolio_aging_buckets`: rangos continuos, sin solapamientos y configurables
  por tenant.
- `portfolio_aging_snapshot_runs`: un corte idempotente por tenant y día.
- `portfolio_aging_snapshot_loans`: detalle inmutable del préstamo dentro del
  corte, separado por moneda.
- `src/modules/portfolio-aging`: rutas, controladores, servicio, repositorio,
  validaciones y worker diario.
- Angular `/analisis-cartera`: distribución, métricas, filtros, detalle
  paginado, evolución y configuración autorizada.

## Fuente de verdad

El saldo pagado se obtiene de `payment_allocations` vinculadas exclusivamente a
`payments.status = 'CONFIRMED'`. Una operación revertida no reduce el saldo. El
capital, interés, cargos programados y mora se muestran por separado. Ningún
resultado suma monedas distintas.

Los snapshots no alteran operaciones financieras. Su clave única
`tenant_id + snapshot_date` impide duplicar un corte por reintentos. El worker
intenta crear el corte del día al iniciar y cada hora; si ya existe, no lo
reemplaza.

## Alcance de filtros

El backend filtra cliente, producto, cobrador, ubicación textual del cliente,
garantía, moneda, saldo, estado de cobranza, vencimiento y promesa de pago.
La sucursal filtra por `loans.servicing_branch_id`; los snapshots conservan
tanto la sucursal de origen como la administradora vigente al crear el corte.
Una transferencia futura no reescribe cortes anteriores.

## Seguridad

- lectura: permiso `reports.view`;
- configuración y corte manual: `organization.manage`;
- cobradores con `portfolio.assigned`: solo préstamos asignados;
- tenant desde la sesión y RLS forzado en configuración y snapshots;
- detalle mediante identificador interno y validación normal de préstamos.

## Pruebas

- esquemas y continuidad de rangos;
- SQL confirmado, fecha pendiente más antigua y paginación;
- PostgreSQL real para pagos parciales, reversos, múltiples cuotas, cambio de
  fecha operativa, monedas, idempotencia del snapshot y RLS entre tenants;
- builds de Node.js y Angular.

El módulo deja métricas base para incentivos, pero no calcula ni paga
incentivos.
