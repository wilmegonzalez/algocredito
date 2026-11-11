# Extractos y conciliación asistida de depósitos —2026-11-11

> Actualización posterior: compatibilidad Admin004/principal184–190 certificada
> localmente en la tarea dedicada. Ver [certificación Admin](../../../../algocredito-admin/docs/ADMIN_SCHEMA190_COMPATIBILITY.md).
> Las referencias a Admin pendiente más abajo corresponden al cierre público anterior;
> no se aplicaron actualizaciones persistentes ni se generaron paquetes definitivos.

## Estado y autorización

Implementación autorizada expresamente: persistencia de extractos y vínculos,
nueva migración secuencial y adaptación puntual de confirmación189. Exclusivamente
local y PostgreSQL desechable; no aplicar a bases persistentes. Versión comercial
preservada. El diseño previo está en BANK_STATEMENT_ASSISTANCE_PROPOSAL.md.

190 fue el siguiente número libre. Se conserva el SQL, preflight, verify y baseline
187/188/189. La nueva190 no reemplaza guardas189 ni redefine funciones financieras:
añade cuatro tablas de evidencia y sus políticas/guardas, con contrato propio.
Después de superar generación canónica y restore,190 también queda inmutable.

## Capacidades reutilizadas

- Banco receptor, sucursal y moneda de `accounting_bank_accounts`.
- Depósitos en tránsito, versiones, conflictos, permisos y SoD189: quien registra
  no confirma, ni siquiera OWNER. Confirmar sigue siendo una decisión humana por
  depósito; cuenta, asiento, movimiento y MOV en la transacción canónica existente.
- Conciliación contable posterior de líneas del mayor: sin reemplazarla, asientos
  paralelos ni segunda contabilización. Fecha ya conciliada sigue rechazando el crédito.
  Una fila ya asociada en la conciliación contable, incluso abierta, se clasifica
  como utilizada y bloquea la confirmación asistida antes de acreditar.
- RLS/FORCE RLS, transacciones por empresa, alcance de sucursal, auditoría existente,
  formato de errores, confirmación accesible y componentes visuales compartidos.

## Recorrido

Cuentas de clientes → Solicitudes → Revisar extracto bancario.
Seleccionar banco → cargar CSV → importar → revisar correspondencias y discrepancias
→ indicar evidencia de verificación externa → confirmar individualmente por persona
distinta al registrador. Importar, revisar o encontrar coincidencia no acredita.
Tras confirmar se refrescan revisión, bandeja y cuentas sin recargar toda la página.
`Actualizar revisión` permite recuperar versiones o resultados actuales.
Si la acreditación se confirma pero falla su consulta posterior, se informa que
el depósito ya quedó confirmado; la fila se marca utilizada y se ofrece refrescar,
sin presentar una operación persistida como fallida.

Se exige la intersección de permisos existentes `accounting.view` y
`accounts.deposits.approve`, sin alcance limitado a cartera. El servidor vuelve a
comprobar autoridad y sucursal. No se creó ni concedió un permiso productivo nuevo;
la fixture E2E habilita accounting.view solo con BANK_STATEMENT_E2E=1.

## Formato y límites

Formato de intercambio inicial explícito, CSV UTF-8 (BOM/CRLF admitidos), solo créditos:

```csv
transaction_id,date,currency,amount,reference
BANK-0001,2026-11-11,DOP,100.00,REF-0001
```

Hasta500000 bytes y1000 filas. Cinco columnas exactas; fecha AAAA-MM-DD, importe
positivo con exactamente dos decimales, sin separador de miles; DOP o USD según
el banco seleccionado. Sin campos entrecomillados, comas incrustadas, controles,
fórmulas o conversiones regionales silenciosas. Filas con mismo transaction_id en
el archivo se rechazan. No se ejecutan fórmulas ni contenido; no se aceptan binarios,
XLS/PDF/ZIP, OFX, MT940, CAMT ni variantes bancarias particulares no documentadas.

transaction_id debe ser el identificador estable provisto por el banco, idéntico
en extractos solapados; no inventarlo con número de fila o importe. Un hash no
certifica origen bancario. Un crédito de cheque no prueba compensación definitiva:
el revisor debe verificarla de acuerdo con D3. Para asociar un cheque, debe existir
la referencia bancaria coincidente; si falta, no se inventa una correspondencia y
se conserva la revisión individual manual189. No hay API bancaria externa nueva.

El texto CSV acotado se guarda en PostgreSQL, bajo RLS y guardas de inmutabilidad,
con SHA-256 y autor, sin directorios públicos, rutas arbitrarias ni descarga anónima.
El navegador no guarda el archivo en localStorage/sessionStorage. No hay blobs
arbitrarios ni canal nuevo que requiera acceso al directorio documental privado.

## Persistencia y concurrencia

- `bank_statement_imports`: archivo, huella, banco, moneda/sucursal y autor. Mismo
  archivo/banco devuelve la importación existente; la reimportación no mueve dinero.
- `bank_statement_credits`: transacción bancaria única por empresa/banco/id estable.
  Reimportar ese id con importe/moneda/fecha/referencia incompatibles produce409 y
  rollback completo; nunca sobrescribe evidencia.
- `bank_statement_import_credits`: asociación de filas reutilizadas entre extractos
  solapados. No se duplican los créditos al cambiar el archivo o su intervalo.
- `bank_statement_deposit_matches`: un crédito para un depósito, un depósito para
  un crédito. Permanece consumido incluso si el depósito se revierte posteriormente.

Importación serializada por banco. Confirmación mantiene el orden de locks189;
después usa exclusión transaccional por empresa/crédito (advisory), sin conceder
UPDATE sobre evidencia inmutable. Valida banco, moneda, importe, referencia
normalizada189 y fecha valor exactos, uso previo y versión. Inserta vínculo después
de acreditar dentro de la misma transacción; las guardas verifican que corresponda
al depósito y confirmador. Un fallo financiero, de evidencia o auditoría revierte
saldo, asiento, MOV y vínculo juntos. Reintento idempotente requiere el vínculo
original. No libera evidencia por reverso ni permite dos confirmaciones concurrentes.

Antes de acreditar se comprueba también la conciliación contable existente, por
banco, fecha, referencia normalizada, importe y moneda. Un bloqueo SHARE breve de
`accounting_bank_reconciliation_lines` serializa esa comprobación con sus escritores
actuales, sin modificar el motor contable. Puede ocasionar contención temporal
entre bancos/empresas: conserva los límites transaccionales existentes y merece
medición con volumen real antes de ampliar la carga; no se presenta como optimización
certificada de rendimiento.

Clasificación de consulta: exacta (un candidato íntegramente coincidente), ambigua
(referencia correspondiente con datos distintos o varios candidatos), ya utilizada,
sin correspondencia. Se muestra importe/fecha de candidatos discrepantes; no hay
confirmación automática o por lote, ni aproximaciones de importe o fechas.

El flujo manual189 se conserva por compatibilidad: no se presenta el texto libre
como prueba de consumo de una fila importada. La protección de uso único vincula
las confirmaciones asistidas; no autentica archivos fabricados ni sustituye la
verificación humana bancaria. La unicidad de referencias/cheques189 sigue vigente.

## Archivos y contratos

Backend: bank-statement.rules/service, adaptación acotada de account-bank-deposit.rules/service,
accounts.routes/controller; catálogo de errores. APIs nuevas:
`POST /accounts/bank-statements` (bankAccountId,csv) y
`GET /accounts/bank-statements/:statementId` (clasificación autorizada).
`POST /accounts/bank-deposits/:bankDepositId/confirm` admite statementCreditId opcional;
no cambia el importe/fecha de acreditación ni el contrato manual anterior.

Frontend: BankStatementReviewComponent, AccountsApi/models y la sección de Solicitudes.
Auditoría: BANK_STATEMENT_IMPORTED y BANK_STATEMENT_MATCHED, con nombres españoles.
No registrar contenido CSV o datos personales en logs, URLs o mensajes de diagnóstico.

190 incluye preflight189, verify de contrato, RLS/sucursal y guardas de inmutabilidad.
ACL runtime: SELECT/INSERT, sin UPDATE/DELETE/TRUNCATE. Baseline generado por
build-baseline-from-history.sh y huellas añadidas sin cambiar entradas históricas.
La expectativa de schema pasa a190; no se cambia la versión comercial.

## Evidencia

Logs y capturas en `artifacts/bank-statement-assistance/` (ignorados por Git).
Evidencia final: `runtime190-final.log`, `postgres190-certified-final.log`,
`backend190-final.log`, `frontend190-final.log`, `e2e190-chromium-final.log`
y `e2e190-webkit-final.log`. Los logs intermedios con fallos se conservan y no
constituyen PASS. El barrido adicional de todos los archivos con el arnés runtime
(`postgres190-runtime-final.log`) fue interrumpido: varias fixtures del runner
completo necesitan el dueño de tablas. La certificación completa usa el arnés
oficial `postgres-complete.test.sh`, y el módulo190 se prueba además con runtime
real y superusuario exclusivamente desechable para simular el fallo de auditoría.

- Backend build y unitarias:1175PASS/0FAIL/247SKIP condicionales.
- PostgreSQL completo:1634PASS/0FAIL/8SKIP; incluye P0 y Financial E2E del runner.
  Ocho omisiones del runner completo: vencimiento189, suite de inactividad, dos
  casos de comisiones, tres del reporte de movimientos y volumen opcional SoD.
  No se contabilizan como aprobadas. El vencimiento189 sí corrió en el arnés
  runtime focal190; las restantes conservan su evidencia previa y no se afirma
  una ejecución adicional en esta tarea. Último runner completo:1642 descubiertas,
  1634PASS/0FAIL/8SKIP, salida0 (`postgres190-certified-final.log`).
- Runtime189/190:11/11PASS,0SKIP, con importaciones concurrentes, reimportación,
  alteración, discrepancias de moneda/importe, rechazo por permisos, aislamiento
  empresa/sucursal, evidencia inmutable, autoconfirmación denegada, auditoría fallida
  sin dinero, consumo único y reintentos. Incluye transferencia y cheque, rechazo
  de un ingreso ya conciliado y las diez regresiones189 anteriores.
- Frontend verify:full1790/1790 y build de producciónPASS; cuatro unitarias del componente.
- E2E API/PG reales: Chromium3/3 y WebKit3/3, escritorio/tableta/móvil, con evidencia
  de importación sin dinero, revisor distinto, crédito exacto y comprobante.
- Instalación canónica desde historia hasta190 y restore de baseline vacíoPASS.
- Compatibilidad187/188/189/190→190:4/4PASS, migrador oficial, datos preservados,
  RLS/runtime, idempotencia y negativos de metadatos. Matriz de baselines140–190:50 rutasPASS, con negativos de identidad/checksum/política.

Fallos RED/intermedios conservados en logs: consulta usaba created_at en vez de
registered_at; lock de fila pedía UPDATE incompatible con evidencia inmutable
(se sustituyó por exclusión advisory, sin ampliar privilegios); opciones del banco
no se refrescaban bajo padre OnPush (ChangeDetectorRef); fixture sin accounting.view;
CSV sintético E2E usaba barra-n literal. Fueron corregidos, no omitidos.
La prueba de inmutabilidad distingue explícitamente la denegación ACL del runtime
(42501) del rechazo de la guarda cuando ejecuta el dueño de tablas (23514 y mensaje
STATEMENT_EVIDENCE_IMMUTABLE); ambos impiden el UPDATE. También se corrigió una
duplicación accidental del bloque sintético de cheque, conservando su recorrido.
El verificador SQL estático se amplió para reconocer bloques de políticas de la
misma tabla guardados por catálogo. Conserva los controles de cola no guardada y
pruebas negativas nuevas; no se exceptúa190 ni se modifica SQL probado para acallarlo.
El test de fronteras de Cuentas añade las cuatro tablas nuevas a su inventario
exacto y distingue extractos bancarios de estados de cuenta PDF; no se elimina ninguna
aserción de dinero o autorización.

## Límites y actualización

No aplicada a ninguna base persistente. Antes de una futura instalación, backup,
preflight, migrador oficial y verify190; instalar frontend/backend compatibles.
Admin no fue modificado ni certificado con190: no ampliar su lista de schemas por
suposición; compatibilidad del par y paquetes definitivos requieren su tarea autorizada.
No producción, commit, push, merge, tag ni deploy. No hay canales externos activados.

Sin integración bancaria autenticada: el usuario aporta el CSV y verifica su origen.
No hay parser genérico de cualquier banco ni confirmación de cheques automática.
Fechas/importe discrepantes se revisan, no se fuerzan; no se define tolerancia nueva.
No se pueden reconstruir IDs estables ausentes de un extracto sin otra decisión.
El banco puede modificar descripciones manteniendo referencia normalizada: se conserva
cada archivo, sin reescribir filas anteriores. La huella indica integridad interna,
no una firma del banco. Permanece el aviso conocido de presupuestos CSS anteriores.

## Cierre

**GO técnico local del módulo público190**, con las omisiones indicadas y sin
certificación productiva. Matriz migracionesPASS (fresh,55,56,81,91,92, al día,
rolling/maintenance, huecos, checksums, equivalencia/linaje v1 y fallo SQL atómico).
Historia1/2→190 y futura191 sintética de preflightPASS; baseline190 limpio y base
vacía con segunda ejecución idempotentePASS; compatibilidad metadata11/11PASS.
La política candidata se ensayó aislada y solo después se incorporaron sus resultados:
`deployment/reports/baseline-compatibility-evidence-v190.json`. La política189 se
conserva aparte. Rutas históricas restantes reutilizan su certificación previa hasta
189 más190 aditiva; no se afirma que cada fixture histórica se ejecutó otra vez.

La producción y el par público/Admin siguen **NO-GO en esta tarea**: no se accedió
al servidor ni se aplicaron migraciones persistentes; Admin no está certificado190.
La actualización posterior requiere autorización, backup/restore, preflight/migrador
oficial/verify190, paquetes compatibles y pruebas de readiness. No se cambió versión,
no se hicieron commits, push, tag, merge o deploy. No se ejecutaron proveedores
bancarios, correo, campañas o canales externos reales.

