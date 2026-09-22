# AlgoBack: catálogo y entitlements (P1)

## Alcance

Esta fase añade exclusivamente la proyección local del catálogo de AlgoBack,
snapshots confirmados de entitlement y enforcement backend. No implementa UI,
onboarding, tarjetas, 3DS ni comandos monetarios #6, #7 o #9.

## Autoridad

- `LOCAL`: `plans` y el billing local conservan el comportamiento existente.
- `ALGOBACK`: `GET /api/w/planes` es la fuente de precios, límites y módulos;
  AlgoCredito conserva una proyección para disponibilidad y aplica los límites
  localmente. `BILLING_PROVIDER` debe seguir en `NONE`.
- Los permisos RBAC y los módulos contratados son controles independientes:
  ambos deben autorizar una función.

Los planes históricos no se sobrescriben y están fuera de oferta. El mapping
runtime es `ESSENTIAL -> esencial`, `PROFESSIONAL -> profesional`,
`ADVANCED -> avanzado` y `ENTERPRISE -> empresarial`. El snapshot copia nombre,
moneda, precios, límites,
módulos y fingerprint para no reinterpretar el pasado cuando cambie el catálogo.

## Disponibilidad

El catálogo es fresh durante `ALGOBACK_PLAN_CATALOG_FRESH_MS` (6 horas por
defecto). Si falla una actualización, se conserva el último catálogo válido.
Lecturas pueden usarlo stale; altas o cambios que requieren catálogo reciente
se bloquean cuando no puede confirmarse.

Un entitlement confirmado puede continuar operaciones normales hasta
`ALGOBACK_ENTITLEMENT_MAX_AGE_MS` (7 días por defecto). Después falla cerrado
para escrituras. La actualización remota sucede antes de abrir transacciones de
negocio; nunca se mantiene un lock PostgreSQL durante HTTP a AlgoBack.

La sincronización usa lease global y actualización bajo demanda. No se añadió
otro scheduler: el sistema vigente de `background_jobs` es tenant-scoped y no
representa correctamente un catálogo global.

## Enforcement

El backend toma límites del snapshot para usuarios, clientes, préstamos activos,
sucursales y productos. Conserva los locks y conteos posteriores al lock. El
frontend solo muestra la decisión. `GET /api/plans` conserva su contrato: con
`LOCAL` sirve planes locales; con `ALGOBACK`, la proyección saneada.

`modulos` es el contrato técnico de autorización y solo admite `accounting`,
`payroll`, `employees`, `collections`, `portfolio` y `cash`. `incluye` es texto
comercial y jamás autoriza. Mientras #17 no entregue `modulos`, existe un
fallback transitorio estrictamente por `external_plan_code`; debe retirarse al
completar el despliegue del contrato remoto.

## Bloqueos que permanecen

Siguen bloqueados los casos P0: respuesta perdida de POST #1, payload definitivo
de #6, reverso de tarjeta y organización PERSON/sin RNC. No se realizan llamadas
monetarias ni se almacenan secretos en estas tablas.
