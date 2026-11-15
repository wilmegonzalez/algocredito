# Métodos de pago: recuperación y límite de desvinculación —2026-11-14

Estado: **GO técnico local para recuperación y presentación; NO-GO del objetivo completo**.
El criterio A (borrar durante cancelación programada) sigue sin garantías remotas suficientes.
Solo desarrollo local, simuladores y PostgreSQL desechable. Producto1.5.4/schema194 intactos.

## Causas comprobadas

1. La tarjeta permanece porque `canDeleteCard`, `paymentMethodActions.canDelete` y
   `createPaymentSession(eliminar_tarjeta)` protegen contratos vinculados no terminales.
   Cancelación programada conserva el período pagado y no equivale a `cancelada`/`expirada`.
2. Expira la **autorización temporal de AlgoBack**, con `expiresAt` de #12; no es por sí
   misma expiración de sesión AlgoCrédito ni rechazo de 3DS. El temporizador dejaba un
   estado terminal sin recuperación, con «No se completó la verificación». Además,
   `catch/finally` tardíos podían modificar otra apertura; abortar fetch no bastaba para
   rechazar una respuesta tardía. Un401 remoto se clasificaba siempre como vencimiento.

## Contratos locales: autorización condicionada

Se revisaron el contrato actualizado suministrado13-10, Billing FINAL/P3/lifecycle,
las decisiones y los servicios/tests inmediatos. La fuente vigente es
[API W actualizada](algoback-api-w-updated-contract.md#integridad-de-acceso-y-concurrencia),
que sustituye las conclusiones antiguas sobre ausencia de #12/#13/#22.
**#22 sí existe** y recibe ID real, propósito y tenant. La limitación es otra:

- El token `eliminar_tarjeta` no está restringido a un ID. Las lecturas locales no
  pueden impedir su uso directo contra otro instrumento del mismo cliente.
- `TARJETA_EN_USO` documenta última tarjeta con consumo adicional pendiente; no demuestra
  exhaustivamente obligaciones de otras suscripciones ni exclusión atómica frente a
  renovación, cobro, autorización o reintento concurrente en cancelación programada.
- El mutex local serializa emisión/comandos locales, no el DELETE directo ni el job
  remoto. El contrato no ofrece revocación remota al cerrar la ventana.

La autorización del propietario («solo con garantías remotas comprobadas») se conserva.
**No se amplió Billing Core**: no basta simular las garantías faltantes para acreditarlas.
Tampoco se afirma que AlgoBack prohíba expresamente toda eliminación en cancelación
programada. Antes de habilitarla hace falta un contrato verificable que cubra ese estado,
ausencia de obligaciones de todos los vínculos y serialización con sus cobros/renovaciones,
o una capacidad restringida equivalente junto con esas verificaciones remotas.
El bloqueo vigente continúa siendo la protección local; el criterio A no está implementado.

## Correcciones implementadas

- «La verificación ha expirado» y «Verificar nuevamente» en el mismo diálogo.
  Solicita #12 `elegir_tarjeta`, vuelve a consultar #13 y restaura acciones autorizadas.
  No repite alta,3DS,predeterminada,DELETE,#2 ni #7. Doble clic comparte el bloqueo pendiente.
- Invalida el contexto local anterior, aborta transporte, limpia campos de tarjeta y
  descarta éxitos/errores/finalizadores tardíos mediante las generaciones existentes,
  también en lectura de aptitud #21. El cliente directo verifica el contexto tras fetch/JSON.
- TTL recibido intacto: no prórroga ni almacenamiento persistente. No se promete revocar
  una capacidad remota todavía vigente. El backend conserva su ventana auditada y la
  restricción de otra contratación mientras viva un token de borrado.
- 401 de AlgoCrédito no permite renovar: se utiliza el interceptor/login existente.
  403 local no ofrece recuperación de privilegios.401 remoto todavía dentro del TTL se
  presenta como rechazo de AlgoBack, no como vencimiento; fallos de proveedor mantienen
  recuperación por lectura. Aprobación bancaria confirmada conserva recuperación separada.
- Desvinculación ya autorizada: confirmación, comprobación de contexto antes/después de
  cada await, éxito solo tras respuesta remota y lista consultada; devuelve el diálogo a
  una sesión de lectura. Timeout/resultado perdido no repite DELETE automáticamente.
- Suscripción: renovación explícita, una sola cifra de precio cuando existe monto_ciclo,
  separación de precio contratado/catálogo, ciclo y estado del último pago/intento. Consumo
  sigue plegado y planes/historial se conservan. No se deriva un anual del mensual redondeado.
  El precio especial legítimo no se cambia ni se propaga. Fixture adicional3.75, no US$1 obligatorio.

## Archivos y alcance

Frontend: `algoback-payment-methods.component.ts/html/spec.ts`, cliente directo
`algoback-payment-api.service.ts/spec.ts`, `subscription.page.ts/html/scss/spec.ts` y
`e2e/billing/billing*.e2e.ts`. Reutiliza diálogo accesible, confirmaciones,3DS, cliente
externo, servicios, auditoría, conciliación y permisos existentes.
Arnés: `deployment/tests/billing-local-e2e.test.sh` añade modo de desarrollo temporal;
`backend/test/fixtures/billing-e2e-server.ts` solo sirve esa ruta temporal validada.
Sin endpoints, migraciones, permisos, cálculos ni reglas comerciales nuevas.

## Evidencia ejecutada

| Validación | Resultado |
| --- | --- |
| RED unitario antes de corregir | 4fallos esperados/79PASS: sin recuperación, fallo tardío, respuesta reemplazada,401 mal clasificado |
| Frontend `npm run verify` | PASS app/spec, contratos y arquitectura |
| Frontend completo ChromeHeadless | **1851/1851 PASS** |
| Backend focal (9archivos Billing/contratos/red/CLI) | **122PASS/0FAIL/0SKIP** |
| PostgreSQL17 desechable, rol NOSUPERUSER/NOBYPASSRLS, matrices Billing/recovery/updated/terminal | **101PASS/0FAIL/0SKIP** por ejecución del arnés; no se suman repeticiones |
| Chromium, contrato actualizado | **9/9 PASS**, incluye recuperación con teclado y auth principal expirada sin emitir token |
| Firefox, contrato actualizado | **9/9 PASS**, misma implementación; geometría adicional solo Chromium |
| WebKit móvil, flujos legacy completos | **44/44 PASS**, alta,última tarjeta/varias,errores,timeout,3DS,cancelar/reactivar,auth |
| Comparación de764 archivos de backend Billing/database/versiones con snapshot inicial | **Sin cambios** |

Se conservan aserciones de integridad, ausencia de cargos/altas repetidas y tarjetas reales
confirmadas. Se actualizan expectativas de presentación: error de consulta exige recuperar
por lectura, no habilitar alta; borrado exitoso añade sesión de lectura; desaparece mensaje
terminal genérico al expirar. El arnés se adaptó a `frontend/browser` de Angular22; el helper
actualizado espera navegación real como el helper legacy (evita actuar sobre DOM anterior).
Las ejecuciones intermedias fallidas no cuentan como PASS; logs completos en
`/tmp/algocredito-billing-review/` (RED,frontend-final,backend,e2e-updated-geometry,
e2e-updated-firefox-final,e2e-legacy-webkit-final). Capturas sintéticas opcionales en
`/tmp/algocredito-card-ux/billing-recovery-2026-11-14/`; no constituyen certificación estética integral.

## Omisiones y riesgos reales

No se contactó AlgoBack real, no se consultaron tarjetas ni contrato real US$1, no hubo cargos.
No se ejecutó certificación de cobro remoto/renovación vs DELETE: falta la garantía descrita.
No hay webhooks AlgoBack en el contrato vigente: se preservan lecturas/jobs; no se inventaron.
No se repitieron P0/Financial E2E de préstamos/cuentas ni suites Admin: no se modificaron.
No hubo build productivo (`verify:full` no se invoca por contenerlo), empaquetado ni cambios
persistentes. El arnés se ejecutó exclusivamente con `BILLING_E2E_DEVELOPMENT=1`.

GO local para el criterio B y los cambios de presentación probados. **NO-GO del conjunto**
hasta acreditar el criterio A; las pruebas simuladas no sustituyen garantías del proveedor.
Sin commit,push,tag,deploy ni modificación de migraciones/baselines/versiones.


Seguimiento focal15-11 (sin repetir recuperación):
[garantías por operación, pruebas nuevas y ampliación mínima pendiente de autorización](payment-method-detachment-contract-2026-11-15.md).
La desvinculación programada continúa NO-GO; no se implementó retirando las protecciones.
