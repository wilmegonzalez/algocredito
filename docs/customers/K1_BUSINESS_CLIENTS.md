# K1 — Clientes empresa y expediente societario — 2026-11-26

Fase K1 de la [arquitectura de clientes empresariales](BUSINESS_CLIENTS_KYB_ARCHITECTURE.md), sobre la
centralización de nombres de [K0](K0_CLIENT_DISPLAY_NAME.md). **Implementada y probada en el worktree aislado
`algocredito-kyb` (rama `claude/kyb-k1`) e integrada al árbol principal antes de C6.**

## Por qué un worktree

C4 tenía en curso la migración 200 y el baseline v200. Si 201, y el código que lee sus columnas nuevas, entraban
al árbol compartido, las pruebas de baseline, compatibilidad y PostgreSQL de C4 habrían visto una migración y unas
columnas ajenas. El propietario eligió desarrollar 201 fuera e integrarla cuando C4 congele 200.

## Funcionalidad

| Área | Qué hace |
| --- | --- |
| Alta | El formulario pregunta «Persona» o «Empresa». Para una empresa pide RNC (formato y dígito verificador de la DGII, con aviso de duplicado), razón social, nombre comercial y contacto. Una persona se registra como antes. |
| Edición | Cada cliente se valida con el esquema de su naturaleza. La naturaleza no cambia después del alta, ni por la API ni por la base. |
| Nombre visible | `clientNameSql`, `clientDisplayName` y el pipe `clientName` devuelven la razón social de una empresa y el nombre y apellido de una persona. Las ~160 consultas de K0 lo heredan sin cambios. |
| Búsqueda | Razón social, nombre comercial y RNC, en el directorio y en la búsqueda global. |
| Orden | `clientSortSql`: persona por apellido y nombre (como antes), empresa por razón social, con su índice. |
| Avatar | Las iniciales de una empresa salen de las dos primeras palabras de su razón social. |
| Listado | Filtro «Personas y empresas / Personas / Empresas» en el servidor; la empresa muestra «Empresa · nombre comercial» y su RNC. |
| Cliente 360° | Datos de la empresa y una pestaña **Expediente societario** (perfil y documentos). Una empresa no muestra la pestaña de identidad ni la de cuentas y cumplimiento. Las acciones financieras aparecen deshabilitadas con su motivo. |
| Perfil societario | Versiones de solo adición: forma jurídica (declarada como texto), constitución, registro mercantil, actividad, domicilio fiscal y oficina, propósito y última actualización de beneficiarios a la DGII. La prepara una persona y la aprueba o rechaza otra, también si es el propietario. Una versión nueva parte de la vigente y sustituye a la anterior al aprobarse. |
| Documentos constitutivos | Reutilizan el almacenamiento privado: antivirus, huella SHA-256, PDF sin contenido activo e idempotencia. La descarga verifica la huella y queda auditada. Se conservan: no se editan ni se borran. |
| Bloqueo financiero | La base rechaza préstamos, titularidad de cuentas y afiliaciones para una empresa, también ante SQL directo (`CLIENT_COMPANY_FINANCIAL_NOT_ENABLED`, 409). Los selectores de solicitante de préstamo y de titular de cuenta solo ofrecen personas. |

Permisos nuevos:
- `clients.company.manage`: preparar el expediente. Depende de `clients.view` y `clients.edit`.
- `clients.company.review`: aprobar el perfil. Lo concede solo el propietario (`OWNER_ONLY_GRANT`).

Auditoría: perfil preparado, aprobado y rechazado; documento adjuntado, consultado y descargado, con sus etiquetas
en la bitácora.

## Migración 201 `business_clients` (inmutable desde su integración)

- `clients`:
  - `party_type` (`PERSON` por defecto, todos los existentes), `legal_name` y `trade_name`;
  - `first_name` pasa a `varchar(200)` sin reescribir la tabla;
  - CHECK por naturaleza: una persona no tiene razón social ni RNC; una empresa exige RNC válido (función existente
    `is_valid_dominican_rnc_064`) y razón social;
  - disparador `clients_party_sync_201`: impide cambiar la naturaleza y copia la razón social a `first_name`, con
    `last_name` vacío. Es la red de compatibilidad para la app móvil instalada y las lecturas de nombre y apellido;
  - una empresa anonimizada pierde ambos nombres;
  - la unicidad del RNC reutiliza `clients_tenant_document_key`.
- Índices: orden por nombre y empresas por fecha.
- Guardas de operaciones financieras de empresa en `loans`, `customer_account_parties` y `party_affiliations`
  (BEFORE INSERT/UPDATE OF client_id). No cambian nada para las personas.
- Tablas nuevas `client_company_profiles` y `client_company_documents`:
  - FK compuestas por tenant, RLS y FORCE RLS;
  - política restrictiva que hereda la visibilidad (sucursal) del cliente;
  - disparadores de conservación (sin UPDATE de datos, DELETE ni TRUNCATE);
  - una sola versión pendiente;
  - en la base, quien prepara no puede decidir.
- `runtime-privileges.sql`: el runtime no recibe DELETE ni TRUNCATE en ambas tablas, ni UPDATE en documentos.
- Preflight (exige 200 y ningún cliente con RNC) y verify en modo de solo lectura.

## Pruebas (base desechable, datos sintéticos)

| Prueba | Resultado |
| --- | --- |
| Migración sobre v200: preflight, upgrade, verify, segunda ejecución sin cambios | PASS |
| `deployment/tests/upgrade-200-201-business-clients.test.sh`: 200 clientes existentes con la misma huella de columnas antes y después, todos `PERSON` | PASS |
| `backend/test/postgres-business-clients.test.ts` (10 casos): persona igual que antes; alta de empresa; RNC inválido, duplicado y mezclas rechazados; edición e inmutabilidad; búsqueda, filtro, orden y disponibilidad del RNC; bloqueo financiero en la base y en el selector de préstamos; perfil con revisión independiente, idempotencia, versión esperada y conservación; documentos con huella y conservación; aislamiento entre empresas y rol runtime sin DELETE ni TRUNCATE; anonimización | 10/10 |
| PostgreSQL focal junto a búsqueda global, nombre visible K0 y filtro de aprobación | 20/20 |
| Integridad y política de migraciones | 17/17 |
| Backend unitario | 1202 PASS; un fallo propio, la prueba K0 que esperaba la expresión anterior, corregido y repetido 3/3 |
| Tipos backend y arquitectura | PASS (5/5) |
| Frontend (`verify` sin build de producción y suite completa) | 2005/2005; incluye specs nuevos del formulario, nombre e iniciales y expediente societario |

El focal PostgreSQL usa un runner que restaura v200 y aplica 201 antes de los privilegios. Se usó porque 201 aún no
está en el baseline. Tras la integración basta el runner canónico.

No se ejecutaron:
- la suite PostgreSQL completa;
- E2E de navegador;
- la batería de compatibilidad de baselines con 201.

Esta última se ejecuta al integrar, cuando exista el baseline v201.

## Limitaciones

- **Sin operaciones financieras para empresas** (decisión de alcance): préstamos, cuentas, desembolsos, garantías,
  afiliaciones y débitos siguen cerrados. Se habilitan en K4 y K5.
- **Forma jurídica en texto declarado**: la institución no fijó un catálogo (decisión pendiente 1). Las categorías de
  documentos solo clasifican; no hay requisitos documentales.
- **Solo RNC dominicano**: la empresa extranjera es la decisión pendiente 2.
- **Compliance**:
  - una empresa no muestra la pestaña de cuentas y cumplimiento;
  - el KYC de C2 y el screening de C3 siguen pensados para personas;
  - la integración KYB es K3 y no se tocó ningún archivo de Compliance.
- **Enmascaramiento**: `maskName` de transferencias no cambia porque una empresa no puede ser titular de cuenta. Se
  revisa en K5.
- **Mobile**: lista y lee empresas con su razón social (red de compatibilidad), pero no puede crearlas hasta
  actualizarse. Admin no lee clientes.
- **Sin archivado de documentos**: un documento erróneo queda en el expediente; un flujo de archivado con motivo
  queda para después.

## Plan original de integración

Ejecutado para C6 en la secuencia 200 → 201 → 202, sin promover un baseline independiente v201. El informe C6 recoge la evidencia nueva.

1. Aplicar el diff de K1 del worktree al árbol principal y revisar los archivos compartidos que hayan cambiado.
2. C5 ya ocupa 202 y reservó 201 para K1: el árbol principal tiene un hueco 200→202 que solo se cierra integrando
   201. C5 debe repetir sus pruebas sobre la 201 definitiva.
3. `EXPECTED_SCHEMA_VERSION = 201`:
   - reconstruir el baseline v201 desde historia;
   - actualizar el manifiesto, las huellas y el catálogo de compatibilidad;
   - archivar la política v200.
4. Ejecutar la batería de migración (instalación limpia, base vacía, compatibilidad, matriz, backup y restore), el
   focal canónico y el frontend.
5. Desde la integración, 201 queda inmutable.

## Pendiente técnico ajeno a K1

`build-baseline-from-history.sh` falla desde 198 en `algocredito_verify_135`, que cuenta `( SELECT ` frente a
`current_setting('app.` y rechaza políticas con subconsultas `EXISTS` (C2–C5 y K1). Corregirlo exige una
verificación nueva en otra migración; las publicadas no se editan.

## Preparación para K2

- Existen `party_type`, el expediente versionado y los permisos `clients.company.manage` y `clients.company.review`.
  K2 añade personas y entidades relacionadas, relaciones, poderes y determinaciones de beneficiario final.
- Las tablas de K2 referencian el cliente empresa por `(tenant_id, client_id)`, heredan la misma política de
  sucursal y siguen el mismo patrón de conservación y revisión independiente.
- El bloqueo financiero de 201 es el punto donde K4 y K5 exigirán un representante con poder vigente.
