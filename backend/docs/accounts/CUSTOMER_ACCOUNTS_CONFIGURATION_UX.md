# Configuración autorizada de Cuentas — experiencia y diagnóstico administrativo

> Actualización contractual3D: [habilitación institucional por declaración OWNER](CUSTOMER_ACCOUNTS_OWNER_ENABLEMENT_PHASE_3D.md)
> complementa el origen firmado anterior sin cambiar claves ni sobres. Este documento
> conserva su corte histórico. La admisión fiscal y la excepción expresamente
> autorizada de devolución de fondos existentes se describen en el contrato3D;
> no cambian fórmulas, asientos ni controles restantes. Estado actual: PROJECT_STATE.

Corte: 2026-10-24. Alcance autorizado: presentación, ayudas y comprobaciones de
permisos en frontend; diagnóstico del procedimiento regulatorio existente.
Estado/versiones globales: [PROJECT_STATE](../../../docs/PROJECT_STATE.md).
Trabajo previo de 3B/3C/3C.1 y sidebar preservado. Sin migraciones, contratos API
nuevos, cambios de Financial Core, Billing, AlgoBack, firmas, claves o PostgreSQL
persistente. Sin commit, push, tag ni deploy.

El backend local preexistente se observó escuchando en127.0.0.1:3000, cwd backend;
no se inició, detuvo ni reconfiguró. La pausa del informe3C.1 es histórica y no
se presume vigente. No se revalidó readiness ni se consultó la base persistente.

## Implementado y probado

- «Habilitación» se llama **Productos y permisos de operación**. Se conservan
  códigos de producto/clase, familia y numeración en los contratos; la vista
  habitual muestra nombres y explicaciones, sin códigos internos ni clave de firma.
- `isAvailable=false` se presenta **No disponible**: esta versión no permite operar
  ese producto. No se promete habilitarlo mediante compra, permiso o autorización.
  `authorized=false` exige una autorización vigente y revisión independiente;
  las restricciones de suscripción se muestran aparte cuando también aplican.
  `canConfigure=true` orienta a Productos y al permiso de gestión correspondiente.
  Ningún texto concede permisos ni deriva disponibilidad del rol OWNER.
- Autorizaciones: organismo/referencia/fecha legibles, documento verificado o
  pendiente de revisión, vigencia decidida por backend. Una firma verificada no
  equivale a vigencia; se aclaran vencimiento, suspensión y revocación. Los
  registros históricos sin validación no habilitan. Clases que no la requieren
  muestran **No requerida**, sin presentar una licencia ficticia.
- Se explica quién prepara documentación, quién revisa y quién registra el
  documento. No se ofrece botón de solicitud/emisión/importación inexistente.
- **Personalización de nombres** conserva las ocho claves existentes:
  cliente, cuenta, titular y persona autorizada, cada una singular/plural.
  Cuatro grupos, ejemplos, límite40 y fallback predeterminado; entradas deshabilitadas
  sin `organization.manage`. `saveTerms()` también comprueba el permiso.
- Débitos automáticos conserva exactamente campos, valores y payload existentes.
  Agrupa horario, reintentos/alertas y alcance/aprobación. Explica zona horaria,
  límites, sábados/domingos sin feriados, fecha programada para recuperar pendientes,
  exclusión de cuotas anteriores, consentimiento y revisión independiente. No
  se cambian importes, calendario del motor, intentos ni reglas de cobro.
  `save()` también impide enviar sin `accounts.autodebit.configure`.
- Se retira el mensaje obsoleto que presentaba Cuentas como módulo comercial
  todavía pendiente; el código de compatibilidad `PROVIDER_CONTRACT_PENDING`
  conserva fallo cerrado con orientación a revisar sincronización.
- Tokens existentes para claro/oscuro, etiquetas asociadas, fieldsets/legends,
  grupos en dos columnas y una columna móvil, sin desbordamiento horizontal.

## Diagnóstico separado: autorización regulatoria

### Existe en el repositorio

1. `backend/src/modules/accounts/regulatory-authorization.ts` verifica envoltura,
   confianza, integridad y vigencia; no emite ni firma.
2. `backend/src/operations/regulatory-authorization.cli.ts` proporciona
   `installation-id`, `request`, `verify`, `import`. `request` exporta identidad de
   instalación/empresa/clase, no adjunta evidencia ni registra un expediente de
   revisión. Las órdenes con base necesitan `REGULATORY_DATABASE_URL`, separada
   del runtime; importar exige operador y `--execute`. No ejecutadas aquí.
3. Cloud: `POST /internal/platform/tenants/:tenantId/account-authorizations`
   recibe una envoltura **ya firmada**. Es importación, no emisión ni revisión.
   El middleware M2M rechaza Authorization/Cookie/DPoP de usuarios, identifica
   actor externo, protege replay e idempotencia. El repositorio importador usa
   la identidad regulatoria separada y el contrato existente de PostgreSQL.
4. Persistencia/auditoría y verificación de empresa, instalación, identidad legal,
   secuencia y vigencia existentes se conservan sin cambios.
5. El almacén de confianza productivo real es `RELEASE_TRUST_STORE` en
   `backend/src/modules/accounts/regulatory-trust.ts`; actualmente tiene **cero
   claves públicas**. No existe el archivo `deployment/trust/regulatory-authority-keys.json`
   citado por partes históricas del diseño. La sección11 del documento1.5
   describe el mecanismo implementado y prevalece sobre su propuesta inicial.
   La sustitución de confianza de desarrollo/test no es habilitación productiva.

### Qué puede hacer cada identidad

| Actor | Acciones reales y límites |
| --- | --- |
| Propietario/administrador de empresa | Consultar estado con accounts.view, gestionar productos con accounts.products.manage, nombres con organization.manage y cobros con accounts.autodebit.configure. Reúne evidencia por un canal administrativo acordado. No firma ni importa por su sesión web y no se autoautoriza. |
| Supervisor/empleado | Consulta o gestiona únicamente según permisos otorgados; no se elevan permisos por esta mejora de UX. |
| Administrador independiente de plataforma | Debe verificar evidencia legal e identidad; la emisión/gestión de su clave privada pertenece a un plano de control externo que este repositorio no implementa ni demuestra operativo. Usa la importación M2M solo con el documento válido y el contexto técnico autorizado. |
| Administrador técnico de instalación propia | Puede exportar solicitud/verificar/importar con la identidad técnica regulatoria, no emitir. Poseer acceso al SO/DB no convierte a esa persona en autoridad legal ni demuestra independencia del revisor. |

### Vacío funcional confirmado

No existe en este flujo de producto un expediente completo para que OWNER envíe
la solicitud y evidencias, siga correcciones, reciba decisiones y acceda a una
revisión independiente de plataforma. El CLI genera un archivo, y el endpoint
interno recibe un resultado firmado: **ninguno implementa todo ese procedimiento**.
La independencia de quien verifica y emite fuera del repositorio no puede darse
por probada por el simple actorId M2M. Tampoco se verificó un servicio firmador
externo. El release carece hoy de confianza pública productiva publicada, por lo
que falla cerrado para clases reguladas. No se añadieron claves de prueba fuera
de los fixtures desechables canónicos.

### Propuesto, no implementado ni autorizado para emitir

1. Expediente por institución/producto con identidad y evidencia, canal seguro,
   privacidad/retención y responsable; permisos separados de presentar y revisar.
2. Bandeja de plataforma con revisión independiente verificable, devolución para
   corrección, rechazo motivado y trazabilidad. OWNER no puede decidir su caso.
3. Tras validación real del permiso legal por personal competente, emisión en
   sistema separado con custodia de clave, revisión de alcance/vigencia y doble
   control definidos. No atribuir a AlgoCrédito facultad de otorgar licencias legales.
4. Publicación controlada de confianza pública en release y entrega/importación
   del documento usando los contratos existentes, con seguimiento de renovación,
   suspensión/revocación y auditoría. No exponer credenciales técnicas al tenant.
5. Pruebas de independencia, identidades, evidencia, expiración, aislamiento,
   firma inválida, reimportación y revocación antes de habilitar el flujo.

Requiere autorización específica para implementar solicitud/revisión/emisión y
aprobar su gobierno operativo. Este cambio de interfaz no habilita legalmente
productos regulados ni resuelve los bloqueos productivos de 3C/3C.1.

## Validación ejecutada

| Validación | Resultado |
| --- | --- |
| RED UI antes del cambio |23 PASS /3 FAIL: tecnicismos/estados, orientación y parejas/permisos |
| Frontend verify:full final |1485 PASS /0 FAIL; tipos aplicación/spec, entitlements, arquitectura y build producción PASS |
| Permisos backend/autorizaciones focales |25 PASS /0 FAIL /0 SKIP; HTTP403 consulta no concede escritura; M2M no acepta sesión web; firmas/CLI intactos |
| Chromium |3 PASS: escritorio1440, tablet768, móvil390; ambos temas |
| WebKit |1 PASS: móvil390, ambos temas |
| PostgreSQL de soporte del harness |10 PASS por ejecución, solo clúster desechable/runtime no dueño; no certifica nuevamente toda la suite financiera |
| git diff --check |PASS |
| PostgreSQL completo / Financial E2E monetario |NOT RUN en esta tarea de presentación; sin cambios financieros/SQL |
| Backend completo |NOT RUN; focal25 ejecutado |
| Revisión/importación regulatoria productiva |NOT RUN; no autorizada, faltan proceso y confianza publicada |

La primera repetición focal dio42 PASS/2 FAIL por observar ngModel antes de su
estabilización en los nuevos assertions de disabled. Se esperó `whenStable()`
sin relajar el permiso ni las aserciones; verify:full final es GREEN.
Advertencias del build: optional chain en my-integrity.component.html y presupuesto
SCSS de Suscripción13.67kB/12kB, fuera de los archivos modificados de esta tarea.
No se modificó Empleados; no falló employee-form-dialog en esta ejecución completa.

### Reproducción segura

```bash
cd frontend
npm run verify:full
cd ../backend
DOTENV_CONFIG_PATH=/dev/null DATABASE_URL=postgresql://build@127.0.0.1:1/build JWT_SECRET=local-config-review-no-production-secret-0001 node --import tsx --test test/accounts-configuration-permissions.test.ts test/customer-accounts.test.ts test/regulatory-authorization.test.ts test/internal-platform-auth.test.ts
cd ..
PATH="/Library/PostgreSQL/17/bin:/opt/homebrew/bin:$PATH" /opt/homebrew/bin/bash deployment/tests/accounts-configuration-ui-local.test.sh
UI_E2E_BROWSER=webkit PATH="/Library/PostgreSQL/17/bin:/opt/homebrew/bin:$PATH" /opt/homebrew/bin/bash deployment/tests/accounts-configuration-ui-local.test.sh
```

Node24/dependencias y navegadores existentes, sin instalaciones nuevas. Los scripts
no cargan .env ni acceden a la base persistente. Solo lectura de las pantallas y
edición sin enviar formularios en E2E; ninguna operación monetaria ni autorización
nueva mediante los controles de la interfaz.

## Archivos de este alcance

- Frontend: accounts.page.ts/html/scss, accounts.labels.ts;
  autodebit-admin.component.ts/html/scss; accounts.spec.ts,
  accounts-security.spec.ts y account-autodebit.spec.ts.
- Pruebas: backend/test/accounts-configuration-permissions.test.ts;
  frontend/e2e/accounts-configuration/configuration.e2e.ts;
  frontend/playwright.accounts-configuration.config.ts;
  deployment/tests/accounts-configuration-ui-local.test.sh.
- Documentación: este contrato, referencia del documento1.5, PROJECT_STATE y TESTING.

**GO técnico local de UX. No constituye autorización regulatoria ni GO productivo.**
Siguiente paso fuera de alcance: aprobar el proceso administrativo y su modelo de
independencia/custodia antes de implementar emisión o habilitar ahorro real.

### Evidencia local y huellas

Logs privados en `/tmp/algocredito-config-ux` (temporales; repetir con los comandos anteriores si se eliminan). Capturas en su subcarpeta `screens`.

- red.log: `cea32578b1940b5ab689c6702bcfdfe8ec3ab7a0972ff2f49be52850ae0aca07`
- frontend-full.log: `400d64e02bbf1275e00c5a7094066df799c596c368d07d0c146933cba430cdb2`
- permissions.log: `9b35f17dfcc11d84990a49a2b1ac183ae13137bc66d45bc473fef39ce5a0ce12`
- chromium.log: `b12b201b16a0da10a26a01c55858679655e867c335ca968f784d55df300bb889`
- webkit.log: `7baf7eb4b091e57b4873bc5ae016ec281bdf36d977bb2106097e3f212488e2c3`
