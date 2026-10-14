# Volver a contratar tras un contrato histórico impagado y expirado

## Causa y alcance

El bloqueo observado no era la fecha histórica. El backend exigía confirmación
final de CANCELADA para cerrar una petición antigua de cancelación con respuesta
ilegible, incluso cuando el contrato actualizado permite volver a contratar
después de EXPIRADA. La cuenta no tenía un pago inicial confirmado y la operación
local conservaba HTTP200 con ALGOBACK_RESPONSE_INVALID.

La corrección distingue la ejecución desconocida de aquella cancelación de la
terminación actual del contrato impagado. No afirma que EXPIRADA pruebe CANCELADA.
Se conserva el resultado original incierto y se registra por qué ya no impide una
nueva compra. No se corrigen fechas a mano, no se conceden derechos y no se cobra
durante la comprobación.

## Condiciones verificadas por el backend

La vía automática solo se aplica con el contrato actualizado habilitado:

- #4 autenticado identifica explícitamente el mismo tenant y suscripción, devuelve
  EXPIRADA y alta_pagada:false. Ausencia del booleano no equivale a false.
- La intención de la petición antigua está acreditada como cancelar mediante su
  auditoría o fingerprint canónico. No se adivina una intención desconocida.
- Esa operación tiene exactamente un intento, estado RECONCILIATION_REQUIRED,
  HTTP200 y ALGOBACK_RESPONSE_INVALID. Tiene inicio/fin válidos, y terminó antes
  de comenzar la lectura actual, usando el reloj PostgreSQL. Una operación en
  vuelo, reintentable, sin terminar, con HTTP502 o con varios intentos no califica.
- No existen otros comandos/altas/cobros pendientes ni cambios de plan, ni pagos
  aprobados locales o mirrors de pagos que contradigan un historial impagado.
- #8 oficial responde correctamente con historial completo vacío: data vacío y
  paginacion.total=0. Una consulta fallida o página parcial no acreditan esto.
- Una segunda lectura #4 después de #8 confirma el mismo tenant, contrato,
  plan/ciclo, estado EXPIRADA y alta_pagada:false, sin pagos recientes informados.
- El mutex de comandos y la comprobación de generación/vínculo impiden aplicar
  una observación vieja a una contratación nueva o resolver otra operación.

No se interpreta el historial vacío como garantía general de ausencia de toda
obligación imaginable. Se habilita el flujo documentado #2 para un contrato
terminado e impagado; AlgoBack conserva las validaciones financieras de esa
operación. No se eliminan tarjetas ni se ejecuta otra operación para compensar.
Los casos que no cumplen estas condiciones mantienen la reconciliación y la vía
administrativa auditada existente.

## Auditoría y estados

Se conserva algoback_operations.status=RECONCILIATION_REQUIRED y su fecha,
respuesta, fingerprint e intentos. Se añade ALGOBACK_STATE_RECONCILED con:

```json
{
  "resolutionSource": "TERMINAL_UNPAID_CONTRACT",
  "requestedAction": "cancelar",
  "state": "expirada",
  "cancellationExecutionConfirmed": false,
  "currentSignupPaid": false,
  "paymentLedgerTotal": 0
}
```

Incluye operación, generación, IDs y correlación de la comprobación. No añade
confirmedState:cancelada ni un recibo histórico inventado. READY describe aquí
que ya no bloquea ese contrato terminado: no significa servicio activo o pagado.
La cuenta sigue con canWrite=false hasta confirmar el pago del alta nueva.

## Operación por el propietario después del despliegue manual

1. Mantener ALGOBACK_API_W_UPDATED_CONTRACT_ENABLED=true una vez confirmado el
   contrato remoto. Incorporar estos cambios mediante el proceso normal de
   commit, paquete y despliegue del propietario; Codex no ejecuta esos pasos.
2. Abrir Suscripción y pulsar Actualizar estado. La carga también puede realizar
   la comprobación por el lector canónico; no hace cobros ni repite cancelar.
3. Si se acredita la vía anterior, comprobar Billing:
   state=expirada, stateConfirmationPending=false, pendingOperation=null,
   reconciliation.status=COMPLETED, canContract=true y canChargeNow=false.
   La fecha histórica y Sin pago confirmado pueden seguir visibles: son correctos.
4. Con tarjeta apta, seleccionar el plan/ciclo, revisar el precio vigente del
   catálogo y confirmar explícitamente la contratación. No se exige registrar
   otra vez una tarjeta apta. La referencia histórica de tarifa no fija el precio
   de la contratación nueva.
5. Solo la confirmación inicia #2 con cobrar_ahora:true y su clave idempotente.
   No envía monto ni fecha_primer_cobro. No se usa #5 activar ni un #7 de fallback.
6. Confirmar pago del alta vigente, acceso y renovación devuelta por AlgoBack.
   #2 puede reutilizar el ID externo. No se copian pagos de otra vida contractual.
   No repetir una compra incierta con otra clave.

Si permanece BLOCKED, no editar la fecha ni el estado en SQL. Revisar las
condiciones anteriores en las respuestas oficiales y el registro original.
En particular, el despliegue del frontend o un precio/una tarjeta visibles no
acreditan alta_pagada:false, identidad remota ni finalización de otra operación.
La [recuperación administrativa](billing-cancellation-recovery-operator.md)
continúa disponible para situaciones ambiguas, pagadas o con evidencia adicional.

## Pruebas y clasificación

RED contra el código de HEAD exportado a un directorio temporal independiente,
con las pruebas nuevas y PostgreSQL desechable: las compras elegible/concurrente
seguían bloqueadas. La copia temporal se retiró sin tocar el checkout.
GREEN prueba la comprobación, conservación de historia/fecha, RLS, concurrencia,
rechazos negativos y compra posterior pagada con el mismo ID. No se relajan las
pruebas históricas que exigen confirmación de cancelación en otros escenarios.

La prueba nueva de navegador reproduce contrato expirado, pago ausente, tarjeta
vigente y operación antigua incierta: selección habilitada, resumen sin cobro,
confirmación, una sola alta atómica, renovación oficial y persistencia al recargar.
Se usa proveedor simulado y PostgreSQL real desechable, nunca un banco real.

Implementación y simuladores: resultados finales en PROJECT_STATE y TESTING.
Recuperación real926 y compra real: PENDING PRODUCTION VALIDATION, por el
propietario y con su autorización expresa. No se ejecutaron desde local.

| Validación final | Resultado ejecutado |
| --- | --- |
| Matriz terminal específica | 25 PASS,0 FAIL/SKIP |
| PostgreSQL completo | 1047 PASS,0 FAIL/SKIP |
| Backend completo | 1010 PASS,0 FAIL;197 omisiones condicionales |
| Frontend completo | 1319 PASS,0 FAIL |
| Tipos, arquitectura y builds | PASS |
| Chromium/WebKit móvil: recuperación terminal | 1 PASS por motor |
| Chromium/WebKit móvil: contrato actualizado | 6 PASS por motor |
| Chromium/WebKit móvil: regresión legacy/3DS | 44 PASS por motor |
| Runtime PostgreSQL no propietario | 95 PASS sin FAIL/SKIP por harness final |
| Integridad de migraciones y git diff --check | PASS |
| Recuperación/cobro reales | NO EJECUTADOS |

Evidencia temporal: /tmp/billing-terminal-recovery-baseline-red.log y
/tmp/billing-terminal-approval-red.log (RED),
/tmp/billing-terminal-recovery-green-final.log,
/tmp/billing-terminal-postgres-complete-final.log,
/tmp/billing-terminal-backend-final.log, /tmp/billing-terminal-build-final.log,
/tmp/billing-terminal-architecture-final.log, /tmp/billing-terminal-frontend.log,
/tmp/billing-terminal-browser-{chromium,webkit}-validated.log,
/tmp/billing-terminal-updated-{chromium,webkit}-validated.log y
/tmp/billing-terminal-legacy-{chromium,webkit}.log.
No sumar las matrices PostgreSQL repetidas como si fueran pruebas distintas.
Una intermitencia de cierre de modal WebKit pasó en repetición completa sin
modificar la prueba/3DS; se conserva el fallo anterior. La primera fixture de
navegador necesitó preparar el snapshot histórico mediante el lector canónico
para autenticar la cuenta expirada; no se saltó la autorización.

Estado de la corrección: IMPLEMENTED LOCALLY / VALIDATED WITH SIMULATORS.
La operación histórica sigue preservada; solo se cierra su bloqueo técnico
cuando se acredita esta vía. Las operaciones ambiguas permanecen protegidas.

Archivos: algoback-provisioning.service.ts (comprobación y auditoría),
postgres-billing-terminal-recovery.test.ts (nueva matriz), billing-e2e-server.ts
(fixture aislada), billing-terminal-recovery.e2e.ts y playwright.billing.config.ts
(navegador), billing-local-e2e.test.sh (incluye matriz nueva), subscription.page.spec.ts
(fecha histórica no bloquea una selección autorizada) y documentación canónica.
No hay migraciones, precios, versiones, permisos ni cambios del Financial Core.
