# K4-B · Puertas del financiamiento empresarial

**Estado: implementado y probado en local, con datos sintéticos. Apagado por omisión en cada institución.**
Migración **209** `business_lending_gates`, baseline v209 y `EXPECTED_SCHEMA_VERSION` 209. Admin004 admite 184–209.
Autorización del propietario (2026-11-26): modificar el Financial Core para FC-1 a FC-5, con el préstamo a empresas
apagado por omisión. Base: [K4-A](K4A_BUSINESS_LENDING_FOUNDATIONS.md) y [arquitectura K4](K4_BUSINESS_LENDING_ARCHITECTURE.md).

## Qué no cambia

- Cuotas, interés, mora, reparto, pagos, Caja, asientos, reversos, cierres y numeración: sin cambios.
- Préstamos de persona: sin cambios observables. Las regresiones P0 siguen verdes.
- Cuentas y afiliaciones de empresa: siguen bloqueadas (`CLIENT_COMPANY_FINANCIAL_NOT_ENABLED`).
- Billing Core: sin cambios.
- Una firma registrada documenta que se presentó; el sistema no acredita su validez jurídica.
- Migraciones ≤208, sus verificadores y baselines: intactos. Los nombres de los disparadores de 201 se conservan.

## Habilitación

La política K4 (`K4-BUSINESS-LENDING`, motor C1) gana `companyLendingEnabled` (por omisión `false`). Solo una versión
aprobada por otra persona y vigente con `true` habilita préstamos y avales de empresa. La base lo comprueba con
`business_lending_enabled_209()`; la readiness lo informa en el control `FINANCIAL_LOCK`.

## FC-1 · Originación

- En `loans`, la función de 201 se sustituye: una empresa exige la política habilitada y un producto cuya última
  elegibilidad incluya `COMPANY` (`BUSINESS_LENDING_NOT_ENABLED`, `BUSINESS_PRODUCT_NOT_ELIGIBLE`). El cliente de un
  préstamo de empresa no se cambia.
- Disparador diferido `loans_business_origination_209`: un préstamo de empresa no confirma sin una constancia
  `ORIGINATION` en `loan_business_gates` de la misma transacción (`BUSINESS_GATES_REQUIRED`). Vale también ante SQL directo.
- `POST /loans` para una empresa exige `businessLending.checksSha256`, la huella de los requisitos mostrados:
  - sin ella, 409 `BUSINESS_LOAN_CLIENT_UNSUPPORTED` (versiones anteriores de la app);
  - con requisitos en FAIL, 409 `BUSINESS_GATES_FAILED` con el detalle;
  - con otra huella, 409 `BUSINESS_GATES_STALE`.
- El selector de solicitantes solo ofrece empresas con la política habilitada.

## FC-2 · Desembolso

- Con el préstamo bloqueado, el servicio bloquea contratos, poderes (`FOR SHARE`) y la empresa (`FOR SHARE`), revalida
  todas las puertas y las firmas, y deja la constancia `DISBURSEMENT`. Orden: préstamo → contrato → poderes → cliente
  → período → Caja.
- `loans_business_disbursement_209`: pasar a `DISBURSED` exige un contrato vigente `SIGNED` y la constancia de la misma
  transacción (`BUSINESS_CONTRACT_SIGNED_REQUIRED`, `BUSINESS_GATES_REQUIRED`).

## FC-3 · Firmas

- `loan_contract_signatures` admite inserciones de solo adición: contrato `GENERATED` vigente, misma versión, poder del
  mismo representante y vigente para `CONTRACT_SIGN` (`BUSINESS_SIGNATURE_INVALID`).
- `loan_contracts_business_signed_209`: un contrato de empresa no pasa a `SIGNED` sin cumplir el modo de firma
  (`BUSINESS_SIGNATURES_INCOMPLETE`): individual basta con una; mancomunada exige firmantes distintos según el mayor
  `required_signatures` de sus poderes.
- `PUT /loan-contracts/:id/business-signatures` registra cada firma con evidencia (PDF o imagen, almacenamiento seguro y
  SHA-256); al completar el modo de firma, el contrato queda firmado en la misma transacción. `GET` lista avance y
  representantes. La firma única anterior responde 409 `BUSINESS_SIGNATURES_REQUIRED` para empresas.
- SoD: quien aprobó el préstamo no registra sus firmas (`BUSINESS_SIGNATURE_SOD`).

## FC-4 · Readiness de empresa

Una empresa no tiene cédula: sus documentos son las categorías que exige la política en el expediente societario
(`COMPANY_DOCUMENTS`). Sin política no hay requisitos cumplidos. El contrato firmado siempre es exigible para empresas.

## FC-5 · Aval corporativo

- `guarantors` gana `party_type`, `company_client_id`, `legal_name` y el tipo de documento `RNC`; `collateral_assets`
  gana `owner_client_id`.
- `POST /clients/:id/company-guarantors` registra a una empresa cliente como garante con los datos de su expediente.
- La base exige la política habilitada para crearlo y, para validarlo (garante, vínculo o bien de una empresa), KYB
  aprobado y vigente más un poder vigente `GUARANTEE_GRANT` (`BUSINESS_GUARANTEE_NOT_AUTHORIZED`). La empresa garante
  no puede ser la deudora (`BUSINESS_GUARANTOR_INVALID`).

## Interfaz y Mobile

- Préstamos: al elegir una empresa, la solicitud comprueba sus requisitos y muestra los pendientes; envía la huella.
- Expediente del préstamo → Documentos: firmas de los representantes, con avance del modo de firma.
- Operaciones del préstamo: «Aval de una empresa».
- Cliente 360° → Financiamiento: refleja si la política habilita el financiamiento.
- Mobile no ofrece empresas como solicitantes; la API además rechaza esas solicitudes. No se usan cabeceras.

## Pruebas (bases desechables, datos sintéticos)

| Prueba | Resultado |
|---|---|
| 209 sobre v208: preflight, upgrade, verify y repetición | PASS |
| PostgreSQL focal K4-B (`postgres-business-lending-gates.test.ts`) | 8/8 |
| Regresiones K1, K2, K3, K4-A, desembolso, reverso, garantías, numeración, P0-4 | 151/151 |
| PostgreSQL completo (P0-1 a P0-4 y Financial E2E incluidos) | 1825 PASS / 0 FAIL / 10 SKIP condicionales |
| Backend unitario | 1229 PASS / 0 FAIL / 269 SKIP |
| Frontend `verify`; customers + loans | PASS; 210/210 |
| Mobile: pruebas de préstamos y clientes; analyze | 48/48; limpio |
| Baseline v209 desde la historia; compatibilidad 200, 204, 207, 208, 209 → 209 | PASS |
| fresh-install, migrate-empty, upgrade-001-current, migration-matrix, verify-readonly | PASS |
| E2E `business-structure/financing.e2e.ts` | Chromium 3/3, WebKit 1/1 |
| Admin `CFG_MAIN_SCHEMA=209` | 40/40 |

Ajustes de pruebas existentes, por cambio de comportamiento autorizado: en K1 y K4-A, el `INSERT` directo de un
préstamo de empresa espera ahora `BUSINESS_LENDING_NOT_ENABLED`, y la firma sin contrato `BUSINESS_SIGNATURE_INVALID`.
Ninguna suite P0 cambió.

## Pendientes

- Decisiones de la institución (§6 de la arquitectura): umbrales, documentos por producto, grupo económico,
  comprobante fiscal B01/E31, clasificación regulatoria de la cartera comercial y plan comercial.
- Extender 161 (conflictos) a las personas relacionadas de K2 antes de habilitar en producción.
- Mobile: soporte propio de firmas y requisitos de empresa.
- Editor visual de la política K4 (hoy se edita su contenido JSON en Cumplimiento → Políticas).
