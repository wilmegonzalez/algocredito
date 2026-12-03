# K2 — Estructura societaria, representación y beneficiarios finales — 2026-11-26

Fase K2 de la [arquitectura de clientes empresariales](BUSINESS_CLIENTS_KYB_ARCHITECTURE.md), sobre K0 y
[K1](K1_BUSINESS_CLIENTS.md). Migración **206**, integrada en el árbol principal junto con 205 (verificación 135)
y 207 ([K3](K3_BUSINESS_KYB.md)); baseline v207. Desde su integración, 206 es inmutable.

## Funcionalidad

| Área | Qué hace |
| --- | --- |
| Relaciones | Accionistas, socios, representantes legales, apoderados, directivos, alta gerencia y control por otros medios. Una relación se declara con su vigencia, documento de respaldo y notas; no se edita: se termina con motivo y se declara otra. |
| Sin duplicar identidades | Antes de registrar se busca por documento: primero entre clientes visibles, luego entre personas o entidades ya registradas. Un cliente se relaciona por su ficha; la base rechaza registrar como persona relacionada el documento de un cliente. Una persona o entidad relacionada se reutiliza entre expedientes. |
| Cadena de propiedad | Una entidad intermedia declara sus propios socios en el expediente de la empresa. Un cliente empresa socio aporta los socios de su propio expediente. Terminar una entidad termina también los socios de su cadena, salvo que otra relación vigente la mantenga. |
| Beneficiarios finales | Cálculo en el backend con la regla de la Ley 155-17 art. 2.5 y el Reglamento 408-17 arts. 4 y 38: 20 % o más directo o indirecto (producto por cadena, suma de cadenas, aritmética exacta de BigInt sin redondeo intermedio); si nadie, control por otros medios; si tampoco, el cargo gerencial de mayor rango. |
| Inconsistencias | Ciclos (también entre expedientes), entidades sin socios, niveles por encima del 100 %, varios gerentes sin rango y ningún beneficiario se presentan como bloqueos; participaciones que no llegan al 100 % se avisan sin bloquear. Nada se corrige solo. |
| Determinación | Versionada y de solo adición: método, beneficiarios con sus cadenas, observaciones, foto de la estructura y su huella SHA-256, justificación. La prepara una persona y la decide otra, también el propietario. Con bloqueos no se aprueba (también en la base). Si la estructura cambia, la determinación queda desactualizada y no se aprueba. |
| Poderes de representación | Representante (relación vigente de persona natural), actos que cubre, límites declarados, firma individual o conjunta con número de firmas, vigencia y documento del expediente. Lo prepara una persona y lo aprueba otra; se revoca con motivo; terminar la relación revoca sus poderes. |
| ¿Quién puede actuar? | `GET /clients/:id/representation/check?act=` devuelve, en la fecha de la empresa, los representantes con poder vigente para el acto y los motivos de bloqueo («El poder de X venció el …»). Responde siempre `financialOperationsEnabled: false`. |
| Cliente 360° | Pestañas **Estructura** (árbol de propiedad, representación y gerencia, historial), **Representación** (poderes, avisos de vencimiento a 30 días, comprobación por acto) y **Beneficiarios finales** (cálculo vigente, cadenas, bloqueos, determinaciones y su revisión). |
| Privacidad | Sin `clients.related.view`, el documento y la identificación tributaria de personas relacionadas salen enmascarados y sin domicilio. |

Actos de representación (operaciones del sistema, no política): solicitar préstamos, firmar contratos, abrir cuentas,
retirar, transferir, autorizar débitos automáticos y otorgar garantías. Qué acto exige qué poder lo decidirá la
institución en K4 y K5.

## Modelo de datos (migración 206 `business_client_structure`)

| Tabla | Contenido |
| --- | --- |
| `client_related_persons` | Persona física que no es cliente: nombre, documento (cédula, pasaporte o extranjero) y país, identificación tributaria de su residencia fiscal, nacionalidad, domicilio. Única por documento en la empresa usuaria. El documento no se cambia. |
| `client_related_entities` | Entidad intermedia: razón social, identificación tributaria y país (RNC validado si es DO), domicilio. Única por identificación. |
| `client_company_relationships` | Empresa (o entidad de su cadena, `holder_entity_id`) → exactamente un cliente, persona o entidad. Porcentaje solo en accionistas y socios (0 < p ≤ 100, seis decimales). Representación, gerencia y control solo de personas naturales. Solo termina. |
| `client_representation_powers` | Poder con actos, límites, firma, vigencia, documento y revisión independiente; transiciones pendiente → aprobado o rechazado, y pendiente o aprobado → revocado. |
| `client_beneficial_owner_determinations` | Determinación versionada, una pendiente por empresa; aprobada sin bloqueos y por otra persona. |

- RLS y FORCE RLS en las cinco tablas. Relaciones, poderes y determinaciones heredan la visibilidad de la empresa
  (política restrictiva `company_scope_206`). Personas y entidades relacionadas son de empresa usuaria; el backend
  las expone solo a través de un expediente visible.
- Disparadores de conservación: sin DELETE ni TRUNCATE, sin editar lo declarado.
- Vista `client_company_counterparties_206` (`security_invoker`): contrapartes vigentes de cada expediente, para el
  screening de K3.
- `runtime-privileges.sql`: el runtime no recibe DELETE ni TRUNCATE en las cinco tablas, ni escritura en la vista.
- El bloqueo financiero de 201 no se toca; su presencia está en el verify de 206.
- Preflight: exige versión ≥ 203 y las tablas de 201 (no la fila de 201, que un baseline no conserva).

## Permisos

- `clients.company.manage` (K1): declarar relaciones, preparar poderes y determinaciones, revocar poderes.
- `clients.company.review` (K1, solo el propietario la concede): aprobar o rechazar poderes y determinaciones.
- `clients.related.view` (nuevo, depende de `clients.view`): documento y domicilio completos de personas relacionadas.

## Pruebas (bases desechables, datos sintéticos)

| Prueba | Resultado |
| --- | --- |
| Migración 206 sobre v204: preflight, upgrade, verify, segunda ejecución sin cambios | PASS |
| `backend/test/beneficial-ownership.test.ts` (12): 20 % exacto, 19,99 %, varias cadenas, umbral por un millonésimo, ciclo, cadena incompleta, más y menos del 100 %, control, gerencia y rango, indeterminado, cliente empresa socio y ciclo entre expedientes, huella | 12/12 |
| `backend/test/postgres-business-client-structure.test.ts` (12): cliente sin duplicar, persona reutilizada, cadena y guardas de la base, beneficiarios exactos, revisión independiente y carrera de idempotencia, determinación desactualizada, ciclo bloqueado también en la base, poderes y comprobación del acto, poder vencido, cascada al terminar, privacidad, aislamiento y runtime sin DELETE/TRUNCATE | 12/12, más K1 12/12 |
| Backend unitario | 1218 PASS, 2 FAIL ajenos a K2 (catálogo de códigos C5–C7 y consulta de `program.service.ts` de C7; fallan igual en el árbol principal) |
| Tipos y arquitectura backend | PASS |
| Frontend `verify` (sin build de producción) | PASS |
| Frontend completo | 2017/2018; el fallo es `AppShellComponent` (recuento del menú de C7) y falla igual en el árbol principal |
| Build de desarrollo | PASS |
| E2E `e2e/business-structure`: alta de empresa, estructura con cadena, beneficiarios exactos, determinación sin autoaprobación, representación sin operaciones financieras | Chromium escritorio, tableta y móvil 3/3; WebKit móvil 1/1 |

El focal y el E2E usan copias en el scratchpad de los runners canónicos que aplican 206 encima de v204 antes de los
privilegios, porque 206 aún no está en el baseline. No se ejecutaron la suite PostgreSQL completa ni la batería de
compatibilidad de baselines; esa batería corresponde a la integración.

## Compatibilidad

- **Admin**: el puente no recibe privilegios sobre las tablas de K2. `principal-contract.ts` admite hasta 204: al
  integrar 205 y 206 hay que añadirlas a `PRINCIPAL_SCHEMAS` en `algocredito-admin`.
- **Mobile**: K2 solo añade rutas; los contratos de `/clients` no cambian.

## Limitaciones

- **Sin operaciones financieras para empresas**: el bloqueo de 201 sigue; la comprobación de representación es
  informativa.
- **Facultades por acto, cargos y documentos exigidos**: no fijados por la norma ni por la institución; los poderes
  guardan lo que la empresa declara.
- **Duplicados ante clientes no visibles**: resuelto en K3. La búsqueda detecta en toda la empresa un cliente con
  ese documento sin revelarlo, y se relaciona por su documento.
- **Cadena de una entidad por expediente**: los socios de una entidad intermedia se declaran en cada expediente que la
  usa.
- **Sin edición de datos de personas relacionadas** en la API (la base admite versionado optimista; queda para
  después). Una corrección de documento es un registro nuevo.
- **Conflictos de interés (161)** de representantes y socios que sean usuarios: K3.

## Integración

Hecha el 2026-11-26. Se aplicaron los 32 archivos de [`K2_CHANGED_FILES.txt`](K2_CHANGED_FILES.txt), sin conflictos.
Esquema esperado 207, baseline v207, catálogo de compatibilidad y Admin 184–207: ver [K3](K3_BUSINESS_KYB.md).

## Preparación para K3

- `client_company_counterparties_206` entrega cada contraparte vigente con su tipo (cliente, persona o entidad
  relacionada) para el screening de C3, cuando C3 admita sujetos que no son clientes.
- Las determinaciones aprobadas y su huella permiten marcar revisión cuando la estructura cambie.
- `representationFor()` es la función que K4 y K5 llamarán en el momento del acto.
