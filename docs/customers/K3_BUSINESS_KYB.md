# K3: KYB e integración con Cumplimiento (2026-11-26)

Fase K3 de la [arquitectura de clientes empresariales](BUSINESS_CLIENTS_KYB_ARCHITECTURE.md), construida sobre
[K1](K1_BUSINESS_CLIENTS.md), [K2](K2_BUSINESS_STRUCTURE.md) y Cumplimiento C1–C7.

**Estado:** implementado y probado localmente en el árbol principal, sin commits.

| Migración | Contenido |
| --- | --- |
| 205 `rls_policy_functions` | Corrige la verificación 135 |
| 206 `business_client_structure` | K2, integrada desde `algocredito-kyb2` |
| 207 `business_client_kyb` | K3 |

Versión y baseline:
- `EXPECTED_SCHEMA_VERSION` y baseline: **207**.
- El baseline v207 se construyó desde la historia completa, que no superaba 135 desde la 198.

Restricciones:
- El bloqueo financiero de K1 sigue: no hay préstamos, cuentas ni operaciones para personas jurídicas.
- Ninguna migración, baseline ni verificador anterior se modificó.

## Prerrequisitos resueltos

| Prerrequisito | Cómo quedó |
| --- | --- |
| 205 y 206 integradas | 205 nueva. 206 copiada sin cambios desde el worktree K2, con sus 32 archivos. |
| Duplicado de identidad entre sucursales | Ver abajo. |
| Participación sin identificar | Bloquea la aprobación de la determinación de beneficiarios. Ver abajo. |

**205.** Reescribe 23 políticas de C2–C7 y K1:
- las de empresa, con subconsulta escalar;
- las de alcance, con nueve funciones SQL de invocador, sin `SET` ni `SECURITY DEFINER`: el RLS de la tabla
  consultada se aplica igual.

Mismos nombres, mismo carácter restrictivo y mismo comando. 207 hace lo mismo con las tres políticas
`company_scope_206`.

**Duplicado de identidad entre sucursales.**
- La búsqueda por documento comprueba en toda la empresa usuaria (`companyWideRead`) si existe un cliente con ese
  documento.
- Solo devuelve `clientElsewhere: true`: sin nombre, sucursal ni identificador.
- Registrar a esa persona o entidad como nueva responde 409 `CLIENT_RELATED_PARTY_IS_CLIENT_ELSEWHERE`.
- Se relaciona con `CLIENT_BY_DOCUMENT`. En la estructura aparece como «Cliente de otra sucursal», y su naturaleza
  (persona o empresa) se usa para el cálculo sin exponer datos.

**Participación sin identificar.**
- Se calcula la fracción no declarada en cada nivel: si la raíz no tiene socios, toda; si un nivel no llega al
  100 %, la parte que falta, multiplicada por la cadena.
- Si esa fracción, sumada a la mayor participación por debajo del 20 %, puede alcanzar el 20 %, aparece el bloqueo
  `UNIDENTIFIED_SHARE`.
- Para una empresa sin capital por acciones o cuotas (fundación, asociación), quien prepara la determinación lo
  declara (`noShareCapitalDeclared`). Queda guardado en la determinación y genera el aviso no bloqueante
  `NO_SHARE_CAPITAL`.

## Funcionalidad

| Área | Qué hace |
| --- | --- |
| Perfil KYB | Es el perfil de debida diligencia de 160/198 del cliente empresa, no otro expediente: actividad, propósito, origen de fondos, estructura y perfil económico, perfil transaccional esperado, riesgo, diligencia y PEP de la empresa. Se prepara y revisa por `/compliance/kyb/:id/profile`, sin la licencia del módulo de cuentas. Lo revisa otra persona. |
| Riesgo | El mismo circuito C2, con la matriz `K3-KYB-RISK-MATRIX`, esquema `compliance-kyb-risk-v1`. La institución define de 1 a 12 factores con sus nombres, opciones, puntos y bandas: no hay ponderaciones del sistema. La matriz la aprueba otra persona. Para empresas, la evidencia sale del expediente societario. Si hay una persona PEP en la estructura, solo admite una banda reforzada (`COMPLIANCE_RISK_PEP_ENHANCED`). |
| Screening | El motor C3 verifica la empresa y cada contraparte de su estructura: representantes, socios, beneficiarios, gerencia y entidades intermedias. Ver abajo. |
| PEP | `POST /compliance/screening/pep` admite `relatedPersonId`. La observación queda con su fuente, motivo, autor y revisión de alta gerencia (C3). `client_company_has_pep_207` toma la última observación de cada persona natural vigente en la estructura. |
| Seguimiento | Ver la tabla de avisos. |
| AML | Ver abajo. |
| Interfaz | **Cumplimiento → KYB de empresas** (`/cumplimiento/kyb`): bandeja y expediente. **Cliente 360°**, pestaña Expediente societario: resumen autorizado de avisos y enlace. El screening muestra la persona relacionada y su empresa. La pestaña Estructura reconoce clientes de otra sucursal. La de Beneficiarios permite declarar la empresa sin capital. |

**Screening.**
- Se usa el mismo cálculo, las mismas fuentes y la misma revisión independiente.
- La persona o entidad no cliente queda anclada al expediente de la empresa (`client_id` = empresa, con
  `related_person_id` o `related_entity_id`), así se reutilizan RLS, alcance, revisión y bitácora de C3.
- Un cliente contraparte se verifica en su propio expediente.
- La base exige un cliente empresa y una relación vigente (`COMPLIANCE_SCREENING_SUBJECT_INVALID`).
- Un lote admite hasta 25 sujetos y es idempotente por `requestId`.
- La cobertura se informa tal cual: una fuente pendiente deja la verificación incompleta.

**Avisos de seguimiento.** `GET /compliance/kyb/:id` devuelve avisos calculados al leer; no se guardan:

| Ámbito | Avisos |
| --- | --- |
| Perfil | Falta, pendiente, devuelto o revisión vencida. |
| Riesgo | Falta, pendiente o revisión vencida; el perfil cambió después de la evaluación. |
| Beneficiarios | Sin determinación aprobada; la estructura cambió desde la determinación (`BENEFICIAL_OWNER_STALE`); estructura con bloqueos. |
| Poderes y registro | Poderes vencidos o por vencer (30 días); registro mercantil vencido. |
| Screening y PEP | Sujetos sin verificar; coincidencias por revisar; PEP en la estructura; evaluación no reforzada con PEP. |

**AML.**
- Monitoreo (C4), investigaciones (C5) y reportes (C6) ya trabajan por cliente. Una empresa es un cliente, y sus
  verificaciones de contrapartes quedan en su expediente.
- La revisión de una coincidencia con «Remitir a investigación» alimenta la bandeja de C5 como cualquier otra.
- No se añadieron reglas, tipologías ni umbrales.

## Datos (migración 207 `business_client_kyb`)

- `client_beneficial_owner_determinations.no_share_capital_declared` (por defecto `false`).
- `compliance_screening_checks`:
  - nuevas columnas `related_person_id` y `related_entity_id`, con claves foráneas a K2;
  - a lo sumo un sujeto; un sujeto relacionado no lleva política C3;
  - unicidad de solicitud por sujeto.
- `compliance_screening_pep`: `related_person_id`; una persona relacionada no lleva documento del cliente.
- Funciones:
  - `compliance_kyb_risk_result_207` y `compliance_matrix_score_207`: el mismo cálculo de 198, con factores
    configurables;
  - `client_company_has_pep_207`.
- Guardas reemplazadas (`CREATE OR REPLACE`), con el camino de persona sin cambios:
  - aprobación de matriz;
  - evaluación y revisión de riesgo;
  - actor de screening.
- El verify de 207 comprueba que siguen los tres bloqueos financieros de 201 y que ninguna política incumple 135.

## Permisos

No hay permisos nuevos:

| Acción | Permisos |
| --- | --- |
| Consultar el expediente KYB | `clients.compliance.view` |
| Preparar el perfil | `clients.compliance.edit` |
| Revisar el perfil | `clients.compliance.review` |
| Screening | `compliance.screening.view` y `compliance.screening.run` |
| PEP | `compliance.pep.manage`; aprobación con la política C3 de alta gerencia |

Condiciones comunes:
- Se aplican el alcance de cartera y sucursal del cliente, la segregación (quien prepara no revisa, también el
  propietario) y la declaración de conflictos (161).
- La base impide verificar un cliente contraparte de una sucursal que el usuario no tiene asignada
  (`COMPLIANCE_RISK_ACTOR_FORBIDDEN`).

## Pruebas (bases desechables, datos sintéticos)

| Prueba | Resultado |
| --- | --- |
| `backend/test/postgres-business-client-kyb.test.ts` (8) | 8/8 |
| `beneficial-ownership.test.ts` (14), con participación sin identificar y sin capital | 14/14 |
| Focal sobre v207: K3, K2, K1, C1, C2, C3 y C4 | 66/66 |
| C5, C6 y C7 con sus runners de rol runtime sobre 205–207 | 8/8, 10/10 y 6/6 |
| Baseline v207 desde la historia completa | PASS |
| Rutas de actualización 198, 200, 203, 204 y 207 → 207, con datos, RLS y rol runtime | PASS, con los negativos del catálogo |
| Instalación limpia, base vacía, historia 1 y 2 → 207, matriz de migraciones | PASS |
| Backend unitario | 1220 PASS / 2 FAIL ajenos a K3 |
| Frontend `verify`, build de desarrollo y unitarias de clientes y cumplimiento | PASS; 103/103 |
| E2E `e2e/business-structure/kyb.e2e.ts` | Chromium escritorio, tableta y móvil 3/3; WebKit móvil 1/1 |
| Admin: `CFG_MAIN_SCHEMA=207 admin-settings-connections.test.sh` | 38/38 |

**Prueba focal de K3.** Cubre:
- identidad entre sucursales sin fuga;
- participación sin identificar y cadena indirecta exacta;
- perfil KYB sin licencia de cuentas;
- screening de la estructura, idempotente, con la guarda de la base;
- PEP de un representante y matriz KYB reforzada con evidencia;
- cambio de propiedad que deja la determinación desactualizada;
- aislamiento, bandeja y bloqueo financiero.

**Pendientes registrados al cerrar K3.** Su resolución posterior está en [Consolidación C8](../compliance/COMPLIANCE_C8_CONSOLIDATION.md).
- Los dos fallos del backend unitario: el catálogo de códigos C5–C7 y la consulta de `program.service.ts` (C7). Ya
  fallaban antes.
- `verify-readonly.test.sh` falla porque 198, 199, 200 y 202 no declaran `verify-mode`. Son verificadores
  históricos inmutables.
- K2 y K3 se ejecutan por separado: la empresa de prueba gratuita admite un solo cliente.
- Se reservan para C8 la suite PostgreSQL completa y las rutas de compatibilidad restantes, que quedan compuestas
  por el tramo 204 → 207.

## Compatibilidad

**Admin**:
- `PRINCIPAL_SCHEMAS` admite 184–207 y rechaza 208.
- El puente sigue sin acceso a las tablas de K2 ni a las columnas nuevas.
- Una concesión de columna accidental sobre las tablas K2 impide la activación y el aprovisionamiento la retira.

**Mobile**: solo hay rutas nuevas; `/clients` no cambia.

**Financial Core y Billing**: sin cambios.

## Limitaciones

- **Fuentes de Screening**: la cobertura depende de las fuentes configuradas. ONU y UE siguen pendientes de
  licencia (C3). Ninguna verificación se presenta como completa con fuentes pendientes.
- **Sin editor visual de la matriz KYB**: se crea como política con código `K3-KYB-RISK-MATRIX` y contenido JSON.
  El editor visual de C2 sigue siendo solo para personas.
- **Sin requisitos ni ponderaciones del sistema**: documentos exigidos, factores, puntos, bandas y plazos los define
  la institución.
- **Perfil KYB**: reutiliza los campos de persona (origen de fondos y monto mensual con sus mismas opciones) y los
  rótulos se adaptan a empresa. Un modelo transaccional propio de empresa requeriría otra migración.
- **Avisos**: se calculan al leer. No hay notificaciones ni tareas automáticas por vencimientos.
- **Conflictos de interés (161) de socios y representantes que sean usuarios**: se aplican a clientes, no a
  personas relacionadas no clientes.

## Siguiente: K4

Habilitar préstamos a empresas con:
- `representationFor()` en el momento del acto;
- una determinación vigente;
- la evaluación de riesgo KYB.

Necesita autorización específica del Financial Core.
