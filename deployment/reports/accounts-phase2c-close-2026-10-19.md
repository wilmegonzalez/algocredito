# Cierre local de Cuentas de Clientes 2C y preparación 2C.1

Fecha: 2026-10-19. **Migración local 163→164 completada; readiness 200.**
**NO-GO para cierre integral financiero/producción**: el pasivo permite asientos
manuales (RED reproducido); no se autorizaron aún su corrección ni 2C.1.
El fallo de frontend en Empleados permanece documentado. No se publica release.

## 1. Estado real y alcance

- HEAD inicial/final: `065aa02ead0b879089137b0568c56317f88b7cb6`.
- Producto backend/frontend: **1.4.3**, sin cambios. Expected/baseline: **164**.
- Árbol con cambios previos de fases2A/2B/2C, conservados. Este cierre solo añade
  informe/evidencia y diseño, actualiza estado/testing; no cambia código financiero,
  migraciones, pruebas existentes ni versión.
- PostgreSQL local 17.11: `::1:5432/algocredito`, rol habitual de `backend/.env`.
  Identidad comprobada antes de mantenimiento; no se accedió a producción.
- Schema inicial **163**, final **164**, **0 pendientes**. Ninguna operación de
  depósito/retiro sintética se ejecutó sobre la base persistente.

## 2. Respaldo completo y restauración comprobada

Ubicación privada (directorio 0700, archivos 0600), fuera del repositorio:

`~/Library/Application Support/AlgoCredito/local-upgrades/2026-10-19-163-164/`

No es una exportación parcial por tenant. Es un respaldo lógico compuesto,
restaurable, de **todo el contenido requerido de esta base**:

1. Backend detenido limpiamente; snapshot REPEATABLE READ único exportado y
   compartido por todos los volcados. Schema completo con propietarios, funciones,
   triggers, políticas y ACL; datos globales y estado de secuencias.
2. Todas las porciones de datos RLS de las **80 empresas**, más `operational_alerts`
   con tenant NULL por separado. No se desactivó RLS ni se añadió BYPASSRLS.
3. Cobertura exhaustiva comprobada: **244 tablas**, 220 con FORCE RLS, 24 globales;
   las no nulas enlazan con organizaciones mediante FK validadas, descartando
   rutas incompletas por claves compuestas con otros campos nulos. Políticas
   SELECT revisadas; filtros de sucursal sin contexto no ocultan datos. Solo
   alerts admite tenant NULL. Sin particiones/foreign tables, otros esquemas de
   usuario, large objects ni materialized views omitidos. Una secuencia incluida.
4. `roles-required.sql` incluye roles necesarios y membresías; pg_dump por sí solo
   no los incluye. Atributos de roles verificados. No se exportaron contraseñas de
   terceros; credencial local habitual conservada solo en `backend.env.before`,
   privado. Una recuperación necesita administrador y credenciales válidas.
5. **174 archivos** de entrada en `SHA256SUMS`; todos verificados antes de restaurar
   y antes de aplicar. La huella del propio manifiesto se publica en JSON adjunto.

Restauración real en clúster temporal loopback 56541, exclusivamente desechable:
roles preparados primero, base con owner/UTF8/collation correctos; pre-data como
propietario algocredito (incluida extensión), datos antes de RLS/triggers, post-data
como administrador desechable para restaurar default privileges del migrador.
No se omitieron propietarios ni ACL. Primer intento post-data sin privilegio
sobre otro rol falló y se conservó; se repitió correctamente en otro clúster.

Resultado: **19,651 filas**, **17,625 huellas SHA-256 por tabla/porción idénticas**,
**868 FK comprobadas**, cero violaciones. Esquema, roles requeridos, propietarios,
ACL efectivas, políticas/RLS, funciones, triggers, secuencias, extensiones,
configuración y ledger equivalentes. El verificador normaliza solo diferencias
semánticamente idénticas de pg_dump/restore: ACL por defecto, casts de arrays de
literales varchar y agrupación de AND de seis CHECK; no ignora valores ni
restricciones. Schema original permanece íntegro en el archivo de respaldo.

## 3. Ensayo y aplicación de 164

Primero se ejecutó en la copia restaurada: preflight164, SQL164, verify164 y
sellado canónico. Datos previos preservados. Runtime no propietario creado
**solo en la copia** con grants canónicos: no superuser/BYPASSRLS/DDL, sin membresía
del owner, sin UPDATE/DELETE/TRUNCATE de auditoría/comprobantes; lectura propia
positiva y cero filas sin tenant o de otro tenant. Harness canónico de roles
aparte también PASS.

Después, dentro de ventana local con backend detenido y sin sus escritores:
verify163, preflight164 en lectura, SQL164, verify164 y rutina canónica
`record_checksum` únicamente para la nueva fila164. Se aplicó **solo164**;
no se editó manualmente historia ni checksums anteriores.

SHA-256 de `algocredito_upgrade_164_customer_accounts_withdrawals.sql`:

`72eb6c2749b1adfb8b7839d5dc9f42bb44434b487fd816d9fbb9e4a49283d5f6`

Todos los pasos locales finalizaron sin error. Solo cambios de datos esperados:
`CASH_WITHDRAWAL` RESERVED→ENABLED en catálogo y nueva fila164 de migraciones.
Datos originales de las demás tablas idénticos; historia ≤163 idéntica; tablas
nuevas de retiro/comprobante vacías. RLS/FORCE de retiros, comprobantes y auditoría
confirmados. Inventario final: 163 checksums disponibles cotejados, cero
inconsistencias; versión1 de esquema inicial sin checksum heredado, preservada.
La 141 sí tiene checksum; no se efectuó ninguna reconciliación histórica.

**Límite operativo:** se usó el procedimiento local ya establecido de SQL oficiales
más rutina de sellado de `migrate.sh`. El wrapper Debian completo no se ejecutó
sobre la persistente: requiere root/systemd y rechaza runtime=owner. No se simuló
que pasó ni se usaron banderas de self-test en la base real. El wrapper oficial
sí pasó en el harness desechable 163→164 con roles separados.

La conexión persistente sigue siendo `algocredito`, dueño, NOSUPERUSER y
NOBYPASSRLS. No se cambió .env, ownership ni roles persistentes. FORCE RLS limita
lecturas normales incluso al dueño, pero este puede alterar DDL: **no equivale a
un runtime endurecido ni a separación de roles lista para producción**. Esa
separación se validó únicamente en la restauración y harness, no se trasladó a
la conexión real. No afirmar protección absoluta frente al propietario/superuser.

## 4. Backend y readiness

Backend local reiniciado normalmente tras verify y comparación de datos:
`GET /api/health/readiness` → **200**, `status=ready`, `version=1.4.3`,
`schemaVersion=164`, `expectedSchemaVersion=164`; database/schema/scanner OK.
La conexión del backend no cambió. Evidencia privada: `final-readiness.json`,
`persistent164-proof.json`, `rehearsal164-proof.json`, `runtime-positive-rls-proof.json`
y `restore-proof.json`.

## 5. Recertificación ejecutada en este cierre

Las operaciones financieras de pruebas usaron exclusivamente datos sintéticos y
bases desechables. No se suman padres de suites como escenarios de negocio extra.

| Validación | PASS | FAIL | SKIP / NOT RUN |
| --- | --- | --- | --- |
| PostgreSQL completo | **1200** | 0 | 0 SKIP |
| Depósitos incluidos en PostgreSQL | 24 nodos | 0 | 0 |
| Retiros incluidos en PostgreSQL | 30 nodos | 0 | 0 |
| Financial E2E / regresiones P0-1…P0-4 | PASS, incluidos en completo | 0 | Sin operación persistente |
| Backend completo | **1048** | 0 | **206 SKIP** condicionales: 205 PG, 1 Dart; PG se ejecutó aparte |
| Backend build/typecheck y arquitectura | PASS; arquitectura5 | 0 | 0 |
| Frontend verify: tipos, tipos specs, entitlements, arquitectura | PASS | 0 | Build separado tras fallo unitario |
| Frontend unitario | **1401** | **1** | 0 |
| Frontend production build | PASS | 0 | Advertencias de presupuesto CSS existentes |
| Cuentas Chromium escritorio/tablet/móvil | 3 | 0 | 0 |
| Cuentas WebKit móvil | 1 | 0 | 0 |
| Numeraciones Chromium escritorio/tablet/móvil | 3 | 0 | 0 |
| Numeraciones WebKit móvil | 1 | 0 | 0 |
| Upgrade163→164 canónico y repetición | 4 checks; 2 RED previos esperados | 0 tras migrar | Solo desechable |
| Fresh install / base vacía / clean-install-backup | PASS los tres | 0 | 0 |
| Backup-restore-runtime / accounting-role-access | PASS ambos | 0 | 0 |
| Matriz migraciones | PASS fresh/v55/v56/v81/v91/v92/al día/rolling/maintenance/gaps/checksum/atomicidad | 0 | 0 |
| Unit compatibilidad baseline | 11 | 0 | 0 |
| Nginx render / deployment contracts | PASS ambos | 0 | No prueba nativa systemd en este macOS |
| git diff --check | PASS | 0 | 0 |
| Diagnóstico adicional pasivo | 23 nodos | **2 RED esperados** (caso nuevo y padre) | **GREEN NOT RUN**, corrección no autorizada |
| Reversos, aprobación depósito y worker de vencimientos2C.1 | Diseño completado | — | **Implementación/GREEN NOT RUN** |

El diagnóstico RED es una copia privada de la suite con un caso adicional; no
alteró ni debilitó la suite canónica, que pasó. Copia y logs conservados privados.

Único fallo unitario frontend: `formulario de empleado / un fallo de API muestra
el mensaje y vuelve a permitir guardar`,
`employee-form-dialog.component.spec.ts:77:71`:
`Expected undefined to contain 'Revisa los datos enviados.'.`
Pendiente conocido en el estado previo, reproducido ahora; no se corrigió Empleados.
No confundirlo con un PASS de `verify:full` (ese comando terminó fallando).

Nginx usó Jinja2 3.1.6 de un venv de pruebas ya existente, sin instalar dependencias.
Deployment contracts validan contratos; no demuestran un despliegue productivo
ni una ejecución real de systemd en macOS. No se probaron pagos externos AlgoBack.

### Cobertura financiera relevante

Depósitos: jornada/billetes/cambio, CJ y MOV, asiento y subledger atómicos,
regulación, permisos, restricciones, límites, segregación, idempotencia,
concurrencia, rollback de fallos, auditoría, reimpresión y conciliación.
Retiros: directo EG/MOV/asiento/débito; aprobación independiente y reserva;
rechazo/cancelación/vencimiento sin efectivo; consumo único, reserva/retenciones,
saldo insuficiente, topes, locks, jornadas, denominaciones, autorizaciones,
conflictos, contabilidad/subledger, rollback y aislamiento. Préstamos sin cuentas
siguen cubiertos; no se añadió account_id obligatorio ni dependencia comercial.

## 6. Pasivo, reversos y autorizaciones pendientes

[Plan específico 2C.1](../../backend/docs/accounts/CUSTOMER_ACCOUNTS_PHASE_2C1_PLAN.md)
con diagnóstico, archivos/funciones protegidas, constraints, flujos y matriz RED/GREEN.

- Pasivo: bloquear manuales por historia inmutable del rol y validar origen real,
  sin excepción OWNER. Conciliación independiente permanece.
- Reverso de depósito: solicitud/aprobación, disponible que respete retenciones,
  reserva y devolución real EG; inverso GL/subledger/MOV, sin borrar original.
- Retiro: cancelación previa sin asiento; devolución real CJ con compensación;
  entrega discutida va a investigación, nunca efectivo ficticio.
- Depósitos de doble control: solicitud sin efectivo/crédito/GL; ejecución única
  después de aprobación y revalidación, sin copiar reservas de retiros.
- Worker: lotes por tenant, SKIP LOCKED, lock de solicitud antes de reserva,
  transiciones/auditoría atómicas; sin GL por vencer.

Hallazgos concretos adicionales de diseño: reverso DEBIT genérico162 solo mira
saldo contable (omite holds/mínimo); CHECK actual impide reversal_of con reserva
consumida; conciliación exige POSTED y necesitará pareja inversa válida;
completitud163/164 excluye eventos inversos; vencimiento164 toma holds antes de
requests, riesgo de orden de locks al agregar un worker. No se ampliaron permisos
ni se implementó una ruta alternativa para eludir esas restricciones.

Se solicita autorización delimitada para esos cambios, nueva migración y
regresiones financieras completas; **no para cálculos, préstamos, cierres,
Reporting general ni Billing**. Implementación 2C.1 y su migración persistente
no están autorizadas por este cierre.

## 7. Recuperación y operación

No se ejecutó restauración sobre bases persistentes ni rollback automático.
Conservar backup/SHA, roles, .env privado y evidencia. En fallo: mantener
mantenimiento, aislar escritores y determinar si el commit ocurrió mediante
ledger/verify; no repetir a ciegas ni editar schema_migrations. Preferir un
forward-fix específico autorizado. Si se restaura163, se necesita restauración
coherente completa en un destino separado, roles/ACL/encoding/sequence/RLS y
comparación de filas, antes de cambiar conexión. Reaplicar164 validada y verificar
antes de iniciar este código (espera164), o usar código163 cuya compatibilidad se
haya probado. **Rollback solo de código no está certificado.**

`RECOVERY.md` y herramientas del ensayo se conservan en el directorio privado.
Si hubo nuevas operaciones tras el backup, restaurarlo pierde esas operaciones:
no restaurar sin conciliarlas y aceptar explícitamente ese riesgo. Una contraseña
de rol no recuperada por el dump se reprovisiona con administrador, nunca se
supone autenticación trust de producción por haberla usado en un clúster temporal.

## 8. Archivos y veredicto

Archivos de este cierre:

- `deployment/reports/accounts-phase2c-close-2026-10-19.md` (este informe).
- `deployment/reports/accounts-phase2c-close-2026-10-19.json` (evidencia sanitizada).
- `backend/docs/accounts/CUSTOMER_ACCOUNTS_PHASE_2C1_PLAN.md` (diseño).
- `docs/PROJECT_STATE.md` y `docs/TESTING.md` (estado real y pruebas de este corte).

No edición de SQL, Financial Core ni pruebas canónicas; sin commit/push/tag/deploy.
Clúster de restauración detenido al cerrar; respaldo y herramientas/evidencia
privados conservados. Backend de desarrollo permanece funcionando.

**GO para la actualización local163→164 y pruebas funcionales actuales de2B/2C.**
**NO-GO para cierre integral2C.1 o producción**: control preventivo del pasivo
pendiente, frontend con fallo conocido y runtime persistente aún propietario.
El entorno local funciona; esos límites no se ocultan bajo readiness200.
