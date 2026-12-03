# AlgoCrédito Compliance — C1: Fundamentos

**Fecha:** 2026-11-25.
**Dictamen:** GO técnico local de C1 con esquema 197 y Admin004. La activación productiva queda fuera de este dictamen.
**Migración:** 197 (`compliance_foundation`).

Diseño de referencia: [arquitectura de la fase 1](COMPLIANCE_PHASE1_ARCHITECTURE.md).

**Qué no cambia:**
- No toca préstamos, pagos, Caja, contabilidad, Billing ni el KYC existente.
- No hay screening, monitoreo, casos ni reportes regulatorios: son fases posteriores.
- Sin commit, push, build productivo ni despliegue.

## Capacidades implementadas

### Módulo y navegación

- **Pantalla:** `/cumplimiento`, en el menú lateral de Administración. Usa el sistema visual actual: pestañas
  `workspace-navigation`, tarjetas `surface`, `app-status-badge` y el diálogo de confirmación con motivo.
- **Pestañas:** Resumen, Perfil regulatorio, Oficial de cumplimiento, Políticas, Conservación y Área confidencial.
  Cada pestaña se refleja en `?seccion=`.
- **KYC sin duplicar:** el resumen reutiliza la consulta de la bandeja KYC (`complianceReviewQueue`), con su mismo
  alcance, para mostrar los perfiles pendientes, y enlaza a `/clientes/cumplimiento`. El perfil de cliente (160),
  su revisión independiente y sus permisos `clients.compliance.*` no cambian.
- **Sin dependencia del plan comercial:** las rutas no pasan por la puerta de módulos opcionales. El E2E corre en el
  plan más bajo (ESSENTIAL, sin módulos opcionales).

### Perfil regulatorio

- **Contenido:** jurisdicción (ISO-3166), tipo de institución, autoridad supervisora, condición (`OBLIGATED`,
  `NOT_OBLIGATED`, `UNDETERMINED`), fundamento, evidencias y vigencia desde/hasta.
- **Flujo:**
  - Las versiones son de solo añadir: una persona propone y otra decide.
  - Al aprobar una versión, la anterior pasa a sustituida.
  - Toda condición determinada exige al menos una evidencia antes de aprobarse, también en la base.
- **Catálogo de República Dominicana, publicado por la migración:**
  - cooperativa de ahorro y crédito: art. 32.6, IDECOOP;
  - entidad de intermediación financiera: art. 32.1, Superintendencia de Bancos;
  - casa de empeño (art. 33.g) y factoraje (art. 33.b): DGII.
- **Prestamista con fondos propios:** queda `NOT_LISTED` y pendiente de confirmación. No se presume obligada ni exenta.
- **Otros países:** admiten tipo y supervisor libres, sin activar obligaciones.
- **Obligaciones:** el catálogo cita sus artículos y cada obligación se presenta según el perfil aprobado:
  - sin perfil;
  - condición por determinar;
  - declarada no obligada;
  - no aplica al tipo;
  - pendiente de confirmar la norma;
  - aplica.

  Lo pendiente de confirmar (IDECOOP 001-17, instructivo UAF, auditoría externa) queda identificado y nunca se
  activa solo.

### Gobierno: oficial de cumplimiento

En **Oficial de cumplimiento**, cada propuesta muestra primero si se puede confirmar, si está en espera o si falta preparar un confirmante. En este último caso, quienes pueden editar roles tienen un acceso directo al catálogo. La elegibilidad depende de los permisos efectivos, el autor de la propuesta y la identidad de la persona designada. El respaldo queda visible junto a la decisión y los adjuntos se consultan y cargan en una sección desplegable.

Validación focal de esta presentación: `verify`, 6 pruebas frontend y 4 recorridos con datos desechables en Chromium y WebKit. Se verificó el aviso de falta de confirmante, el acceso a Roles, la sección de evidencias desplegable y la confirmación desde una cuenta independiente. No se cambiaron autorización, esquema ni contratos.

- **Designación:** titular o suplente, con respaldo (acta o resolución), vigencia y evidencias. Admite proponer,
  confirmar, rechazar (o declinar, si lo hace la persona designada), retirar, revocar (o renunciar, si lo hace la
  persona designada) y sustituir.
- **Confirmación:** quien propone necesita `compliance.officer.manage`; quien confirma,
  `compliance.officer.confirm` para propuestas ajenas. Desde 213, el permiso de propuesta también permite
  confirmar la propuesta propia cuando el designado es otra persona. PostgreSQL verifica la pertenencia y autoridad
  vigente del proponente en esa vía y el CHECK sigue excluyendo a la persona designada, incluido el Owner.
  El resumen conserva el indicador de confirmación independiente y añade otro que incluye la nueva vía.
- **Unicidad:** un titular y un suplente vigentes como máximo, y una propuesta pendiente por cargo. Al confirmar una
  sustitución, la designación anterior pasa a `REPLACED` en la misma transacción.
- **Fin del acceso:** el acceso confidencial termina al revocar, al vencer la vigencia o al desactivarse la membresía
  de la persona designada.
- **Empresa unipersonal:** la designación queda pendiente hasta que confirme otra persona con autorización.
  La institución debe verificar su identidad y su independencia. Una cuenta adicional de la misma persona
  no satisface esa condición aunque tenga otro identificador.
- **Señal de independencia:** si quien confirmó tenía menos de 30 días en la empresa, la designación lo muestra y la
  bitácora lo registra.

### Confirmación de designaciones de terceros (213)

El permiso `compliance.officer.manage` autoriza confirmar **la propia propuesta para otra persona**, incluso si el actor carece de `compliance.officer.confirm`. El segundo permiso sigue habilitando confirmaciones de propuestas ajenas. La decisión conserva motivo, actor y versión, con `confirmedOwnProposal` en la bitácora, y el bloqueo transaccional permite que una sola confirmación tenga efecto. PostgreSQL verifica la autoridad vigente del proponente en la vía nueva y mantiene la restricción que excluye a la persona designada. La regla se circunscribe a la designación del oficial.

La migración, preflight y verificador 213 son aditivos al historial. El baseline 213 se generó mediante reconstrucción y restauración verificadas, preservando los artefactos hasta 212. La evidencia focal nueva cubre los baselines 212 y 213, con controles de integridad, repetición, datos y RLS; la evidencia de orígenes anteriores corresponde a su tramo hacia 212. Admin004 continúa limitado a 212.

Resultado local: revisión de tipos y `frontend verify` aprobados; 7 pruebas de interfaz, 12 de Cumplimiento (contratos y PostgreSQL), 17 de integridad/política de migraciones y 4 E2E (Chromium escritorio/tableta/móvil y WebKit móvil). También pasaron el migrador para base vacía, la matriz histórica, la repetición oficial sobre 212 y 213 y los rechazos de integridad. No se modificaron bases persistentes, Admin ni los procesos de aprobación de perfiles, políticas o KYC.

### Barrera confidencial (para casos y ROS de C5/C6)

- **No depende de permisos.** Ningún permiso la concede, tampoco el comodín `*` del Owner. Solo la abre una
  designación vigente, confirmada por otra persona y con membresía activa
  (`compliance_confidential_actor_197`).
- **Backend:**
  - `assertConfidentialAccess` responde 403 `COMPLIANCE_CONFIDENTIAL_ACCESS_REQUIRED`;
  - registra el intento en una transacción propia, para que no se pierda con el rechazo.
- **PostgreSQL:**
  - `compliance_protect_confidential_table_197(regclass)` añade una política RESTRICTIVA sobre `app.compliance_actor`
    a cada tabla confidencial futura;
  - solo la ejecuta el migrador: el runtime y PUBLIC no tienen `EXECUTE`;
  - los eventos `confidential` de la bitácora usan la misma política.
- **AlgoCrédito Admin:** sin acceso a tablas, bitácora ni evidencias de Cumplimiento. [Compatibilidad y pruebas del puente](../../../algocredito-admin/docs/ADMIN_SCHEMA197_COMPATIBILITY.md).
- **Bitácora en dos cadenas:** una general y otra confidencial. Quien no es oficial ve la general completa y sin
  huecos que delaten actividad confidencial (Ley 155-17 art. 63).

### Políticas

- **Registro:** código, categoría, título, resumen, contenido (con SHA-256 generado), vigencia y fecha de revisión.
- **Versiones:** cada una nace en borrador. La prepara una persona y la aprueba o rechaza otra. Al aprobar, la
  versión anterior pasa a sustituida.
- **Revocación y retiro:** la revoca quien tiene permiso de aprobación; el borrador lo retira quien lo preparó.
- **Inmutabilidad:** el contenido no cambia después de creado, tampoco por SQL directo.

### Conservación

- **Bitácora propia:** `compliance_audit_events` es de solo añadir y encadena el hash de cada evento.
  - Es independiente de `audit_logs`, que se depura a los 24 meses. La purga `audit_purge_expired_147` no la toca.
  - Integridad: `compliance_audit_chain_break_197` devuelve la primera alteración y
    `compliance_audit_chain_gaps_197` cuenta las filas faltantes.
- **Catálogo de conservación:** 10 años para gobierno, evidencias y bitácora (Ley 155-17 art. 43).
- **Retención frente a operaciones ordinarias:** el rol de aplicación carece de `DELETE` y `TRUNCATE`.
  Los disparadores del esquema rechazan los borrados directos incluso para el dueño de las tablas mientras
  las guardas estén activas. El catálogo enuncia diez años. La implementación conserva los registros
  indefinidamente, sin purga C1 ni prueba de disponibilidad a diez años.
- **Límite comprobado:** un dueño con DDL puede cambiar o desactivar disparadores y un superusuario puede
  eludir RLS y las guardas ordinarias. En la prueba desechable, editar un evento sin recalcular produjo una
  rotura detectable. Eliminar el último evento dejó la cadena restante íntegra y sin huecos.
  Para evidenciar truncamiento final o una reescritura coherente se necesita conservar huellas fuera
  de la base, bajo otra custodia. La huella del archivo detecta alteración cuando se descarga, pero
  no impide que un operador con acceso al almacenamiento lo borre ni sustituye copias verificadas.
- **Evidencias:** reutilizan el almacenamiento privado existente (antivirus, SHA-256 y PDF sin contenido activo).
  La descarga vuelve a comprobar la huella y deja el evento en la bitácora.

## Permisos

La concesión de estos permisos en el catálogo está reservada al Propietario. Su acceso efectivo ya autoriza proponer y confirmar designaciones de terceros elegibles, sujeto a separación de funciones. La regla de delegación de roles se documenta en [Decisiones](../DECISIONS.md).

| Permiso | Uso |
| --- | --- |
| `compliance.view` | Consultar el programa (sin acceso confidencial) |
| `compliance.profile.manage` | Proponer y retirar el perfil regulatorio |
| `compliance.profile.approve` | Aprobar o rechazar el perfil, nunca el propio |
| `compliance.officer.manage` | Proponer, retirar y revocar designaciones |
| `compliance.officer.confirm` | Confirmar designaciones de otras personas |
| `compliance.policies.manage` | Preparar políticas y versiones |
| `compliance.policies.approve` | Aprobar, rechazar y revocar políticas, nunca las propias |

No existe un permiso de casos ni de ROS: ese acceso lo da solo la designación.

## Migración 197

- **Tablas:** `compliance_supervisors`, `compliance_institution_types`, `compliance_obligation_catalog`,
  `compliance_retention_rules` (catálogos globales), `compliance_regulatory_profiles`, `compliance_officer_designations`,
  `compliance_policies`, `compliance_policy_versions`, `compliance_evidence` y `compliance_audit_events`.
- **Seguridad de las tablas:**
  - todas las de empresa tienen RLS con `FORCE`, `tenant_isolation` y FK compuestas por empresa;
  - las guardas por tabla verifican transiciones, inmutabilidad y que la identidad que actúa coincida con
    `app.compliance_actor` (`COMPLIANCE_ACTOR_MISMATCH`).
- **Archivos:** `preflight_197` (exige 196), `verify_197`, `runtime-privileges.sql` (REVOKE nuevos), baseline v197
  reconstruido desde la historia, manifiesto y huellas, y catálogo de compatibilidad.
- **Cambios en el generador de baselines:** `build-clean-install-backup.sh` conserva los cuatro catálogos y falla si
  falta el de conservación. Sin ese cambio, el primer baseline salía con los catálogos vacíos; se detectó al probar.
- **Inmutabilidad:** la 197 queda inmutable desde esta validación. Cualquier ajuste va en una versión posterior.
- **Base local persistente:** no se aplicó.

## Evidencia de ejecución previa

| Suite | Resultado |
| --- | --- |
| PostgreSQL C1, rol runtime real (`postgres-compliance-foundation.test.ts`) | 9/9 |
| Unitarias de permisos y aplicabilidad (`compliance-foundation.test.ts`) | 2/2 |
| Backend `test:build` | 1193 PASS / 0 FAIL / 258 SKIP (raíces PostgreSQL, ejecutadas aparte) |
| Arquitectura backend | 5/5 |
| Frontend `verify` | PASS |
| Frontend completo | 1995/1995 |
| Specs de Cumplimiento | 8/8 |
| E2E Chromium (escritorio, tableta, móvil) | 3/3 |
| E2E WebKit móvil | 1/1 |
| Upgrade 196→197 (299 tablas anteriores idénticas, repetición, restauración, límites del runtime) | PASS |

## Cierre de validación

- PostgreSQL completo con P0 y Financial E2E, 1736 PASS, 0 FAIL, 10 omisiones condicionales.
  Las omisiones se ejecutaron aparte: Ahorros 36/36 y supervisión SoD 11/11 con 200.000 cobros sintéticos.
- PostgreSQL C1 con runtime restringido, 9/9. Incluye SoD, ausencia de confirmante elegible, aislamiento,
  retención y límites comprobados del dueño y del superusuario.
- Frontend `verify` y pruebas de C1 8/8. E2E Chromium 3/3 y WebKit 1/1. Se corrigió una carrera del arnés WebKit: la navegación de prueba abortaba
  peticiones de Inicio recién lanzadas. Ahora se espera su respuesta y se siguen comprobando los errores del navegador.
- Upgrade 196→197, repetición y restauración, con las 299 tablas previas intactas. Instalación limpia v197
  validada desde el artefacto sellado, sin datos operativos. Restauración adicional con datos sintéticos C1,
  conservando huellas de bitácora y conteos 1/2 para cuenta ordinaria/oficial, sin huecos ni roturas.
  El respaldo y la restauración oficiales pasaron con conexión del runtime real. El ensayo de base no cubre
  la recuperación de copias externas del almacenamiento de archivos.
- Matriz histórica y 56/56 baselines de origen distintos del catálogo probados hacia 197. Rutas y huellas
  inválidas rechazadas sin escrituras. Instalación desde base vacía y contrato de propiedad de la restauración aprobados. Operaciones sobre bases persistentes, despliegue y validación regulatoria quedan fuera de esta evidencia.
- Administración, PostgreSQL/HTTP/CLI197 31/31, PostgreSQL/HTTP/CLI196 29/29, restauración del par y seguridad
  documental 18/18. Regresiones Admin en Linux 65/65, incluido custodio Unix. No se concedió acceso a C1.
- En la batería PostgreSQL, C1 ahora utiliza el runtime restringido también cuando el arnés general arranca
  con el dueño de las tablas. El fallo de limpieza de 5.000 clientes sintéticos se reprodujo en 196 y 197.
  El ajuste se aplicó a la conexión de limpieza de ese test y verificó 7/7 en 197. Las consultas de
  aplicación conservaron sus tiempos de espera y sus aserciones.

[Comandos utilizados](../TESTING.md#compliance-c1--2026-11-25).

**Qué cubre la suite PostgreSQL C1:**
- autoaprobación del Owner;
- autoconfirmación de la persona designada y del Owner;
- `UPDATE` directo con identidad suplantada (`COMPLIANCE_ACTOR_MISMATCH`) y sin la tercera identidad (`CHECK`);
- comodín sin acceso confidencial;
- tabla confidencial sintética: Owner, otro rol, sin identidad, otra empresa y membresía desactivada;
- inserción confidencial rechazada;
- confirmaciones simultáneas (una gana) y propuestas simultáneas;
- escalamiento por roles (403);
- contenido de políticas inmutable;
- `DELETE` y `TRUNCATE` del runtime y del dueño;
- la purga de 24 meses no toca la bitácora de cumplimiento;
- cadena alterada detectada;
- evidencia alterada no entregada (409);
- aislamiento entre empresas y empresa unipersonal;
- renuncia que cierra el acceso.

**Defectos encontrados al probar y corregidos:**
- el baseline no conservaba los catálogos (FK de la bitácora fallaba);
- la columna generada `content_sha256` llegaba nula al disparador y bloqueaba las transiciones de políticas;
- la secuencia de la bitácora chocaba cuando un no oficial escribía tras un evento confidencial que no veía, lo que
  llevó a las dos cadenas;
- el resumen respondía 500 porque Express 5 no permite reasignar `req.query`.

Todo se corrigió antes de congelar la 197.

## Decisiones pendientes

1. **Prestamistas con fondos propios.** ¿Son sujetos obligados? Hace falta confirmación legal o una resolución del
   Comité Nacional. Hasta entonces, la condición la declara la institución.
2. **Textos oficiales:** IDECOOP 001-17, normativa sectorial de la Superintendencia de Bancos e instructivo de la UAF.
   El catálogo los marca como pendientes.
3. **Límite on-premises:** quien controla la base o las credenciales del runtime puede fijar `app.compliance_actor`.
   La barrera protege frente a los privilegios de la aplicación y frente a SQL sin esa identidad, no frente al
   administrador del servidor. Mitigaciones previstas: alerta de acceso y firma de integridad.
4. **Identidad del confirmante.** El sistema distingue identificadores de usuario. Una cuenta adicional de
   la misma persona no demuestra independencia. La antigüedad inferior a 30 días se registra como señal. Verificar la identidad del confirmante y su independencia corresponde a la institución. La validación
   externa solo se debe considerar si una autoridad formalmente reconocida puede asumir esa responsabilidad.
5. **Respuesta a incidentes.** La revocación vigente o la desactivación de la membresía corta futuras lecturas
   tras confirmar la transacción. La segunda opción también retira el acceso general y su reversión puede
   restaurar una designación aún vigente. Las lecturas ya entregadas o iniciadas con una instantánea anterior
   no se recuperan con esa medida. Se recomienda una suspensión de alcance exclusivamente confidencial,
   con actor autorizado, motivo, hora y auditoría transaccional. La recuperación exigiría una decisión
   independiente y una comprobación de vigencia. Debe aplicarse en backend y en PostgreSQL, con control de
   concurrencia, y sin revelar el contenido al operador que suspende. Falta definir la autoridad que puede
   ordenar el corte e investigar, el plazo de revisión y quién puede restaurar. C1 no incorpora esa política.
6. **Avisos.** Notificar los cambios de designación a todos los Owners y al suplente.
7. **Frontera comercial** entre los controles obligatorios (todos los planes) y las capacidades avanzadas
   (plan Empresarial).

## Preparación para C2 (debida diligencia ampliada)

- **Perfil aprobado:** C2 lo consume para decidir qué exigir (art. 37), mediante `obligationApplicability` y el
  catálogo.
- **Matriz de riesgo y revisiones periódicas:** usan el mismo patrón que perfiles y políticas (versiones de solo
  añadir, aprobación independiente y evidencias en `compliance_evidence`, ampliando `target_type` en una migración
  nueva). Se apoyan en `client_compliance_profiles.next_review_on`.
- **Aprobación de alta gerencia para PEP (Reg. art. 18):** puede pedir la confirmación del oficial vigente
  (`compliance_confidential_actor_197` u otra consulta de designación).
- **Tablas de casos y ROS (C5/C6):** su migración llamará a `compliance_protect_confidential_table_197` y escribirá
  eventos `confidential` en la bitácora.

## Cómo probar

```bash
SECURITY_TEST_FILES=test/postgres-compliance-foundation.test.ts bash deployment/tests/security-sweep-local.test.sh
bash deployment/tests/upgrade-196-197-compliance-foundation.test.sh
LOCAL_UI_DEVELOPMENT=1 COMPLIANCE_UI_E2E=1 LOCAL_UI_PLAYWRIGHT_CONFIG=playwright.compliance.config.ts bash deployment/tests/onboarding-local-e2e.test.sh
```

Para WebKit, añade `UI_E2E_BROWSER=webkit` al último comando.
