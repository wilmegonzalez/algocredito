# Cuentas — institución operadora separada de la identidad de facturación (176)

> Corte histórico. La decisión posterior de una operadora única por tenant sustituye
> el bloqueo general y la propuesta multiinstitución de este documento. Condiciones,
> límites y evidencia actuales: [SINGLE_FINANCIAL_OPERATOR.md](SINGLE_FINANCIAL_OPERATOR.md).
> Las evidencias inferiores siguen describiendo exclusivamente su ejecución original.

> Upgrade persistente local posterior autorizado y completado: estado actual en
> PROJECT_STATE e [informe local176](../../../deployment/reports/local-schema176-applied-2026-10-25.md).
> El bloqueo funcional representado descrito a continuación sigue vigente.

> Cierre posterior: se recibió autorización puntual para adaptar el emisor. El análisis
> mostró que no basta cambiar documentos: Caja/Mayor y pagos desde cuentas no distinguen
> la entidad responsable de fondos/obligaciones. La implementación financiera se detuvo
> por el límite expreso de no rediseñar libros ni cambiar obligaciones. Habilitación
> representada NO-GO; [diagnóstico, evidencia y autorización adicional delimitada](CUSTOMER_ACCOUNTS_OPERATOR_ISSUER_COHERENCE.md).

Corte local: 2026-10-25. Autorización expresa del propietario: «AUTORIZO implementar la
separación entre la identidad del suscriptor que paga AlgoCrédito y la identidad jurídica de
la institución que ofrece cuentas de ahorro». Trabajo exclusivamente local: sin Billing,
AlgoBack, producción, PostgreSQL persistente, commit, push, tag ni deploy. La versión del
producto no cambia.

## 1. Problema y alcance

Hasta 175 la habilitación de cuentas (3D) solo reconocía una identidad: la de
`organizations` (`entity_type`, `tax_id_type`, `tax_id`, `legal_name`), que es también la
identidad del suscriptor ante la facturación. Esa identidad queda bloqueada en cuanto la
empresa se vincula con AlgoBack, de modo que un suscriptor persona física, o una empresa
que administra a otra institución, no podía declarar la institución jurídica que realmente
ofrece las cuentas.

176 separa ambas identidades:

| Identidad | Fuente | Quién la cambia |
| --- | --- | --- |
| Suscriptor que paga | `organizations` (sin cambios) | Facturación; bloqueada según la regla existente |
| Institución operadora | La propia empresa (DIRECT) o una institución representada aprobada (REPRESENTED) | El propietario la registra; la plataforma la revisa |

Una empresa con RNC válido que opera directamente conserva el camino de siempre: no
registra nada y su institución efectiva es ella misma.

## 2. Identidad usada hoy por documentos, Caja y contabilidad

Revisado antes de implementar, como exigió la autorización:

| Elemento | Identidad que utiliza | Archivo |
| --- | --- | --- |
| Comprobantes MOV de depósito, retiro, transferencia, pago de préstamo, intereses | `organizations.legal_name`/`tax_id` | `account-deposit.service.ts`, `account-withdrawal.service.ts`, `account-transfer.service.ts`, `account-loan-payment.service.ts`, `account-interest.service.ts`, `account-operation.service.ts` |
| Estados de cuenta EDC (snapshot y PDF) | `organizations.legal_name`/`tax_id` | `account-statement.service.ts`, `account-statement-pdf.ts` |
| Caja y contabilidad (pasivo de depósitos, asientos) | Un solo libro por empresa, sin dimensión de entidad jurídica | Financial Core |
| Contratos de préstamo | `organizations.legal_name` | Préstamos (fuera de Cuentas) |
| Perfil tributario | Capa fiscal propia | Fiscal |
| Autorizaciones firmadas 161 | Identidad legal de `organizations` en el documento firmado | `regulatory-import.repository.ts` |

Los servicios de comprobantes y estados de cuenta están en el Financial Core protegido.
Emitirlos a nombre de una institución representada cambiaría la entidad jurídica a la que
quedan atribuidos fondos y documentos. Conforme a la autorización («Si se requiere
modificar Financial Core … detener esa modificación y solicitar autorización específica»),
**esa modificación no se hizo**. En su lugar:

- con una institución representada aprobada, confirmar la habilitación de Ahorro a la vista
  responde 409 `ACCOUNT_INSTITUTION_DOCUMENT_ISSUER_PENDING`;
- se pueden preparar y guardar borradores (quedan a nombre de la institución representada)
  y suspender;
- ningún fondo, saldo, préstamo ni obligación se traslada entre entidades.

La guarda SQL ya admite la declaración representada en base desechable. Esto no certifica
atribución de fondos, custodia o liquidación jurídica. El supuesto inicial de que bastaba
adaptar el emisor fue descartado por el diagnóstico posterior enlazado arriba; el bloqueo
de la API debe conservarse hasta resolver esa coherencia.

## 3. Migración 176

`algocredito_upgrade_176_account_operating_institution.sql`, con preflight y verify.
Requiere ventana de mantenimiento. No modifica migraciones anteriores.

- `account_enablement_documents.kind` admite `REPRESENTATION` (poder, acta o nombramiento).
- `account_institution_links`: institución representada (razón social, RNC, cargo del
  representante), documentos y su snapshot, términos `INSTITUTION-176-1`, confirmación del
  propietario, estado `PENDING_REVIEW | APPROVED | REJECTED | WITHDRAWN | REVOKED`,
  revisor de plataforma, motivos, versión e idempotencia. Una sola vinculación viva
  (`PENDING_REVIEW` o `APPROVED`) por empresa (índice único parcial).
- `account_institution_link_events`: historia de solo añadir escrita por la base.
- FORCE RLS con políticas InitPlan en ambas tablas.
- `account_type_declarations` registra `institution_source` (`DIRECT` por defecto para
  las declaraciones existentes) e `institution_link_id`.
- `account_effective_institution_176(tenant)`: la vinculación aprobada o, si no hay, la
  propia empresa apta (persona jurídica, RNC válido, razón social).
- Guarda de vinculación (`account_institution_link_guard_176`): solo el propietario
  solicita; RNC con dígito verificador; no puede ser el RNC de la propia empresa directa;
  documentos íntegros con al menos uno de representación; identidad y evidencia inmutables;
  solo transiciones válidas y con motivo; aprobar o rechazar exige un revisor de plataforma
  que no sea quien solicitó ni miembro de la empresa (`ACCOUNT_INSTITUTION_SELF_REVIEW`);
  sin DELETE.
- `account_declaration_guard_174` (redefinida): la declaración usa la institución efectiva;
  la suspensión sigue siendo posible a nombre de la institución de la declaración vigente
  aunque la vinculación se haya revocado.
- `account_class_authorized_161` (redefinida): una declaración solo autoriza mientras su
  institución siga siendo la efectiva. Revocar la vinculación detiene nuevas operaciones;
  la devolución legítima de fondos de 174 (`account_return_allowed_174`) no cambia.
- Runtime: sin DELETE/TRUNCATE en vinculaciones, sin UPDATE/DELETE/TRUNCATE en su historia.

## 4. Procedimiento de vinculación y revisión

1. El propietario abre Configuración → Configuración de cuentas → Habilitación →
   «Institución que ofrece las cuentas» y elige «Registrar institución que represento».
2. Indica razón social, RNC y su cargo; adjunta el documento de representación (poder
   notarial, acta de asamblea o consejo, o nombramiento) mediante el almacenamiento seguro
   existente; lee la declaración, la confirma y reautentica con contraseña y MFA.
   `POST /accounts/enablement/institution` (idempotente por clave y huella).
3. La solicitud queda «En revisión». No crea una institución operadora ni habilita nada.
   El RNC tecleado no se considera prueba.
4. Una persona de la plataforma revisa por la API interna firmada (M2M, actor identificado):
   - `GET /internal/platform/tenants/:tenantId/account-institution-links` (datos y evidencia);
   - `GET …/account-institution-links/documents/:documentId` (documento, con su SHA-256);
   - `POST …/account-institution-links/:linkId/decision` con
     `{decision: APPROVE | REJECT | REVOKE, expectedVersion, reason}`.
   El revisor no puede ser quien solicitó ni un miembro de la empresa.
5. Aprobada, la institución representada pasa a ser la efectiva. **Aprobar no habilita
   Ahorro a la vista**: sigue haciendo falta la declaración responsable de 3D, que hoy queda
   bloqueada por el emisor de documentos (sección 2).
6. El propietario puede retirar una solicitud en revisión
   (`POST /accounts/enablement/institution/:linkId/retract`) o desvincular una aprobada
   (`…/revoke`); la plataforma también puede revocarla. La historia se conserva y una
   solicitud rechazada o retirada permite registrar otra.

No existe consola de plataforma para esta revisión: se utiliza la API interna firmada,
como en las autorizaciones regulatorias de 161.

## 5. Compatibilidad

- Facturación y AlgoBack sin cambios: `organizations`, sus bloqueos y los contratos
  externos no se tocan. La pantalla muestra quién paga la suscripción como dato de
  solo lectura y nunca sugiere editarlo.
- Declaraciones existentes: `institution_source='DIRECT'`; mientras la empresa siga siendo
  apta su habilitación vigente no cambia.
- Autorizaciones firmadas de 161, prohibiciones de plataforma, vigencias, suspensiones,
  restricciones fiscales, productos reservados, cupo y controles financieros intactos.
- Overview: `institution` conserva sus campos y añade `billing` y `operator`;
  `institutionLinks` es nuevo. La huella de identidad pasa a cubrir la institución
  efectiva. El estado `INSTITUTION_CHANGED` indica una habilitación cuya institución ya no
  es la efectiva.
- `EXPECTED_SCHEMA_VERSION` 176; baseline v176 reconstruido desde la historia canónica.

## 6. Seguridad y pruebas

`backend/test/postgres-account-institution-links.test.ts` (11 + raíz, runtime no dueño):
persona suscriptora sin institución, RNC inválido, documento faltante, no propietario,
confirmación y MFA, idempotencia y conflicto, una sola vinculación viva, autoaprobación por
el propietario o por otro miembro (servicio y SQL directo), identidad inmutable, sin DELETE,
versión desactualizada, otra empresa, rechazo con historia, retiro, aprobación, identidad de
facturación intacta, aprobación que no habilita, bloqueo del emisor, borrador a nombre de la
institución, guarda SQL que acepta la declaración representada, revocación que detiene la
habilitación, suspensión posterior, empresa directa sin cambios, FORCE RLS e historia de solo
añadir. `account-enablement-identity.test.ts` cubre reglas y esquema; los specs del componente
cubren registro, revisión, rechazo y bloqueo de la confirmación; la E2E de identidad recorre el
formulario. `upgrade-175-176-account-operating-institution.test.sh` prueba el migrador oficial,
datos anteriores idénticos, repetición y privilegios. Resultados en
[TESTING](../../../docs/TESTING.md).

Límite conocido: como en otras revisiones de plataforma, la identidad del revisor la acredita
la firma de la API interna; un rol de base con UPDATE sobre la tabla podría escribir un UUID
ajeno a la empresa. La guarda impide que sea el solicitante o un miembro.

## 7. Pendientes

- **Coherencia institucional financiera**: la autorización para emisor ya se recibió, pero
  su implementación se detuvo al requerir cambios de atribución/custodia/liquidación fuera
  del límite permitido. No habilitar Ahorro a la vista representada cambiando solo el
  encabezado. Ver propuesta delimitada en el diagnóstico posterior.
- Definir con asesoría si contabilidad, perfil tributario y contratos de préstamo deben
  reflejar la institución representada; hoy siguen la identidad de la empresa.
- Consola de revisión para la plataforma (hoy, API interna firmada).
- Upgrade persistente local: aplicado posteriormente según el informe superior. Producción: no aplicada.
