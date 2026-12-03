# K4-A · Fundamentos del financiamiento empresarial

**Estado: implementado y probado en local, con datos sintéticos. El préstamo a empresas sigue bloqueado.**
Migración **208** `business_lending_foundations`, baseline v208 y `EXPECTED_SCHEMA_VERSION` 208. Admin004 admite 184–208.
Diseño previo: [arquitectura K4](K4_BUSINESS_LENDING_ARCHITECTURE.md).

## Qué no cambia

- Los disparadores `*_company_guard_201` de K1 siguen en `loans`, cuentas y afiliaciones. Ninguna ruta crea préstamos,
  desembolsos, avales operativos ni cuentas de empresa.
- Sin cambios del Financial Core ni del Billing Core: `loan_products`, su `product_snapshot`, reparto, mora, Caja y
  contabilidad intactos.
- Registrar una firma no acredita su validez jurídica. En 208 la tabla de firmas **rechaza toda inserción**
  (`BUSINESS_SIGNATURES_NOT_ENABLED`).
- El sistema no fija umbrales crediticios, requisitos documentales ni políticas: los define la institución en su
  política versionada. Sin política, los indicadores se calculan y se muestran sin comparar.
- C8 terminó sin migración; 208 es la siguiente libre. Las migraciones ≤207, sus verificadores y baselines no se tocan.

## Capacidades

| Capacidad | Dónde | Detalle |
|---|---|---|
| Política institucional | Cumplimiento → Políticas, código `K4-BUSINESS-LENDING` (categoría `GOVERNANCE`, esquema `business-lending-v1`) | Reutiliza el motor C1: borrador, aprobación por otra persona y vigencia. Define actos exigidos, categorías documentales, si exige límites estructurados, cobertura parcial de screening, estados financieros (mínimo de períodos, antigüedad máxima, auditados) e indicadores opcionales (DSCR mínimo, deuda/patrimonio máximo, liquidez mínima). Contenido inválido: 422 `BUSINESS_LENDING_POLICY_INVALID`. |
| Producto por tipo de cliente | Productos de préstamo → «Tipo de cliente» | Tabla de solo añadir `loan_product_party_eligibility`. Sin revisión, el producto es **solo para personas**: los existentes no cambian. Cambiar exige `loan-products.manage`, motivo (≥10) y revisión esperada (409 `STALE`/`UNCHANGED`). |
| Análisis financiero | Cliente 360° → pestaña **Financiamiento** | Estados por período (1–10), flujos de efectivo, deudas vigentes y propuesta opcional. Versiones de solo añadir con huella SHA-256, idempotencia y concurrencia optimista. Indicadores con centavos exactos y un único redondeo a 4 decimales: márgenes, liquidez, deuda/patrimonio, pasivo/activo, EBITDA anualizado, servicio de la deuda, DSCR con y sin la propuesta, cobertura del flujo operativo, deuda/EBITDA. Comparación con la política: cumple, no cumple, sin mínimo o no calculable. Anclado al cliente; `loan_id` queda nulo por CHECK hasta K4-B. |
| Límites de representación | Cliente 360° → Representación | Por poder aprobado: actos, moneda, monto máximo y plazo máximo. Los prepara una persona y los aprueba otra (sin excepción OWNER); aprobar una versión nueva deja sin efecto la anterior; se pueden revocar con motivo. |
| Firmas individuales y mancomunadas | `loan_contract_signatures` y regla pura `signature-requirements.ts` | Modelo listo: firma ligada a versión de contrato, poder, relación y evidencia. La regla exige firmantes distintos sobre la misma versión, con poder vigente que cubra el acto, y el mayor número de firmas requerido entre los poderes. Inserciones bloqueadas hasta K4-B. |
| Validaciones previas | `GET /clients/:id/business-lending/readiness` y la pestaña Financiamiento | Política, producto admite empresas y monto en rango, perfil KYB, riesgo, beneficiarios finales, screening/PEP, poderes y límites por acto, documentos exigidos y análisis financiero. Siempre `financialOperationsEnabled:false` y un control `FINANCIAL_LOCK` en FAIL; `preparedForK4B` solo indica que lo demás está listo. |
| Nombres de empresa | WebApp y Mobile | Previsualización de pagos y selector de clientes usan `clientNameSql`. Mobile prefiere `legal_name`/`name` del servidor en clientes, préstamos y garantes. Sin decisiones por cabeceras ni identificadores de plataforma. |

## Datos (migración 208)

Cuatro tablas con RLS, `FORCE ROW LEVEL SECURITY`, `tenant_isolation`, alcance de empresa (`rls_client_visible_205`),
sin DELETE ni TRUNCATE para el runtime y guarda `business_lending_guard_208()`: solo añadir, versión asignada por la
base, límites solo sobre poderes vigentes con los actos cubiertos, aprobación por otra persona y firmas rechazadas.
Preflight exige 207 y los objetos de K2; verify comprueba tablas, RLS, los tres disparadores de 201 y que
`loan_products` no gane columnas. Errores de base nuevos en el catálogo: `BUSINESS_LENDING_RECORD_IMMUTABLE`,
`BUSINESS_SIGNATURES_NOT_ENABLED`, `BUSINESS_POWER_LIMIT_IMMUTABLE`, `BUSINESS_POWER_LIMIT_POWER_INVALID`.

## Permisos (existentes)

| Acción | Permisos |
|---|---|
| Ver / cambiar tipo de cliente del producto | `loan-products.view` / `loan-products.manage` |
| Ver análisis y requisitos | `clients.view` + `loans.view` |
| Registrar análisis | `clients.company.manage` + `loans.edit` |
| Ver / preparar / revocar límites | `clients.view` / `clients.company.manage` |
| Aprobar o rechazar límites | `clients.company.review`, distinto de quien preparó |

## Pruebas (bases desechables, datos sintéticos)

| Prueba | Resultado |
|---|---|
| 208 sobre v207: preflight, upgrade, verify y repetición | PASS |
| PostgreSQL focal K4-A (`postgres-business-lending-foundations.test.ts`) | 7/7 |
| Regresión K1, K2, K3, C1, C2, C3, cascada de cobro, selección de cuotas | 63/63 |
| P0-4 Financial E2E | 31/31 |
| Backend unitario (incluye 7 de K4-A) | 1229 PASS / 0 FAIL |
| Frontend `verify`; customers + loans | PASS; 207/207 (9 nuevas) |
| Mobile: analyze y pruebas de clientes y préstamos | Limpio; 68 + nueva de nombre de empresa |
| Baseline v208 desde la historia; compatibilidad 200, 204, 207, 208 → 208 | PASS |
| fresh-install, migrate-empty, upgrade-001-current, migration-matrix, verify-readonly | PASS |
| Privilegios runtime en v208: INSERT sí, DELETE/TRUNCATE no en las 4 tablas | PASS |
| E2E `business-structure/financing.e2e.ts` | Chromium 3/3, WebKit 1/1 |
| Admin: `CFG_MAIN_SCHEMA=208 admin-settings-connections` | 39/39 |

No se ejecutó la suite PostgreSQL completa (solo focal y regresiones afectadas).

## Preparación para K4-B

1. **FC-1:** sustituir `loans_company_guard_201` en `loans` por una elegibilidad que lea producto, política y readiness.
   Requiere autorización del Financial Core.
2. **FC-2/FC-3:** guarda de desembolso que revalide puertas y poderes en la misma transacción; abrir inserciones en
   `loan_contract_signatures` usando `signature-requirements.ts`, y la regla de `SIGNED` por modo de firma.
3. Vincular el análisis al préstamo (`loan_id`, retirando el CHECK) y a la evaluación crediticia 196.
4. **FC-4/FC-5:** readiness documental por categoría para empresas; garante y propietario de bien empresa.
5. Ampliar la firma 161 si la autorización de captación debe cubrir empresas.
6. Mobile: capacidad por puertas del servidor, nunca por cabeceras o identificadores de plataforma.

## Limitaciones

- La firma registrada no prueba validez jurídica; K4-B debe definir la evidencia aceptable.
- Sin moneda de conversión: el análisis es de una moneda.
- Los documentos exigidos se comprueban por categoría declarada en la política; no se validan contenidos.
