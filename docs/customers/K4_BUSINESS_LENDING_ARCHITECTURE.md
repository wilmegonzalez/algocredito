# K4: arquitectura de préstamos y garantías empresariales (2026-11-26)

Esta fase es solo de diseño: no cambia código, APIs, esquema, baselines ni versiones. Se apoya en:
- la [arquitectura de clientes empresariales](BUSINESS_CLIENTS_KYB_ARCHITECTURE.md);
- [K1](K1_BUSINESS_CLIENTS.md), [K2](K2_BUSINESS_STRUCTURE.md) y [K3](K3_BUSINESS_KYB.md), sobre el esquema 207.

Restricciones vigentes:
- Los bloqueos financieros de K1–K3 siguen activos.
- Nada de lo descrito aquí se habilita sin una autorización específica sobre el Financial Core.

## 1. Punto de partida

| Pieza actual | Estado para empresas |
| --- | --- |
| `loans.client_id` | Bloqueado por `loans_company_guard_201`, que usa `clients_company_financial_guard_201` (compartida con cuentas y afiliaciones). |
| Selector de solicitante (`loans.service.ts`) | Filtra `party_type = 'PERSON'` y ordena por `first_name`/`last_name`. |
| Readiness (`loan-readiness.service.ts`) | Exige cédula o pasaporte de anverso y reverso en `client_identity_documents`. Una empresa no tiene esos documentos. |
| Evaluación crediticia (196) | Asientos genéricos `income`/`expenses`/`obligations` y escenarios del simulador. El `CHECK` exige `snapshot @> '{"format":1}'`. |
| Contrato (`loan_contracts`) | Una sola firma (`signed_by_name`, `signed_method`, `signed_at`). Diseño `pdfLayoutVersion` 3, sin bloque de representante. |
| Garantías (`guarantors`, `loan_guarantors`, `collateral_assets`) | El garante es persona: `first_name`, `last_name`, y cédula, pasaporte u otro documento. `owner_name` del bien es texto libre. |
| Representación (206) | `representationFor(act)` evalúa los poderes `EFFECTIVE`. Los límites son **texto libre** (`limits varchar`). La firma es `INDIVIDUAL`, o `JOINT` con `required_signatures`. |
| KYB (207) | Expediente con avisos calculados, riesgo con matriz `K3-KYB-RISK-MATRIX` y screening de la estructura. |
| Fiscal | Un comprobante de crédito fiscal (B01/E31) exige RNC o cédula de la contraparte; el de consumo (B02/E32) no. |
| Mobile | `loan_models.dart` arma nombres con `firstName`/`lastName` (líneas 426 y 550). En una empresa quedan vacíos. |

Lo que **no cambia** y debe quedar idéntico con regresión P0:
- amortización, interés, mora y cargos;
- reparto, pagos y allocations;
- desembolso y su reverso, Caja y asientos contables;
- workouts y cierres.

El préstamo de una empresa usa exactamente el mismo motor que el de una persona. El cliente solo cambia quién puede
pedirlo, firmarlo y garantizarlo.

## 2. Arquitectura propuesta

### 2.1 Elegibilidad en tres capas

| Capa | Regla | Dónde |
| --- | --- | --- |
| Institución | Préstamos a empresas habilitados de forma explícita y aprobados por otra persona (política C1 versionada `K4-BUSINESS-LENDING`). Por omisión, deshabilitados. | Backend y base |
| Producto | Lista `eligible_party_types` en la versión del producto (`PERSON`, `COMPANY` o ambos). Las versiones existentes quedan solo `PERSON`. | Versión inmutable del producto |
| Expediente | Puertas KYB al solicitar, aprobar, formalizar y desembolsar (§2.3). | Servicio y disparador |

El disparador `loans_company_guard_201` se sustituye **solo para `loans`** por uno nuevo:
- Admite empresas únicamente si la institución y el producto lo habilitan.
- Cuentas y afiliaciones conservan `clients_company_financial_guard_201` hasta K5.
- La función 201 no se edita.

### 2.2 Solicitud y evaluación crediticia de la empresa

Se reutiliza `loan_credit_assessments` (196) sin tocar su `CHECK`.

Una tabla nueva, `loan_business_credit_analyses`, liga 1:1 cada versión de evaluación de un préstamo empresarial.
Es de solo adición, tiene su propia huella y guarda:

| Contenido | Detalle |
| --- | --- |
| Estados financieros por período | Fecha de corte, auditados o no, moneda y documento de respaldo del expediente societario: ingresos, costo de ventas, gastos operativos, depreciación, intereses, impuestos, activos y pasivos corrientes, deuda financiera y patrimonio. |
| Flujo de efectivo | Operativo, inversión y financiamiento, histórico y proyectado. Proyectado y declarado se marcan aparte. |
| Endeudamiento vigente | Por acreedor: saldo, cuota, vencimiento y moneda. Incluye la deuda del grupo económico si la institución lo exige. |
| Indicadores calculados por el servidor | Margen, EBITDA, cobertura del servicio de la deuda (DSCR), apalancamiento, liquidez corriente y relación cuota/flujo. Sin redondeo intermedio, por moneda. |
| Escenarios | Los del simulador canónico, igual que en 196. |

**Sin umbrales del sistema.** El análisis presenta los indicadores. Mínimos de DSCR, máximos de apalancamiento,
años de estados exigidos y si deben ser auditados los define la institución en una política versionada. Hasta
entonces solo se informan.

### 2.3 Puertas KYB y de representación

Cada acto vuelve a evaluar el estado vigente en el servidor, dentro de la transacción del acto, y guarda una
constancia (`loan_business_gates`, de solo adición, con huella):

| Acto | Requisitos |
| --- | --- |
| Solicitar (`LOAN_REQUEST`) | Perfil KYB aprobado y vigente. Representante con poder `EFFECTIVE` para `LOAN_REQUEST`. Sin bloqueos de estructura. |
| Aprobar | Lo anterior, más: determinación de beneficiarios aprobada y no desactualizada; riesgo KYB aprobado con el perfil vigente; screening de la empresa y sus contrapartes sin coincidencias pendientes; diligencia reforzada si hay PEP. La política de la institución puede exigir más. |
| Formalizar (`CONTRACT_SIGN`) | Firmas que cumplan el modo del poder (§2.4) y límites del acto. |
| Desembolsar | Se repiten todas las puertas. Si cualquiera cambió desde la aprobación (poder revocado o vencido, determinación desactualizada, KYB vencido, nueva PEP), el desembolso se rechaza. |
| Garantía corporativa (`GUARANTEE_GRANT`) | Poder `EFFECTIVE` del representante de la empresa garante (§2.5). |

`representationFor` deja de devolver `financialOperationsEnabled: false` solo cuando la institución habilita K4.
Mientras tanto se conserva la respuesta actual.

### 2.4 Representación individual y mancomunada

- **Individual:** basta una firma de un representante con poder `EFFECTIVE` para el acto.
- **Mancomunada:** se necesitan `required_signatures` firmas distintas, de representantes **distintos** con poder
  `EFFECTIVE` y modo `JOINT` para ese acto, registradas sobre la **misma versión** del contrato.
- **Límites:** hoy son texto libre, así que no se pueden hacer cumplir. Propuesta: límites estructurados opcionales
  en una tabla nueva ligada al poder (moneda, monto máximo por acto y plazo máximo), aprobados igual que el poder.
  Si no hay límite estructurado, el sistema muestra el texto declarado y exige que otra persona confirme que lo
  revisó al aprobar el préstamo. Nunca interpreta el texto.
- **Concurrencia:** firmar y desembolsar leen los poderes con `FOR SHARE`. Revocar toma `FOR UPDATE` del poder. Una
  firma contra un poder revocado en curso espera y falla al revalidar.

### 2.5 Contratos y documentos

- **Firmas:** tabla nueva `loan_contract_signatures`, una fila por firma.
  - Campos: contrato y versión, `power_id`, representante, método, fecha, documento firmado y quién la registra.
  - Es de solo adición. Una firma de una versión anterior no vale para la siguiente.
  - El estado `SIGNED` de `loan_contracts` se alcanza cuando se cumple el modo de firma. Lo comprueba un disparador
    diferido, sin cambiar el contrato de persona.
- **Diseño del contrato:** nuevo `pdfLayoutVersion` 4 para empresas.
  - Incluye razón social, RNC, domicilio fiscal y, por cada firmante, nombre, documento, cargo, número y vigencia
    del poder.
  - Los contratos emitidos conservan su diseño y huella, como hasta ahora.
  - Las plantillas de contrato existentes se reutilizan con variables nuevas (`{{company.legalName}}`,
    `{{company.rnc}}`, `{{representatives}}`).
- **Documentos exigidos para desembolsar:** el equivalente empresarial de la readiness de identidad, por ejemplo
  registro mercantil vigente, acta que autoriza el préstamo o RNC. Lo fija la institución por producto, eligiendo
  categorías de `client_company_documents`. Sin política, la readiness de empresa exige solo el contrato firmado,
  como hoy exige `requireSignedContract`.

### 2.6 Garantías

**Garante persona de un préstamo empresarial** (socio o directivo que avala). Se usa el modelo actual:
- La persona puede ser un cliente o un garante.
- Si ya existe como persona relacionada de K2, se ofrece reutilizar su identidad para no duplicar documentos.
- El vínculo con la empresa se guarda como `relationship_to_client`.

**Aval corporativo** (una empresa garantiza un préstamo, de persona o de empresa). Tipo nuevo en `guarantors`:
- `party_type = 'COMPANY'`, o mejor un enlace `guarantor_client_id` a un cliente empresa existente, para no
  duplicar el KYB.
- El aval exige el KYB aprobado del garante y un poder `EFFECTIVE` para `GUARANTEE_GRANT` de su representante, con
  su firma en el contrato de garantía.

**Bienes de una empresa:** `collateral_assets` admite `owner_client_id` (empresa) o `owner_related_entity_id`,
además del texto actual.

**Concurrencia:** se conserva el orden actual (persona garante → préstamo), con el cliente garante antes del préstamo
para que la validación no se cruce con un rechazo.

**Pendiente de política:** qué productos exigen aval de los socios, cobertura mínima y tasación de bienes.

### 2.7 Aprobación, formalización, desembolso y seguimiento

**Estados:** sin estados nuevos de préstamo. Las puertas viven en la revisión, en la readiness
(`APPROVED_PENDING_DOCUMENTS` → `READY_FOR_DISBURSEMENT`) y en el desembolso.

**Segregación:**
- Quien prepara la evaluación no aprueba.
- El representante que firma no puede ser un usuario que apruebe el mismo préstamo, por el conflicto de interés
  161.
- Es obligatorio extender 161 a los representantes y socios que sean usuarios. Hoy 161 compara documentos con
  clientes, no con personas relacionadas de K2.

**Seguimiento, con avisos calculados como en K3:**
- poder del firmante vencido o por vencer durante la vida del préstamo;
- determinación desactualizada;
- revisión KYB o de riesgo vencida;
- estados financieros vencidos (según la política de la institución).

Un aviso no bloquea cobros ni pagos; solo bloquea actos nuevos, como otro desembolso o una reestructuración.

### 2.8 Impacto por área

| Área | Impacto |
| --- | --- |
| Contabilidad | Ninguno en asientos: el préstamo de empresa contabiliza igual. Opcional: dimensión de reporte `party_type` en los reportes de cartera, solo de lectura. |
| Reportes | Columna `Tipo de cliente` y filtro en cartera, desembolsos y morosidad. Los nombres ya usan `clientNameSql` (K0). Reportes regulatorios de cartera comercial frente a consumo: pendiente de definición regulatoria. |
| Fiscal | Comprobante de los cobros a una empresa: B01/E31 frente a B02/E32. Es una decisión fiscal de la institución, que la capa fiscal (142) ya permite configurar por tratamiento. Pendiente. |
| Cobranza | La gestión y las promesas se registran con un contacto: un representante o un contacto designado. Una promesa de pago no es un acto de representación. Acuerdos y workouts con cambio de condiciones exigen `CONTRACT_SIGN`. |
| WebApp | Selector de solicitante con empresas elegibles. Pestaña de análisis empresarial en la evaluación. Firmas múltiples en Documentos. Puertas KYB visibles en el expediente del préstamo. Garantes corporativos. Corregir `payment-preview.service.ts` y el selector de `loans.service.ts`, que aún arman nombres con `first_name`. |
| Mobile | La lista y el detalle usan `clientName` del servidor. Hay que corregir las líneas de `loan_models.dart` que arman nombres. Las altas de préstamo de empresa desde Mobile quedan **rechazadas por la API** mientras Mobile no soporte firmas y puertas. Se resuelve con un contrato de capacidad, sin romper versiones antiguas. |
| Admin | `PRINCIPAL_SCHEMAS` con las versiones nuevas. El puente queda excluido de las tablas nuevas y entran en la detección de concesiones de columna, igual que en K3. |
| Billing | Sin cambios. Pendiente de decisión comercial: si los préstamos a empresas forman parte del plan o requieren uno. |

## 3. Cambios estrictamente necesarios en el Financial Core

Todos van en migraciones nuevas. Ningún archivo histórico se edita.

| # | Cambio | Por qué es imprescindible |
| --- | --- | --- |
| FC-1 | Disparador de elegibilidad de `loans` que sustituye a `loans_company_guard_201` solo en esa tabla | Es la única barrera que hoy impide un préstamo a empresa. |
| FC-2 | Guarda de desembolso para préstamos de empresa: constancia de puertas vigente, revalidada en la misma transacción | Ni un servicio paralelo ni SQL directo deben desembolsar sin KYB ni poder vigentes. |
| FC-3 | Firmas múltiples y regla de `SIGNED` por modo de firma | La firma mancomunada no cabe en la columna única. |
| FC-4 | Readiness de empresa: documentos por categoría en lugar de cédula | La readiness actual bloquearía siempre o, peor, se omitiría. |
| FC-5 | Garante y propietario de bien empresa | El aval corporativo es parte del alcance. |

**No se tocan:** cálculo de cuotas, interés, mora, reparto, pagos, Caja, asientos, reversos, cierres, workouts ni
numeración.

**Invariantes nuevos:**
- Un préstamo de empresa no llega a `DISBURSED` sin una constancia de puertas cuya huella coincida con el estado
  vigente al desembolsar.
- Un contrato de empresa no es `SIGNED` sin las firmas que exige el modo de cada poder, todas sobre la misma
  versión, de representantes distintos y con poder `EFFECTIVE` en el momento de firmar.
- Un aval corporativo no se valida sin el KYB aprobado del garante ni sin un poder `GUARANTEE_GRANT` `EFFECTIVE`.
- Préstamos de persona: sin cambios observables. La regresión P0 completa debe dar el mismo resultado.

**Orden de bloqueo propuesto:** préstamo → contrato → poderes (`FOR SHARE`) → cliente empresa (`FOR SHARE`) →
período contable → Caja.
- Es el orden actual, con los poderes intercalados después del contrato. Ningún flujo existente toma los poderes
  antes que el préstamo, así que no hay ciclo.
- Revocar un poder solo bloquea el poder.
- Una prueba de interbloqueo con barreras, como 3A-01, es criterio de aceptación.

## 4. Riesgos y controles

| Riesgo | Control |
| --- | --- |
| Desembolsar con un poder revocado entre la aprobación y el desembolso | Revalidación en la transacción del desembolso con `FOR SHARE` (FC-2). Prueba de carrera. |
| Firma mancomunada con un solo representante que firma dos veces | Unicidad (contrato, versión, representante) y conteo de representantes distintos. |
| Límite de monto del poder escrito en texto libre | Límites estructurados opcionales. Sin ellos, confirmación humana registrada. Nunca se interpreta texto. |
| Regresión en préstamos de persona | Elegibilidad por producto con valor por omisión `PERSON`. Suite P0 y Financial E2E sin cambios de aserciones. |
| Datos de la empresa expuestos en Mobile o Admin | Rechazo por capacidad en Mobile. Puente de Admin excluido. |
| Concentración de riesgo de un grupo económico | Pendiente de política (§6). Mientras tanto, el análisis muestra la deuda declarada del grupo. |
| Conflicto de interés de un usuario que es socio o representante | Extender 161 a las personas relacionadas de K2 antes de habilitar. |
| Screening con fuentes pendientes (ONU, UE) | La puerta exige verificación, pero no la presenta como completa. La institución decide si la cobertura parcial basta. |

## 5. Seguridad

- **RBAC:** se reutilizan `loans.*`, `guarantees.*`, `clients.company.*` y `clients.compliance.*`. Habilitar K4 en la
  institución exige `compliance.policies.manage` y otra persona con `compliance.policies.approve`. Sin permisos
  nuevos, salvo que la institución pida separar el análisis empresarial.
- **RLS y FORCE RLS** en todas las tablas nuevas; el alcance se hereda del préstamo y de la empresa con las
  funciones de invocador de 205.
- **SoD:**
  - quien prepara no aprueba la evaluación ni la constancia de puertas;
  - quien registra una firma no aprueba el préstamo;
  - el representante no es aprobador.
- **Conservación:** constancias, firmas y análisis son de solo adición y conservan su huella.
- **Aislamiento:** las comprobaciones entre sucursales usan `companyWideRead` y devuelven solo datos acotados, como
  en K3.

## 6. Decisiones pendientes del propietario o la institución

1. Política crediticia para empresas: indicadores exigidos, umbrales, años y tipo de estados financieros.
2. Si los préstamos a empresas son parte del plan comercial (Billing).
3. Qué actos exige cada producto y si hacen falta límites de monto estructurados en los poderes.
4. Documentos exigidos para desembolsar a una empresa, por producto.
5. Aval de socios y aval corporativo: cuándo se exigen, cobertura y tasación.
6. Grupo económico: si se consolida la exposición de empresa y socios, y su límite.
7. Comprobante fiscal de los cobros a empresas (B01/E31 o B02/E32) y su tratamiento.
8. Clasificación regulatoria de la cartera comercial y su reporte.
9. Si la cobertura parcial de screening basta para aprobar.
10. Número de las migraciones K4, coordinado con C8 (§7).

## 7. Migraciones futuras

Números a reservar en el momento de implementar, después de las de C8. No se reserva ninguno ahora para no
interferir con C8.

| Migración | Contenido | Financial Core |
| --- | --- | --- |
| K4-A `business_lending_structures` | `eligible_party_types` en las versiones de producto (por omisión `PERSON`). `loan_business_credit_analyses`. Límites estructurados de poderes. Garante y propietario empresa. Extensión de 161 a personas relacionadas. Sin cambiar ninguna puerta: todo sigue bloqueado. | No |
| K4-B `business_lending_gates` | `loan_business_gates`, `loan_contract_signatures`, readiness de empresa, sustitución del disparador de `loans` (FC-1) y guarda de desembolso (FC-2/FC-3). La habilitación sigue apagada por política. | Sí, con autorización específica |

Cada una lleva:
- preflight, upgrade y verify;
- verify 135 global;
- baseline desde la historia y catálogo de compatibilidad;
- prueba de actualización con datos de persona idénticos;
- Admin `PRINCIPAL_SCHEMAS`.

## 8. Plan de implementación y criterios de aceptación

| Etapa | Entrega | Criterios de aceptación |
| --- | --- | --- |
| K4.0 | Decisiones de §6 y autorización del Financial Core | Registradas en DECISIONS. Sin ellas no se pasa de K4.1. |
| K4.1 (K4-A) | Estructuras, análisis empresarial y garantes corporativos, todo con el préstamo de empresa bloqueado | La base sigue rechazando préstamos a empresas. El análisis calcula los indicadores exactos. Garante corporativo sin duplicar KYB. Préstamos de persona: regresión P0 idéntica. |
| K4.2 (K4-B) | Puertas, firmas y desembolso | Ver la lista de criterios de K4.2. |
| K4.3 | Interfaz y canales | WebApp: solicitud, análisis, firmas y puertas visibles. Mobile: rechazo explícito para empresa sin romper versiones antiguas. Admin: compatibilidad y puente excluido. Reportes con tipo de cliente. E2E en Chromium y WebKit. |
| K4.4 | Habilitación | Política C1 aprobada por otra persona. Producto con `COMPANY`. Ensayo en base desechable. PostgreSQL completo y P0 en verde. Recertificación del Financial Core documentada. |

**Criterios de K4.2:**
- Un poder revocado o vencido entre la aprobación y el desembolso hace fallar el desembolso, también con SQL
  directo.
- La firma mancomunada exige N representantes distintos sobre la misma versión del contrato.
- Una determinación desactualizada bloquea la aprobación y el desembolso.
- Hay prueba de interbloqueo con barreras.
- Los cálculos del préstamo de empresa son idénticos a los de persona con los mismos términos.

## 9. Dependencias

- **K2 y K3** (esquema 207): estructura, poderes, beneficiarios, KYB, riesgo KYB y screening.
- **C1:** políticas versionadas y aprobación independiente.
- **C2 y C3:** matriz y screening.
- **161:** conflictos de interés, que debe extenderse.
- **196:** evaluación crediticia.
- **142:** capa fiscal.
- **K0:** nombre visible.
- **C8:** coordinación de numeración y suites extensas. K4 no se implementa en paralelo con migraciones de C8 sin
  acordar números.
