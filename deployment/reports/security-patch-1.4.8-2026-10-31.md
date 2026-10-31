# Parche de seguridad de autorización sobre 1.4.8 — preparación (2026-10-31)

Solicitud del propietario: cerrar para despliegue controlado las ocho correcciones de la
[auditoría de autoridad](../../docs/ADMIN_SECURITY_AUTHORITY_AUDIT.md), sin funcionalidades nuevas
ni cambios de reglas financieras. **Sin acceso a producción, despliegue, commit, push ni tag.**

## 1. Base del parche

- Construido y probado sobre **HEAD `35ca74f`** («release: prepare AlgoCredito 1.4.8 and Admin»):
  producto 1.4.8, principal/baseline **179**, Admin schema **1**. Worktree desacoplado, sin commits.
- El árbol de trabajo principal contiene además desarrollos paralelos **sin commit** (passkeys
  Admin2, revisión documental institucional, recuperación pública de contraseña, SMTP del
  instalador). **No forman parte del parche** ni son necesarios para él.
- La versión productiva real **no se conoce desde aquí**: hay que verificarla en el servidor
  (sección 6) antes de aplicar.

## 2. Contenido exacto (20 archivos, sin migraciones)

Código: `deployment/scripts/lib/runtime-privileges.sql` · `backend/src/modules/internal-platform/
internal-platform.{controller,service,schemas}.ts` · `backend/src/modules/users/users.service.ts` ·
`backend/src/modules/audit/{audit-sections,audit.repository}.ts` · `frontend/src/app/shared/utils/
ui-language.ts` (una etiqueta) · `backend/src/admin/safeguards.ts` (nuevo) · `backend/src/admin/
config.ts` · `backend/src/admin/services/{requests,users}.service.ts` · `backend/.env.admin.example`.

Pruebas: `backend/test/postgres-platform-authority-boundary.test.ts` (nueva) ·
`postgres-member-identity-takeover.test.ts` (nueva) · `postgres-admin-panel.test.ts` (7 escenarios
y `Session` con servidor propio) · `internal-platform.test.ts` · `postgres-account-institution-links.test.ts` ·
`postgres-frequency-regression.test.ts` (fixture MONTHLY dependiente del día; solo prueba, separable) ·
`deployment/tests/upgrade-175-176-account-operating-institution.test.sh`.

Patch, lista y logs de esta preparación (fuera de Git): `artifacts/security-patch-1.4.8-2026-10-31/`.
Escaneo de secretos del diff: sin claves, credenciales ni conexiones; solo una contraseña sintética
de prueba. Migraciones: **ninguna**; SQL publicado intacto.

## 3. Correcciones y su verificación (HEAD + parche)

| Requisito | Prueba real | Resultado |
|---|---|---|
| Runtime público no aprueba instituciones por API ni SQL | boundary 7/7 (privilegios efectivos, contrato179 sin EXECUTE aun con GUC falsificados, columnas de revisión denegadas, SECURITY DEFINER inventariados con `search_path` fijo, ninguno para PUBLIC); institution-links (SQL directo → permission denied; guarda176 con más privilegio) | PASS (RED previo `APPROVED|2`) |
| API interna sin aprobación ni lectura documental | `internal-platform.test.ts` 11/11: 410 sin efecto, servicio sin escrituras | PASS |
| Sin cambio de credenciales globales de otras empresas | identity-takeover 3/3 (membresía desactivada en otra empresa → 409 en correo, usuario y contraseña) | PASS (RED 3/3) |
| Cambio de correo invalida tokens | identity-takeover (`LOGIN_IDENTITY_CHANGED`, marca sin correos) | PASS |
| Interlock 72 h recuperación↔MFA y enfriamiento | Admin: `TAKEOVER_SEGREGATION` existente + `IDENTITY_RECENTLY_CHANGED` | PASS |
| Aprobación crítica caduca 24 h y exige aprobador activo | Admin: `REQUEST_APPROVAL_EXPIRED`, `REQUEST_APPROVER_INACTIVE`, sin comando ni efecto | PASS (RED) |
| Cambio de roles no permite aprobar solicitudes propias previas | Admin (nuevo): rol SECURITY_ADMIN concedido tras solicitar → 403 aprobar, 403 ejecutar, sin comando | PASS |
| Rol concedido por otro participante | Admin: `ADMIN_GRANT_SEGREGATION` al aprobar y verificar | PASS (RED) |
| Soporte no opera su propia cuenta | Admin: `ADMIN_SELF_TARGET` en recuperación y reset | PASS (RED) |
| Reset MFA invalida tokens | Admin: `MFA_PLATFORM_RESET`, `recoveryLinksInvalidated=1`, huella financiera idéntica, repetición sin efecto | PASS |

## 4. Regresiones sobre HEAD + parche

| Suite | Resultado |
|---|---|
| PostgreSQL completo (P0-1…P0-4, Financial E2E, 176, multitenancy/RLS) | **1414 PASS / 0 FAIL / 1 SKIP** (raíz Admin, ejecutada aparte) |
| Admin PostgreSQL (autorización, segregación, recuperación, reset MFA, aislamiento de bases) | **25/25** |
| Backend unitario | 1130 PASS / 0 FAIL / 223 SKIP (raíces PG ejecutadas aparte); typecheck, build, arquitectura 5/5 |
| Frontend `verify:full` | 1534/1534 y build |
| Paquete Admin de ensayo (`package-admin.sh --allow-dirty`, con pruebas) + `admin-deploy-local` | 32/32 (instalación, backup/restore, update, vuelta automática, rollback, huella principal idéntica, público sin `/admin-api`) |
| Público: `update-rollback`, `install-flow` (9 escenarios), `failure-paths` (31) | PASS en contenedor Debian (bash 5, Node 24) |
| `mvp-release-pair` (compatibilidad de par) y `deployment-contract` | PASS |
| `upgrade-175-176`, `backup-restore-runtime`, separación de roles | PASS (árbol principal, mismo SQL de privilegios) |

El árbol principal (con trabajo paralelo) también pasó: Admin 38/38, PostgreSQL 1425/0/3,
backend 1140/0/226. Producción, red/VPN/TLS reales y un paquete limpio: **NOT RUN**.

## 5. Impacto productivo

- **Servicios**: API pública (backend + `deployment/scripts`; el frontend solo cambia una
  etiqueta) y API Admin. Ningún cambio de schema principal ni Admin; `EXPECTED_SCHEMA_VERSION`
  sigue 179; Admin sigue exigiendo principal 179.
- **Permisos PostgreSQL**: el runtime público pasa de UPDATE de tabla a UPDATE de columnas
  `status, ended_by, end_reason, version` en `account_institution_links`. Lo aplica
  `migrate.sh` (llamado por `update.sh`) aunque no haya migraciones pendientes.
- **Rollback**: solo de código, sin schema. El código anterior funciona con el privilegio nuevo
  (su único UPDATE usa esas columnas); un rollback no restaura el privilegio amplio.
- **Aprobación institucional**: en 1.4.8 Admin responde 503 a APPROVE (MVP); rechazar y revocar
  siguen por el contrato179. Tras el parche desaparecen también la vía HMAC y el SQL directo, así
  que **no habrá forma de aprobar instituciones hasta publicar la revisión documental integrada**.
  Las aprobaciones existentes y las operaciones de ahorro ya autorizadas no cambian.
- **AlgoBack**: sin cambios. Ninguna ruta usada por la integración (suscripción, trials,
  recuperación de cancelación) se modifica; solo las dos rutas de institución responden 410.
- **Comportamiento visible**: el administrador de una empresa recibe 409 al editar correo/usuario
  o fijar contraseña de quien pertenezca a otra empresa, aunque esté desactivado; cambiar correo
  anula enlaces de recuperación pendientes; soporte espera 72 h tras un cambio de correo para
  recuperar o restablecer MFA; las aprobaciones críticas sin ejecutar caducan a las 24 h; un rol
  concedido por otro participante no sirve en esa solicitud; nadie atiende su propia cuenta.
- **Variables nuevas** (opcionales, con omisión): `ADMIN_APPROVAL_TTL_HOURS=24`,
  `ADMIN_IDENTITY_CHANGE_COOLDOWN_HOURS=72`.
- **Versión**: no se cambió. Los paquetes 1.4.8 ya emitidos llevan el mismo número; decidir si el
  parche sale como 1.4.9 (recomendado para distinguir artefactos) es del propietario.

## 6. Procedimiento mínimo (manual, requiere autorización)

1. En un clon limpio: `git switch -c security-patch-1.4.8 35ca74f`, aplicar
   `artifacts/security-patch-1.4.8-2026-10-31/security-patch.diff` (`git apply --index`), añadir
   este informe y el de auditoría, revisar y crear el commit (propietario).
2. Generar ambos paquetes desde ese commit limpio, sin `--allow-dirty` ni `--skip-tests`:
   `deployment/scripts/package-release.sh` y `deployment/admin/scripts/package-admin.sh`. Comprobar
   el par con `deployment/tests/mvp-release-pair.test.py`.
3. En el servidor, antes de nada: release activo público y Admin, `SELECT max(version) FROM
   schema_migrations` = 179, ledger Admin, valor de `INTERNAL_PLATFORM_API_ENABLED`, respaldos
   recientes de ambas bases verificados y ventana autorizada.
4. Público: `update.sh` con el paquete nuevo. Verificar como dueño:
   `SELECT has_column_privilege('<runtime>','account_institution_links','reviewed_by_platform','UPDATE')`
   → `false`, y `…'status','UPDATE'` → `true`. Readiness 200.
5. Admin: `admin-deploy.sh update` con su paquete; salud del proceso del release activo.
6. Humo: login Admin, una solicitud de prueba sobre cuenta sintética, consulta de institución;
   en el público, edición de un miembro de una sola empresa.
7. Si algo falla: `rollback.sh` / `admin-deploy.sh rollback` (sin schema que revertir).

## 7. Fuera de este parche (documentado, sin cambios)

- `/internal/platform`: suspender/reactivar, trials y suscripción sin doble control Admin
  (toca Billing/AlgoBack). Mitigación: `INTERNAL_PLATFORM_API_ENABLED=false` donde se use Admin.
- Compromiso del rol puente: invoca el contrato179 con la identidad que fija el proceso Admin.
- Alta de administradores y concesión de roles por un único SUPERADMIN (colusión de tres).
- Reemplazo del correo principal del OWNER cuando perdió también el MFA.
- Elegibilidad del ahorro: hoy es declaración responsable del OWNER (3D) o firma Ed25519; la
  plataforma no verifica la elegibilidad jurídica ni aprueba la activación.
- Ajenos al parche: el fallo conocido de `artifact-hygiene` (`app-supervision.service.j2`) y los
  desarrollos paralelos sin commit del árbol principal.

## 8. GO/NO-GO

**GO técnico del parche** sobre 1.4.8: correcciones verificadas con RED/GREEN, regresiones
completas en verde, sin migraciones y con rollback compatible. **NO-GO productivo** hasta: commit
revisado y paquetes limpios reproducibles, verificación del servidor (sección 6.3) y autorización
de la ventana. Aceptar explícitamente que la aprobación institucional queda cerrada hasta el
release de revisión documental.
