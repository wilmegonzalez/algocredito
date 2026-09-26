# Puesta en producción en República Dominicana (upgrade `064`)

AlgoCredito opera exclusivamente en República Dominicana en esta fase:
español, peso dominicano (RD$), formato `es-DO`, fecha operativa fijada por
el backend. La zona horaria no se muestra al usuario porque no hay decisión
que tomar: siempre es `America/Santo_Domingo`.

## Modalidades operativas

Una empresa elige su modalidad desde **Empresa y políticas → Modalidad
operativa**. Ninguna de las dos es un modo degradado de la otra.

### Operación sencilla (`cash_module_enabled = false`)

Para una empresa de uno o dos empleados. Funciona **sin** bóveda, oficial de
caja, cajero, fondo inicial, jornada, denominaciones, cuadre diario ni
secuencias de cajero. Los cobros se registran con **Pagos manuales**.

Con el módulo apagado:

- `cash_settings.require_session_for_non_privileged` se fuerza a falso, en la
  propia tabla (trigger `cash_settings_follow_module_064`) y también al
  leerla (`cash.repository.ts::settings`). Un pago manual nunca encuentra un
  "debes abrir una jornada".
- Abrir una jornada responde `409 CASH_MODULE_DISABLED`.
- Pagos, préstamos, recibos, auditoría, reportes y contabilidad siguen
  funcionando exactamente igual.

### Operación con Caja (`cash_module_enabled = true`)

Habilita bóveda, oficiales, cajeros, fondos, jornadas, denominaciones,
secuencias y cuadres. La empresa recupera el control de su política de
jornada obligatoria.

Apagar el módulo después de haberlo usado no borra nada: el historial de
jornadas, cuadres y diferencias permanece intacto y consultable.

## Pagos manuales

Independientes del módulo de Caja, siempre disponibles en **Pagos**. Permiten
seleccionar cliente y préstamo, registrar monto, método y referencia, aplicar
capital/interés/mora/cargos, generar recibo, consultar historial y anular con
reverso compensatorio.

Nunca exigen cajero, oficial, bóveda, caja, fondo, jornada, denominaciones,
cuadre ni secuencia de cajero. Cada pago conserva tenant, sucursal, usuario
que lo registró, fecha operativa del backend, moneda, método, referencia,
clave de idempotencia, auditoría y recibo. El canal (`payment_channel`) y el
vínculo con Caja (`cash_link_status`) distinguen el origen: un pago manual
nunca se convierte automáticamente en un movimiento de Caja.

## Identificación dominicana

| Dato | Regla | Dónde se aplica |
| --- | --- | --- |
| RNC | 9 dígitos, verificador DGII | `shared/dominican.ts` + `is_valid_dominican_rnc_064` |
| Cédula | 11 dígitos, verificador Luhn | `shared/dominican.ts` + `is_valid_dominican_cedula_064` |
| Teléfono | 10 dígitos, área 809/829/849 | `shared/dominican.ts` + `is_valid_dominican_phone_064` |
| Provincia | Una de las 32 provincias | `shared/dominican.ts` |

La empresa declara si su identificación es RNC (persona jurídica) o cédula
(persona física); el número se valida **contra el tipo declarado**, así que
un RNC no pasa como cédula ni al revés. Las mismas reglas viven como CHECK en
PostgreSQL para que ningún camino que no pase por la aplicación las esquive.
En `PATCH /api/organization-settings`, una identidad ya declarada o una que
se declara con esta edición exige `legalName` no vacío. La API responde
`422 TENANT_LEGAL_NAME_REQUIRED` antes del `UPDATE` si falta; PostgreSQL
conserva su restricción de coherencia como última protección.

## Correo (SMTP)

Enteramente opcional (`email_enabled`). **Apagado**, el sistema no intenta
conectarse, no encola nada, no genera reintentos ni colas fallidas, y no
bloquea la salida a producción. Las notificaciones internas son
independientes y siguen funcionando.

**Encendido**, exige host, puerto, remitente y una prueba de envío correcta
(`tenant_email_settings.last_test_ok`) antes de contar como configurado.

```text
GET  /api/email/settings        configuración actual (nunca la contraseña)
PUT  /api/email/settings        guardar servidor
POST /api/email/settings/test   prueba de envío real
```

El cliente SMTP vive en `shared/smtp-client.ts`, implementado sobre
`node:net`/`node:tls` sin dependencias externas:

- **TLS obligatorio siempre.** O el puerto es TLS implícito (465), o se
  exige STARTTLS (587). Un servidor que no lo ofrece se rechaza: AlgoCredito
  no envía correo —ni credenciales— por un canal en claro.
- **El certificado se valida siempre**; no existe opción de ignorarlo.
- La contraseña se guarda **cifrada con AES-256-GCM**, la misma caja fuerte
  que protege los secretos de MFA. Nunca vuelve al frontend: la respuesta
  solo indica `hasPassword`.
- Los asuntos y direcciones se aplanan antes de convertirse en cabeceras
  (evita inyección de `Bcc:`), y el cuerpo aplica *dot-stuffing* (RFC 5321).
- Los errores mostrados al usuario se **sanitizan por etapa** (`connect`,
  `auth`, `rcpt-to`…): jamás incluyen credenciales ni la respuesta cruda.

Guardar la configuración **invalida la prueba anterior**: cambiar de host o
de credenciales devuelve el correo a "pendiente" en el checklist hasta que
se pruebe otra vez.

Desde otro módulo se envía con `sendSecurityEmail(client, {...})`. Si la
empresa tiene el correo apagado devuelve `false` **antes de tocar la red**;
si SMTP falla, tampoco propaga la excepción: enviar un aviso nunca puede
hacer fracasar la operación que lo originó (un restablecimiento de
contraseña no se revierte porque el servidor de correo esté caído). No hay
reintentos ni cola de correos fallidos.

El correo se reserva para eventos de seguridad o de alta importancia:
recuperación y cambio de contraseña, MFA, bloqueo de cuenta, inicio de sesión
inusual, cambios sensibles de roles, cambio de credenciales, fallo crítico de
respaldo. Nunca para notificaciones rutinarias como cada pago o cada cuota.

## Asistente de configuración y checklist de producción

```text
GET  /api/readiness/setup            asistente: qué falta para operar
GET  /api/readiness/production       checklist técnico completo
POST /api/readiness/setup/complete   sella la configuración inicial
```

Frontend: **Puesta en marcha** (`/puesta-en-marcha`).

Etapas:

- `CONFIGURACION_PENDIENTE` — falta lo básico para registrar un cliente, un
  préstamo o un pago.
- `LISTA_PARA_PRUEBAS` — ya se puede operar en pruebas; quedan pendientes
  obligatorios antes de producción.
- `LISTA_PARA_PRODUCCION` — ningún requisito obligatorio pendiente.

Todo se **deriva de los datos reales**: no existe una tabla de "pasos
completados" que pueda quedar desincronizada. Un módulo que la empresa
deshabilitó explícitamente aparece como `NOT_APPLICABLE` y **nunca** cuenta
como pendiente: una empresa con SMTP apagado y Caja apagada puede llegar a
`LISTA_PARA_PRODUCCION`.

`POST /readiness/setup/complete` se rechaza con `409 SETUP_INCOMPLETE` si
todavía hay pendientes obligatorios: el sello no puede mentir.

El checklist de producción añade infraestructura: versión del esquema
(`EXPECTED_SCHEMA_VERSION`), RLS forzada en las tablas sensibles, HTTPS,
ClamAV, respaldo reciente y restauración probada.

## Respaldos y continuidad

```bash
# Respaldo completo (base + documentos). Lo corre algocredito-backup.timer.
deployment/scripts/backup.sh

# Prueba de restauración: base temporal, se descarta al terminar.
deployment/scripts/restore.sh --test /var/backups/algocredito/database/<archivo>.dump

# Restauración real: exige la URL explícita y confirmación escrita.
deployment/scripts/restore.sh --into "$DATABASE_URL" <archivo>.dump
```

`backup.sh` respalda la base con `pg_dump --format=custom` y los documentos
privados con `tar`, **verifica la integridad de ambos** (`pg_restore --list`,
`tar --test`, `sha256sum`), aplica retención por días y escribe su resultado
en `BACKUP_STATUS_PATH`. Un fallo se registra en el estado y en el journal:
nunca pasa en silencio.

`restore.sh --test` restaura en una base temporal que se elimina siempre
(incluso si falla), comprueba que el esquema tiene migraciones aplicadas y
sella `restoreTestedAt`. **Un respaldo sin restauración probada no cuenta
como respaldo**: el checklist lo marca pendiente.

Instalación de la tarea (las unidades son plantillas Jinja y deben ser
renderizadas por Ansible; no se copian directamente a systemd):

```bash
sudo ./deployment/scripts/install.sh --answers /ruta/install.answers
systemctl enable --now algocredito-backup.timer
```

## Health checks

```text
GET /api/health             liveness + base de datos
GET /api/health/readiness   listo para tráfico: base, esquema, ClamAV
GET /api/health/scanner     estado del antivirus
```

`/api/health/readiness` responde `503` si el esquema está por debajo del
esperado o el antivirus no está disponible, e informa la versión de la
aplicación y del esquema. **No expone** la URL de la base, rutas internas ni
el detalle del error: un health check público no es un canal de diagnóstico.

## Correcciones bloqueantes del upgrade `065`

Tres defectos impedían operar y salieron a la luz al ejecutar la suite de
PostgreSQL completa:

1. **Cobranza inutilizable.** El upgrade `042` compartía una sola función de
   disparador entre cinco tablas y decidía dentro con `TG_TABLE_NAME`.
   PL/pgSQL no evalúa esa condición de forma perezosa: compila la expresión
   entera contra el rowtype real de `NEW`, así que la referencia a
   `NEW.origin_branch_id` rompía **toda** inserción en `collection_actions` y
   `payment_promises`, que no tienen esa columna
   (`SQLSTATE 42703`). Ninguna gestión de cobranza ni promesa de pago podía
   registrarse. El `065` separa la lógica en dos funciones, cada una
   compilada solo contra columnas que su tabla realmente tiene.
2. **Anonimización de clientes rota.** El derecho al olvido asignaba
   `normalized_email` y `normalized_document_number`, que son columnas
   generadas: `SQLSTATE 428C9` abortaba la operación completa. Se quitaron
   del `UPDATE`; se vacían solas al vaciar `email` y `document_number`.
3. **Detalle de metas de cobro roto.** La consulta comparaba contra
   `goal.starts_on`, `goal.ends_on` y `outside_payment.collection_branch_id`
   sin que la CTE los proyectara. Se añadieron.

También se corrigió el número de versión de una política nueva, que se
derivaba de la versión vigente en vez del máximo existente: sin versión
vigente pero con historial, reiniciaba la numeración en 1 y chocaba con
`tenant_policy_versions_tenant_id_version_key`.

## Instalación

```bash
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 \
  -f algocredito_upgrade_064_dominican_production_readiness.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 \
  -f algocredito_verify_064_dominican_production_readiness.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 \
  -f algocredito_upgrade_065_collection_branch_scope_fix.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 \
  -f algocredito_verify_065_collection_branch_scope_fix.sql
```

`deployment/scripts/migrate.sh` la aplica automáticamente en orden numérico.

## Decisiones que corresponden a la empresa

Estas no las puede tomar el sistema y quedan pendientes hasta que la empresa
las resuelva:

1. **Textos legales del contrato.** AlgoCredito versiona y genera contratos a
   partir de plantillas, pero no incluye ningún texto legal por defecto: la
   empresa debe redactar o aprobar el suyo.
2. **RNC o cédula reales.** No se siembra ningún dato fiscal de ejemplo.
3. **Modalidad operativa.** Con Caja o solo con Pagos manuales.
4. **SMTP.** Si se habilita, la empresa aporta su servidor y credenciales.
   Con SMTP apagado, la recuperación de cuentas es un procedimiento
   administrativo: el propietario restablece la contraseña de un usuario
   desde **Usuarios**, y el propio propietario se recupera con sus códigos de
   respaldo de MFA.
5. **Política de aprobación y desembolso**, montos, tasas y cargos.
6. **Retención de respaldos** y su ubicación (`APP_BACKUP_ROOT`,
   `APP_BACKUP_RETENTION_DAYS`). El cifrado del respaldo, si el
   destino no es un disco ya cifrado, corre por cuenta de la empresa.

## Moneda

`DOP` es la única moneda seleccionable. La restricción se aplica en la capa
de validación (`companySettingsSchema`), **no** como CHECK en el esquema: el
modelo multimoneda ya existe, funciona y está probado, y congelarlo en la
base obligaría a una migración para reactivarlo. Habilitar otra moneda en el
futuro es ampliar esa lista de validación.
