# Cuentas de Clientes — integridad y cierre 2C.1

Implementación local autorizada por el propietario el 2026-10-19. Producto1.4.3;
schema167. No se aplicaron165–167 a la base persistente164. La autorización
comprende exclusivamente pasivo, reversos de efectivo, aprobación de depósitos
y vencimientos. [Resultados y límites](../../../deployment/reports/accounts-phase2c1-close-2026-10-19.md).

## Contrato financiero

El mayor existente sigue siendo único. Se reutilizan subledger, reservas,
`reverseAccountingEvent`, jornadas, denominaciones, CJ/EG, motor MOV y auditoría.
No se añaden saldos editables ni ajustes a préstamos. No cambia la numeración
original ni se reabre un período para corregirlo.

165 protege cualquier cuenta que alguna vez recibió el rol
`CUSTOMER_DEPOSITS_LIABILITY`, incluso después de inactivar su asignación.
`accounting_line_guard_124` conserva las protecciones CASH/LOANS/BANK y rechaza
asientos manuales/apertura/orígenes ajenos sobre ese pasivo. Una comprobación
diferida exige relaciones verificables entre tenant, depósito/retiro o reverso,
hecho/asiento, movimiento del subledger y Caja. No basta etiquetar source_type.
166 completa las guardas de denominaciones, comprobantes y compensaciones que
intenten esconderse bajo un origen distinto. No hay excepción por OWNER.
El runtime probado no es dueño y carece de SUPERUSER/BYPASSRLS/DDL y de permisos
para actualizar/eliminar/truncar historia. Esto no protege frente a DDL de un
propietario o superusuario; las credenciales administrativas deben segregarse.

## Solicitudes y ejecución

`DEPOSIT_APPROVAL`, `DEPOSIT_REVERSAL`, `WITHDRAWAL_REVERSAL` comparten un workflow
pequeño, sin compartir reglas monetarias incorrectamente. Estados PENDING,
APPROVED, REJECTED, CANCELLED, EXPIRED, EXECUTED y REVIEW_REQUIRED.

- Solicitud: titular vigente, cuenta operable, declaración/conflictos, autorización
  regulatoria firmada, licencia y permisos. Motivo/evidencia obligatorios.
- Depósito solicitado: no se recibe efectivo ni se registra saldo/asiento/CJ/MOV.
  La custodia física anterior a aprobación no está implementada ni permitida.
- Aprobador distinto del solicitante y del ejecutor; OWNER no tiene excepción.
  El solicitante puede ejecutar si tiene permiso y no es el aprobador.
- Ejecución vuelve a validar estado, vencimiento, permisos, titular, restricciones,
  producto, licencia, autorización, jornada, denominaciones, caja y fondos.
  Usa una única transacción y el mismo PoolClient.

El depósito aprobado reutiliza la ejecución original de depósitos (CJ, asiento,
subledger, MOV). Aprobar no equivale a ejecutar. La ejecución no acepta datos de
origen contable enviados por el navegador.

Un reverso de depósito requiere importe completo, referencia y evidencia;
reserva fondos disponibles, considera retenciones y mínimo del producto. Devuelve
efectivo real mediante EG nuevo, asiento inverso y débito compensatorio. Si los
fondos fueron gastados se registra REVIEW_REQUIRED sin sobregiro, reserva ni
movimiento ficticio; su regularización necesita otro procedimiento autorizado.
Una incidencia no ejecuta dinero ni puede aprobarse como reverso automático.

El reverso de retiro ejecutado exige devolución física contada y documentada:
CJ nuevo, asiento inverso, crédito compensatorio y MOV nuevo. Cancelar un retiro
no ejecutado libera su reserva sin contabilidad. Una entrega discutida se registra
como incidencia REVIEW_REQUIRED y no acredita dinero recibido ficticiamente.

Los registros de depósito/retiro, EG/CJ, importes, MOV y snapshots permanecen intactos.
El mayor canónico marca el hecho/asiento original REVERSED y enlaza su inverso,
sin editar sus importes. La compensación
conserva la sucursal de Caja original, utiliza fecha operativa actualmente
permitida y el motor canónico de reversos; no reabre períodos históricos.
Una operación solo puede tener una compensación ejecutada. Reintentos con misma
clave y payload devuelven el resultado; payload distinto produce conflicto.

## Concurrencia y vencimientos

Bloqueos: clave idempotente, solicitud, jornada, período y cuenta/reserva. Índices
únicos protegen solicitudes vigentes, compensaciones y claves de ejecución.
Guardas diferidas verifican el grafo completo al COMMIT. Un fallo en cualquier
pieza revierte también dinero, numeración, reserva, asiento, MOV y auditoría.

Worker integrado en el ciclo de vida existente cada60s, empresas activas,
lote máximo100 por tipo/tenant y transacciones separadas. SQL usa SKIP LOCKED y
registra transición, liberación exacta e historial/auditoría atómicamente. Reanuda
tras fallos y llamadas repetidas son inocuas. Incluye retiros, depósitos y reversos
PENDING/APPROVED, además de reservas operativas vencidas. No genera asientos.
Vencimiento = mínimo de8h y fin del día de la zona horaria empresarial. Ejecutar
está prohibido por fecha aun si el job no ha materializado EXPIRED. Las incidencias
REVIEW_REQUIRED permanecen para regularización y nunca ejecutan automáticamente.

La conciliación sigue comparando independientemente subledger con pasivo neto;
acepta un original REVERSED únicamente con compensación EXECUTED e inverso POSTED
completos; informa compensaciones incompletas, no corrige diferencias.

## API y permisos

Todas las rutas bajo `/api`, tenant exclusivamente de sesión; RLS/FORCE RLS.

| Ruta | Función / permiso |
|---|---|
| GET /accounts/operations | Bandeja paginada, accounts.view |
| GET /accounts/:accountId/operations | Historial por cuenta, accounts.view |
| GET /accounts/:accountId/operations/context | Jornada/denominaciones, accounts.view |
| GET /accounts/operations/:operationId | Detalle/eventos/MOV, accounts.view |
| GET /accounts/operations/:operationId?print=1 | Reimpresión consultada y auditada |
| POST /accounts/:accountId/operations | Solicitud, accounts.deposits.create o accounts.reversals.request |
| POST /accounts/operations/:operationId/approve | accounts.deposits.approve o accounts.reversals.approve |
| POST /accounts/operations/:operationId/reject | Mismos permisos de decisión |
| POST /accounts/operations/:operationId/cancel | Solicitante con permiso de solicitud |
| POST /accounts/operations/:operationId/execute | accounts.deposits.execute o accounts.reversals.execute |

Listado: page>=1, pageSize1..100(default20), items/total/page/pageSize. Solicitud
estricta: kind, holderClientId, amount decimal, originalId solo para reversos,
reason, evidence, idempotencyKey UUID, reviewOnly opcional para incidencias.
Decisión: version y reason. Ejecución: version, idempotencyKey, cashSessionId,
lines de denominaciones, cashConfirmed=true y evidence. Cliente no decide tenant,
fecha operativa, permisos ni IDs contables. Nuevos permisos se asignan mediante
la administración existente; no se conceden privilegios automáticamente.

Angular reutiliza AccountsApi, sesión, controles y diseño actuales. Bandeja global
y por cuenta, solicitud, revisión/decisión, registro físico, eventos, original y
compensación, MOV e impresión auditada. Acciones restringidas por estado/permisos;
backend/PostgreSQL siguen decidiendo. Interfaz responsive validada en navegadores.

## Migraciones y recuperación

165 contiene workflow, pasivo y guardas;166 completa procedencia;167 corrige el
contrato de verificación para baselines consolidados (solo llevan fila167).
165/166 originales permanecen inmutables;167 no cambia semántica financiera.
Preflight rechaza inconsistencias previas sin ajustar historia automáticamente.
Baseline limpio, fingerprints/SHA, preflight, verify y privilegios acompañan167.

Antes de un futuro upgrade persistente: autorización específica, mantenimiento,
aislación de escritores/jobs, respaldo completo incluyendo todos los tenants,
roles necesarios preparados y restore desechable probado; migrador oficial,
verify167, privilegios/RLS y readiness antes de reabrir. No usar rollback solo de
código: los guardas y contratos financieros nuevos requieren runtime compatible.
Ante fallo: aislar escritores, conservar evidencia, forward-fix revisado o
restauración coherente de DB+roles+código del mismo corte con pérdida posterior
al respaldo evaluada. Nunca rollback automático ni restauración real en esta tarea.
