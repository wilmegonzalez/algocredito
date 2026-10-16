# Renovación, gracia y cancelación de suscripciones SaaS

## Alcance y autoridad

El propietario informó el 15-10-2026 que AlgoBack mantiene `activa` durante
cinco días de gracia mientras reintenta cobrar y pasa a `expirada` si no obtiene
el pago. Es información proporcionada por el propietario, no una renovación
bancaria real ejecutada por estas pruebas. El contrato API W disponible no
acredita que cancelar voluntariamente conserve el período ya pagado.

AlgoBack controla cobros recurrentes, reintentos y transiciones. AlgoCrédito
consulta #4 (suscripción) y #8 (pagos), conserva evidencia y aplica derechos.
No añade cinco días a fechas, no programa otro cobro y no llama #7/#2/#5 para
intentar solucionar una renovación. El alta inicial sigue exigiendo pago
aprobado de la contratación vigente: `activa` sin ese pago no concede escritura.

## Comportamiento comprobado localmente

| Evidencia del proveedor | Acceso local |
| --- | --- |
| Activa, pago inicial confirmado, fecha de cobro pasada | Conserva escritura; una fecha vencida no equivale a expiración |
| Activa durante los cinco días y cobros posteriores fallidos | Conserva escritura; no duplica intentos del proveedor |
| Renovación aprobada y próxima fecha actualizada | Sincroniza la fecha oficial y los pagos; no crea un nuevo cargo local |
| Expirada o cancelada definitivamente, incluso con pagos históricos | Solo consulta tras procesar el estado confirmado |
| Cancelada pendiente, corte futuro confirmado y pago aprobado | Conserva acceso hasta el corte; con corte pasado no escribe |
| Confirmación remota demasiado antigua | No concede acceso ilimitado por una lectura histórica |

La gracia de renovación no se aplica automáticamente a una cancelación
voluntaria. La web denomina su acción **Cancelar suscripción** y advierte que
el acceso puede finalizar al confirmarse. Solo promete conservación hasta una
fecha cuando el proveedor confirma cancelación programada. El contador muestra
intentos fallidos sin un máximo ficticio de cinco: días e intentos son distintos.

## Sincronización y tolerancia existente

No existe webhook AlgoBack de renovación documentado en esta integración. Las
lecturas de Billing consultan #4 y sincronizan cambios; #8 alimenta el historial.
El guard de escritura y la consulta de suscripción refrescan derechos cuando su
confirmación deja de estar fresca. No es una notificación instantánea del proveedor.

Los valores predeterminados existentes son:

- `ALGOBACK_PLAN_CATALOG_FRESH_MS=21600000`: refresco de derechos tras seis horas.
- `ALGOBACK_ENTITLEMENT_MAX_AGE_MS=604800000`: edad máxima de siete días para
  utilizar la última confirmación cuando falla la consulta remota.

Son configurables y no se cambiaron. Esta tolerancia de indisponibilidad **no es**
la gracia comercial. Puede retrasar la retirada si AlgoBack expiró un contrato
pero el sistema todavía no recibió ese estado. Al recibir `expirada`, la lectura
confirmada retira escritura; al superar la edad máxima sin poder confirmar, falla
cerrado. No se declara sincronización inmediata ni se reduce el margen silenciosamente.
Una política más estricta de revocación durante una caída requiere acordar sus
umbrales y el impacto sobre clientes legítimos.

## Pruebas locales

Las pruebas PostgreSQL de `postgres-billing-recovery.test.ts` simulan:

- Días cero a cinco con estado activo, fecha pasada, pago inicial aprobado y
  renovación fallida; acceso, restricciones de tarjeta y ausencia de cargos locales.
- Renovación aprobada, nueva fecha oficial y nuevo pago sin duplicación al repetir
  sincronización; un tenant distinto no hereda pago ni permisos.
- Refresco automático de derechos con caché no fresca y posterior expiración.
- Cancelación definitiva frente a programada antes del corte.
- Proveedor no disponible, uso acotado de la última confirmación y cierre por edad.

El tiempo se simula con el reloj del test; no se alteran timestamps de snapshots,
no se deshabilita su inmutabilidad, ni se modifica una base persistente.
Las pruebas unitarias cubren la política y los mensajes sin confundir cinco días
con cinco intentos. Las suites Billing E2E conservan consentimiento, idempotencia,
3DS y controles de acceso.

## Validación posterior al despliegue manual

1. Publicar backend/frontend mediante el procedimiento habitual del propietario,
   con sus respaldos, comprobaciones y rollback. Conservar
   `ALGOBACK_API_W_UPDATED_CONTRACT_ENABLED=true`; comprobar la versión desplegada.
2. Sin comprar otra vez ni registrar otra tarjeta, consultar Billing, suscripción
   e historial. Verificar el pago inicial aprobado, reconciliación completada,
   derechos confirmados, tarjeta protegida y próxima fecha oficial.
3. Tras un intento de renovación que AlgoBack realice, consultar #4/#8 mediante
   las pantallas/endpoints ya existentes. En gracia: activa, fecha pasada y
   fallo informado pueden coexistir con escritura; no solicitar otro cobro.
4. Si se aprueba: verificar el nuevo registro de pago, avance de la próxima fecha
   y acceso. Si expira: verificar solo consulta y conservación del historial.
5. No cancelar una suscripción real para validar esta guía. Si se desea probar
   una cancelación o compra real, requiere autorización específica del propietario.
   Ante resultado incierto, no repetir la operación; utilizar reconciliación.

No se ejecutaron operaciones productivas, cobros, cancelaciones o cambios de926.
No hay migraciones, cambios de precios/versiones ni modificaciones al Financial Core.

## Preguntas contractuales pendientes

- ¿#5 cancelar termina inmediatamente o detiene únicamente la renovación?
- Si conserva acceso, ¿qué estado/campo oficial acredita la fecha final y en qué
  zona horaria y con qué inclusividad se aplica?
- ¿Los cinco días corresponden solo a renovación fallida, o también a cancelación?
- ¿Qué campos de #4 confirman próximo intento y fin de gracia, si existen?

No se añaden campos, endpoints ni promesas de acceso basados en esas preguntas.
