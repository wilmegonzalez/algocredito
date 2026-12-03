# Clientes empresariales y KYB — arquitectura

**Estado: diseño, sin implementación.** Fecha: 2026-11-25. No se modificaron código, migraciones, versiones, Financial
Core, Billing Core ni los archivos de Compliance C2/C3. **Las referencias normativas citan textos oficiales leídos**
(Ley 155-17 y Reglamento 408-17 publicados por la Superintendencia de Bancos). Ningún porcentaje, documento obligatorio
ni política de aprobación se propone sin fuente; donde la norma calla, queda como **configuración de la institución**.

---

## 0. Resumen

1. **El cliente sigue siendo una sola entidad** (`clients`), ampliada con `party_type` (`PERSON` por defecto, `COMPANY`
   nuevo). Préstamos, cuentas, cobros, contabilidad y reportes ya referencian `clients(tenant_id, id)` en 31 claves
   foráneas: un cliente empresa entra en todos ellos sin tablas paralelas ni duplicar expedientes.
2. **Lo propio de la empresa vive aparte**, en tablas nuevas ligadas al cliente: perfil societario, documentos
   constitutivos, relaciones (representantes, socios, directivos, apoderados) y beneficiarios finales.
3. **Las personas relacionadas no duplican expedientes**: si ya son clientes, la relación apunta a su ficha; si no lo
   son, quedan como «persona relacionada» con los datos mínimos que exige la norma, sin convertirse en clientes.
4. **El beneficiario final se calcula con la regla oficial**: persona física con 20 % o más, directo o indirecto por
   cadena; si nadie lo alcanza, control por otros medios; si tampoco, el cargo gerencial de mayor rango
   (Reglamento 408-17 arts. 4 y 38). El cálculo propone; una persona lo revisa y otra lo aprueba.
5. **La operación de una empresa la hacen personas naturales con representación vigente y verificada**: abrir cuentas,
   firmar contratos o pedir préstamos exige un representante con poder vigente para ese acto.
6. **Fases**: K0 compatibilidad de nombres → K1 cliente empresa y expediente → K2 relaciones y beneficiario final →
   K3 integración con Compliance → K4 préstamos y garantías → K5 cuentas de ahorro. Cada fase con su migración nueva y
   sus criterios.

---

## 1. Requisitos normativos verificados

| # | Requisito | Fuente | Uso en el diseño |
| --- | --- | --- | --- |
| N1 | Identificar y verificar razón social, número de identificación tributaria, forma jurídica y prueba de existencia | Ley 155-17, art. 40.1 | Perfil societario y documentos constitutivos |
| N2 | Entender la estructura de titularidad, propiedad y control, y los nombres de la alta gerencia | Ley 155-17, art. 40.2 | Relaciones societarias y directivos |
| N3 | Dirección de la oficina o establecimiento principal | Ley 155-17, art. 40.3 | Domicilio principal |
| N4 | Identificar y verificar al beneficiario final | Ley 155-17, arts. 38.3 y 40.4 | Beneficiarios finales |
| N5 | Identificar a quien dice actuar en nombre del cliente y verificar que está autorizado | Ley 155-17, art. 38.2 | Representantes y poderes con vigencia |
| N6 | Propósito y carácter de la relación | Ley 155-17, art. 38.4 | Perfil de cumplimiento empresarial |
| N7 | Beneficiario final: persona física con control efectivo final o al menos 20 % del capital | Ley 155-17, art. 2.5 | Regla de cálculo |
| N8 | Participación igual o superior a 20 %; si no se determina, control por otros medios; si nadie, mayor rango gerencial | Reglamento 408-17, art. 4 y párrafos I–II | Regla de cálculo en tres pasos |
| N9 | Cadena de titularidad: participación directa o indirecta igual o mayor a 20 % | Reglamento 408-17, art. 38 | Cálculo indirecto por cadena |
| N10 | Datos mínimos del beneficiario final: documento de identidad, identificación tributaria del país de residencia fiscal, nombre, domicilio, porcentaje y/o control; y cada entidad de la cadena con su razón social, identificación y porcentaje | Reglamento 408-17, art. 39 | Campos de persona relacionada y de entidad intermedia |
| N11 | Documentación de beneficiario final y cadena disponible 10 años | Reglamento 408-17, art. 40; Ley 155-17, art. 43 | Conservación (bitácora 197 y evidencias) |
| N12 | Debida diligencia ampliada ante mayor riesgo; simplificada no cabe con sospecha | Ley 155-17, art. 42 | Nivel de diligencia del perfil empresarial (C2) |
| N13 | Estándar internacional: transparencia de personas y estructuras jurídicas | GAFI, Recomendaciones 10, 24 y 25 | Interpretación (Reglamento art. 45), no requisito adicional |

**Obligaciones de la empresa cliente, no de AlgoCrédito ni del sujeto obligado**: la declaración anual de
beneficiarios finales a la DGII y el aviso en seis meses ante cambios (Reglamento arts. 38 y 42) corresponden a la
entidad declarante. El diseño solo registra la fecha de última actualización informada por el cliente; no la impone.

**No definido por la norma consultada (configuración de la institución, nunca valor por defecto inventado):**
lista exacta de documentos constitutivos por forma jurídica, vigencia máxima aceptada de certificados, frecuencia de
revisión por riesgo, umbrales de aprobación por monto, y formas jurídicas admitidas por producto.

---

## 2. Modelo actual y dependencias

### 2.1 Cliente hoy

- `clients`: persona natural. Nombre (`first_name`, `last_name`), documento (`CEDULA`/`PASSPORT`, con país),
  contacto, dirección dominicana (provincia, municipio, sector), ocupación, estado y aprobación, archivo y
  anonimización, sucursal de origen y de atención, cartera (`assigned_to`) y código.
- Documentos de identidad (`client_identity_documents`): solo `CEDULA`/`PASSPORT`, anverso y reverso, versionados.
- Perfil de cumplimiento (160) y su revisión independiente; C2 (198) evaluación de riesgo; C3 (199) screening y PEP,
  todos por `client_id`.
- Socios (`party_affiliations`) y conflictos de interés (`user_client_links`, 161).

### 2.2 Dependencias (31 claves foráneas hacia `clients`)

| Módulo | Uso del cliente | Impacto de un cliente empresa |
| --- | --- | --- |
| Préstamos, contratos, desembolsos | `loans.client_id`; el contrato imprime `first_name || ' ' || last_name` | Contrato necesita razón social, RNC y bloque de firma del representante |
| Pagos, cobranza, promesas, acuerdos | Por préstamo y cliente | Ninguno estructural; nombres a mostrar |
| Cuentas de clientes (160–196) | `customer_account_parties` (solo `PRIMARY_HOLDER` hoy; `AUTHORIZED_SIGNER` existe en el tipo pero lo bloquea un CHECK) | Firmantes autorizados: requiere habilitar el rol (decisión del Financial Core) |
| Garantías | `guarantors` (personas naturales: `CEDULA`/`PASSPORT`/`OTHER`) y `collateral_assets` | Aval corporativo y bienes de una empresa no caben hoy |
| Contabilidad | `accounting_journal_lines.client_id` como dimensión | Ninguno |
| Fiscal | `fiscal_documents.client_id`; 607 usa la identificación del comprador | El RNC de la empresa encaja mejor que la cédula |
| Reportes, exportaciones, búsqueda, tableros | 118 consultas componen el nombre con `first_name` y `last_name` | Riesgo principal de presentación |
| Compliance 160/197–199 | Por `client_id` | KYB necesita sujetos no clientes (beneficiarios finales, representantes) |
| Admin y móvil | Consumen el contrato HTTP de clientes | Campos nuevos aditivos; el móvil antiguo no debe romperse |

---

## 3. Modelo propuesto

### 3.1 Principios

- **Una ficha por cliente**, sin importar su naturaleza. Nada se mueve de `clients`; solo se añade.
- **Aditivo y compatible**: todo cliente existente queda `PERSON` y se comporta igual.
- **Lo societario no se mezcla con lo financiero**: tablas propias, sin tocar saldos, cálculos ni asientos.
- **Personas relacionadas sin expediente duplicado**: se enlazan al cliente si ya existe; si no, se registran con el
  mínimo legal.
- **Todo cambio societario es una versión de solo añadir**, con quien prepara y quien aprueba distintos, y evidencia.

### 3.2 Cliente (`clients`, ampliado)

| Campo nuevo | Contenido |
| --- | --- |
| `party_type` | `PERSON` (por defecto, todos los existentes) o `COMPANY` |
| `legal_name`, `trade_name` | Razón social y nombre comercial (solo `COMPANY`) |
| `display_name` | Nombre a mostrar mantenido por la base: persona = nombre y apellido; empresa = razón social |

- `document_type` admite `RNC` solo para `COMPANY`, validado con la función existente `is_valid_dominican_rnc_064`.
  Una empresa extranjera usa su identificación tributaria del país de residencia fiscal (N10) con país emisor.
- CHECK por naturaleza: una persona sigue exigiendo nombre; una empresa exige razón social y no admite cédula.
- Unicidad: la misma clave normalizada existente (`normalized_document_number`) evita dos empresas con el mismo RNC.

**Compatibilidad de nombres (K0)**: antes de admitir empresas, las 118 consultas pasan a `display_name`. Como red de
seguridad, una empresa guarda su razón social en `first_name` y `last_name` vacío mientras quede alguna consulta
antigua (el resultado se lee bien en todas ellas). Se retira al terminar la migración de consultas.

### 3.3 Expediente empresarial (tablas nuevas)

| Tabla | Contenido | Fuente |
| --- | --- | --- |
| `client_company_profiles` (versionada) | Forma jurídica, fecha y país de constitución, registro mercantil (número y vigencia declarada), actividad económica, domicilio fiscal y oficina principal, propósito de la relación, última actualización de beneficiarios informada a la DGII | N1, N3, N6 |
| `client_company_documents` | Documentos constitutivos, registro mercantil, actas, poderes y certificaciones; reutiliza `stored_files` (antivirus, SHA-256, sin contenido activo) | N1, N5, N11 |
| `related_persons` | Persona física que no es cliente: nombre, documento y país, identificación tributaria de su país de residencia fiscal, nacionalidad, domicilio | N10 |
| `related_entities` | Entidad intermedia de una cadena que no es cliente: razón social, identificación tributaria y país, domicilio | N9, N10 |
| `client_company_relationships` | Relación entre la empresa y una persona o entidad (cliente existente, persona relacionada o entidad relacionada): tipo, porcentaje de participación, tipo de control, cargo, vigencia, evidencias | N2, N5 |
| `client_representation_powers` | Poder de representación: representante (relación), alcance (actos permitidos), límites declarados, vigencia, documento que lo respalda, firma individual o conjunta | N5 |
| `client_beneficial_owner_determinations` (versionada) | Resultado propuesto y aprobado: beneficiarios con su vía (participación, control, mayor rango gerencial), porcentaje efectivo, cadena, regla aplicada y fecha | N7–N9 |

Tipos de relación: `LEGAL_REPRESENTATIVE`, `ATTORNEY_IN_FACT`, `SHAREHOLDER`, `PARTNER`, `DIRECTOR`,
`SENIOR_MANAGER`, `CONTROLLER_OTHER_MEANS`. La lista exacta de cargos y alcances la configura la institución.

Un extremo de la relación es exactamente uno de: `client_id`, `related_person_id`, `related_entity_id` (CHECK
`num_nonnulls = 1`). Una entidad relacionada tiene a su vez relaciones con sus propios socios: así se recorre la cadena.

### 3.4 Cálculo del beneficiario final

1. **Participación**: porcentaje efectivo = producto de los porcentajes a lo largo de cada camino desde la empresa
   hasta cada persona física, sumando caminos. Resultado en numérico exacto, sin redondeo intermedio. Beneficiario
   si el efectivo es igual o superior al 20 % (Ley art. 2.5; Reglamento arts. 4 y 38).
2. **Control por otros medios**: personas marcadas `CONTROLLER_OTHER_MEANS` con su sustento (Reglamento art. 4,
   párrafo II).
3. **Mayor rango gerencial**: si no hay nadie por 1 ni 2 (Reglamento art. 4, párrafo I).

- El cálculo detecta ciclos, porcentajes que superan 100 % en un mismo nivel y cadenas incompletas (entidad sin socios
  declarados), y los presenta como bloqueos de revisión, no los corrige solo.
- Los umbrales salen de la norma citada. Si una norma sectorial fija otro, entra como catálogo versionado del perfil
  regulatorio (Compliance 197), nunca en el código.
- La determinación la prepara una persona y la aprueba otra (mismo patrón que perfil regulatorio y políticas de C1).

### 3.5 Representación y capacidad para operar

- Una empresa nunca «actúa»: actúa un representante con poder **vigente**, **aprobado** y cuyo **alcance cubre el
  acto** (solicitar préstamo, firmar contrato, abrir cuenta, retirar, transferir, autorizar débito, otorgar garantía).
- Firma conjunta: el poder declara cuántas firmas requiere; el acto no se completa con menos.
- El representante es una persona natural identificada (cliente o persona relacionada) y pasa su propio screening.
- La verificación la hace el backend en el momento del acto y queda en la constancia del acto; un poder vencido o
  revocado bloquea actos nuevos sin alterar los ya hechos.

---

## 4. Integración con Compliance

| Componente | Integración | Restricción |
| --- | --- | --- |
| Perfil regulatorio y catálogo (197) | Las obligaciones `DO-LEGAL-ENTITY` y `DO-CDD` pasan a aplicables cuando haya clientes empresa | Sin tocar 197 |
| Perfil de cumplimiento (160) | Se reutiliza para la empresa con campos de persona natural opcionales; el nivel de diligencia y la revisión independiente no cambian | No relajar la autorrevisión prohibida |
| Evaluación de riesgo (C2, 198) | La empresa es un `client_id` más; factores nuevos (forma jurídica, cadena compleja, jurisdicción de socios, beneficiarios PEP) los define la matriz versionada | Lo decide C2; aquí solo se exponen los datos |
| Screening y PEP (C3, 199) | Beneficiarios, representantes, directivos y entidades de la cadena deben pasar screening | **Hoy C3 solo admite `client_id`**: proponer al responsable de C3 un sujeto `related_person_id`/`related_entity_id` en una versión posterior; este diseño no modifica 199 |
| Revisiones periódicas | Cambios en relaciones, poderes o beneficiarios marcan el perfil para revisión | Frecuencia la fija la matriz de riesgo, no este diseño |
| Conservación | Evidencias en `compliance_evidence`/`client_company_documents`; eventos en la bitácora de 10 años | Ampliar `target_type` en migración nueva coordinada con Compliance |

---

## 5. Productos

| Producto | Regla propuesta | Cambios necesarios | Autorización |
| --- | --- | --- | --- |
| Préstamos | Cliente empresa aprobado, KYB aprobado y representante con poder para «solicitar préstamo» y «firmar contrato» | Contrato con razón social, RNC y firma del representante (nuevo diseño de PDF, versión `pdfLayoutVersion` nueva); elegibilidad por producto (`party_types` admitidos) | Elegibilidad: producto. Cálculos: sin cambios |
| Garantías | Aval corporativo (empresa como garante) y bienes a nombre de la empresa | `guarantors` acepta `party_type` y RNC, o enlace a cliente empresa; `collateral_assets.owner` empresa | Política de garantías de la institución |
| Cuentas de ahorro | Titular empresa; operan firmantes autorizados con poder | Habilitar `AUTHORIZED_SIGNER` en `customer_account_parties` y exigirlo en retiros, transferencias y débitos | **Financial Core**: autorización expresa |
| Socios (cooperativas) | Si la norma sectorial admite personas jurídicas socias, `party_affiliations` ya es por cliente | Ninguno estructural | Norma IDECOOP pendiente de confirmar |

Elegibilidad por producto: lista configurable de naturalezas admitidas por producto (por defecto, solo `PERSON`, para
que nada cambie hasta que la institución lo habilite).

---

## 6. Experiencia de uso

- **Alta**: el primer paso pregunta «Persona» o «Empresa». Empresa pide RNC (con validación y aviso de duplicado),
  razón social, nombre comercial, forma jurídica, actividad, domicilio fiscal y oficina principal, y propósito.
- **Cliente 360° de una empresa**: mismas pestañas actuales más **Estructura** (árbol de propiedad con porcentajes
  directos y efectivos), **Representación** (poderes con vigencia, alcance y alertas de vencimiento), **Beneficiarios
  finales** (resultado, vía y estado de aprobación) y **Documentos constitutivos**.
- **Relacionar personas**: buscador que ofrece primero clientes existentes (sin duplicar); si no existe, alta de
  persona relacionada con solo los campos de N10.
- **Bloqueos explicados**: «No se puede firmar: el poder de María Pérez venció el 3 de marzo» en lugar de botones
  ocultos; el backend decide.
- **Listados**: columna de naturaleza, filtro Persona/Empresa, y el nombre siempre desde `display_name`.
- **Móvil y Admin**: los campos son aditivos; un cliente antiguo de la app móvil ve empresas con su razón social (por la
  red de compatibilidad K0) y no puede crear empresas hasta actualizarse.

---

## 7. APIs (aditivas)

| Ruta | Uso |
| --- | --- |
| `POST/PATCH /clients` | Acepta `partyType` y los campos de empresa; sin `partyType` = `PERSON` (compatible) |
| `GET /clients/:id` | Añade `partyType`, `displayName` y `company` (resumen) |
| `GET/POST /clients/:id/company-profile` | Versiones del perfil societario |
| `GET/POST /clients/:id/company-documents` | Documentos constitutivos y su contenido con verificación de huella |
| `GET/POST /clients/:id/relationships`, `POST .../:relId/end` | Relaciones con vigencia |
| `GET/POST /related-persons`, `/related-entities` | Altas y búsqueda dentro de la empresa (tenant) |
| `GET/POST /clients/:id/representation-powers`, `POST .../:id/approve|revoke` | Poderes con aprobación independiente |
| `GET/POST /clients/:id/beneficial-owners/determinations`, `POST .../:id/approve|reject` | Cálculo propuesto y decisión |
| `GET /clients/:id/representation/check?act=` | El backend responde si un acto puede hacerse y con quién |

Idempotencia con `Idempotency-Key`, versión esperada en cada cambio, y errores con código y mensaje del catálogo.

---

## 8. Permisos y seguridad

| Permiso nuevo | Uso | Concesión |
| --- | --- | --- |
| `clients.company.manage` | Registrar y editar el expediente empresarial y sus relaciones | Como `clients.edit` |
| `clients.company.review` | Aprobar perfil societario, poderes y beneficiarios finales (nunca lo propio) | Solo propietario (`OWNER_ONLY_GRANT`) |
| `clients.related.view` | Ver personas relacionadas y su documento completo | Con `clients.view`; el documento completo con `sensitive.export` en exportaciones |

- **RLS** con `FORCE` y `tenant_isolation` en todas las tablas nuevas; alcance de sucursal y cartera heredado del
  cliente empresa (las personas relacionadas solo se ven a través de una empresa visible).
- **SoD**: quien prepara no aprueba (perfil, poderes, beneficiarios), también para el propietario; conflictos de
  interés (161) se extienden a representantes y socios que sean usuarios de la empresa.
- **Inmutabilidad**: versiones y relaciones terminadas no se borran (conservación 10 años, N11).
- **Privacidad**: los datos de beneficiarios y representantes no salen en reportes sin `clients.related.view` ni en
  exportaciones sin `sensitive.export`.

---

## 9. Migraciones incrementales (números al implementar; hoy existen hasta 199)

| Fase | Migración | Contenido |
| --- | --- | --- |
| K0 | Sin migración, o `display_name` generada | Consultas de nombre a `display_name`; pruebas de presentación |
| K1 | Nueva | `party_type`, campos de empresa, `RNC`, CHECKs por naturaleza, perfil societario, documentos |
| K2 | Nueva | Personas y entidades relacionadas, relaciones, poderes, determinaciones de beneficiario final |
| K3 | Coordinada con Compliance | `target_type` de evidencias, sujeto ampliado de screening (en versión de C3) |
| K4 | Nueva | Elegibilidad por producto, garante empresa, contrato con representante |
| K5 | Nueva, **Financial Core** | Firmantes autorizados en cuentas y verificación en operaciones |

Cada una con preflight y verify, baseline reconstruido, catálogo de compatibilidad, prueba de actualización con datos
existentes intactos y prueba con el rol runtime real. Ninguna edita una migración ya probada.

---

## 10. Riesgos

| Riesgo | Mitigación |
| --- | --- |
| 118 consultas componen el nombre de persona | K0 previa con pruebas de presentación por módulo; red de compatibilidad en `first_name` |
| Contratos firmados por quien no puede representar | Verificación del poder en el backend al firmar y constancia en el contrato |
| Cadenas complejas o circulares | Detección y bloqueo de revisión; nunca cálculo silencioso |
| Beneficiarios no clientes fuera de screening | K3 depende de ampliar el sujeto en C3 |
| Firmantes en cuentas tocan el Financial Core | K5 separada, con autorización expresa y recertificación P0 |
| Móvil antiguo | Campos aditivos; creación de empresas solo en clientes actualizados |
| Requisitos documentales inventados | Catálogo configurable por la institución; sin lista por defecto |

---

## 11. Plan por fases y criterios de aceptación

| Fase | Alcance | Criterios de aceptación |
| --- | --- | --- |
| **K0** | Nombre a mostrar unificado | Todas las pantallas, reportes, exportaciones, contratos y recibos usan `display_name`; ninguna regresión en las suites existentes |
| **K1** | Cliente empresa y expediente | Alta de empresa con RNC válido y no duplicado; clientes existentes intactos (huella antes/después); perfil societario versionado con aprobación independiente; documentos con antivirus y huella; móvil antiguo lista empresas sin error |
| **K2** | Relaciones, poderes y beneficiario final | Relacionar un cliente existente sin duplicarlo; cálculo indirecto exacto con cadenas de prueba (20 % exacto, 19,99 %, varios caminos, ciclo, cadena incompleta); vía de control y de mayor rango gerencial; aprobación por otra persona; poder vencido bloquea actos |
| **K3** | Compliance | Riesgo de C2 recibe datos KYB; beneficiarios y representantes en screening (tras la versión de C3); cambios societarios marcan revisión; todo en la bitácora de 10 años |
| **K4** | Préstamos y garantías | Préstamo a empresa con representante vigente; contrato con razón social, RNC y firma del representante; aval corporativo; cálculos financieros idénticos a los de persona (regresión P0) |
| **K5** | Cuentas | Titular empresa con firmantes autorizados; retiros y transferencias exigen firmante con poder (conjunta si aplica); recertificación del Financial Core |

[Diseño detallado de K5-A y K5-B](K5_BUSINESS_SAVINGS_ARCHITECTURE.md).

---

## 12. Decisiones pendientes

1. Formas jurídicas y documentos aceptados por la institución (catálogo configurable; la norma no fija lista).
2. Si una empresa extranjera puede ser cliente y con qué identificación.
3. Garantías de empresas: política de aval corporativo.
4. Firmantes autorizados en cuentas (Financial Core).
5. Ampliación del sujeto de screening en C3 (responsable de Compliance C3).
6. Personas jurídicas como socias de cooperativas (norma IDECOOP, pendiente de confirmar).
