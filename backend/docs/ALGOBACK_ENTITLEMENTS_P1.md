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

El catálogo persistido se sirve sin llamar a AlgoBack durante
`ALGOBACK_CATALOG_TTL_SECONDS` (300 por defecto). Vencido, la siguiente lectura
lo pide a AlgoBack, lo valida, lo persiste y sirve el nuevo. Si falla esa
actualización, las lecturas siguen con el último catálogo válido (stale).
`POST /api/subscription/plans/refresh` (sesión + `subscription.view`, botón
Reintentar) fuerza el refresh aunque la caché esté vigente.

Contratar (`CREATE_SUBSCRIPTION`) o cambiar de plan
(`CHANGE_SUBSCRIPTION_PLAN`) siempre confirma el catálogo con AlgoBack en ese
momento, aunque la caché esté vigente; si no se puede, la operación falla
cerrada (`ALGOBACK_CATALOG_STALE`) sin enviar el comando. Si otro proceso está
sincronizando, se espera su resultado en vez de fallar.

`ALGOBACK_PLAN_CATALOG_FRESH_MS` (6 horas) ya solo fija cuándo se vuelve a
confirmar un entitlement.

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
comercial y jamás autoriza. El contrato vigente exige módulos explícitos;
no hay fallback comercial por código o texto. La proyección efectiva actual
usa `getEffectiveEntitlements`, publicada en `subscription.entitlements`.
Inventario, semántica compartida y migración incremental:
[effective-entitlements.md](integrations/effective-entitlements.md).

## Bloqueos que permanecen

Siguen bloqueados los casos P0: respuesta perdida de POST #1, payload definitivo
de #6, reverso de tarjeta y organización PERSON/sin RNC. No se realizan llamadas
monetarias ni se almacenan secretos en estas tablas.
