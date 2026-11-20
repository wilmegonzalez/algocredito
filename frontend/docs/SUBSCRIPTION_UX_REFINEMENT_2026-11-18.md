# Suscripción: refinamiento visual de `/suscripcion` — 2026-11-18

Solo presentación. Sin cambios de servicios, contratos HTTP, AlgoBack/3DS, polling,
idempotencia, autorizaciones, Billing Core, schema ni versión.

## Decisiones

- **Jerarquía de botones** con las clases globales existentes (`primary`, `secondary`,
  `ghost`, `danger ghost`, todas `small` en esta ruta): una sola acción primaria por
  zona; el resto secundarias o terciarias. Sin CSS de botones propio.
- **Cancelar suscripción** pasa a `danger ghost`: texto rojo sin relleno, separado de
  las acciones neutrales y protegido por la confirmación existente.
- **Barra de gestión** con título y contexto a la izquierda y acciones a la derecha;
  «Actualizar estado» con icono.
- **Plan vigente en el catálogo**: el botón deshabilitado «Plan actual» se presenta
  como estado (acento suave, check), no como botón apagado.
- **Métodos de pago (pestaña)**: encabezado con marca, título y acción secundaria;
  resumen como lista de definiciones (`dl`) en una sola superficie.
- **Modal de tarjetas**: 540 px (460 en progreso/resultado), cabecera compacta con nota
  de privacidad y candado, pie con fondo sutil y botones pequeños. En móvil es una hoja
  inferior. Las tarjetas son filas de 56 px en una lista agrupada: marca, número
  enmascarado, estado (badge existente) y **un menú contextual** con «Marcar
  predeterminada» y «Eliminar» (rojo suave). Lo no permitido aparece deshabilitado con
  su motivo; Eliminar se omite si el backend no lo autoriza, igual que antes.
- **Menú contextual compartido**: `RowActionsMenuComponent` admite `[portal]="false"`
  para permanecer dentro de un diálogo con `aria-modal` (sin salir de la trampa de foco
  ni quedar inerte). Escape cierra solo el menú. El valor por defecto conserva el portal
  en todas las demás rutas.
- **Historial**: una sola superficie con encabezado, filtros en una banda sutil
  («Limpiar» terciario, «Buscar» secundario), estados de carga/error en un bloque
  discreto y «Ver detalle» terciario.

## Archivos

- `features/subscription/pages/subscription.page.{html,scss,ts}`
- `features/subscription/components/algoback-payment-methods.component.{html,scss,ts,spec.ts}`
- `features/subscription/components/algoback-payment-history.component.{html,scss}`
- `shared/ui/row-actions-menu.component{,.spec}.ts`
- `e2e/billing/billing.e2e.ts`, `e2e/billing/billing-updated.e2e.ts`: las acciones de
  tarjeta se abren desde el menú (`cardMenuAction`); la ausencia de Eliminar se
  comprueba sobre los elementos del menú, incluidos los ocultos.

## Validación (local, build de desarrollo, sin producción)

- Unitarias: suscripción + menú contextual 218/218; frontend completo 1887/1887;
  `npm run verify` PASS (681 archivos TS); `git diff --check` PASS.
- E2E Billing, contrato actualizado (`BILLING_E2E_DEVELOPMENT=1 BILLING_E2E_UPDATED_CONTRACT=1`):
  Chromium 19 PASS / 1 SKIP; WebKit móvil 19 PASS / 1 SKIP. El SKIP es el caso CSP que
  exige `BILLING_E2E_ACS=1` (omisión condicional previa). Capturas sintéticas en
  `/tmp/algocredito-card-ux/sub-ux-updated` y `sub-ux-webkit`.
- E2E Billing legacy (sin variable de contrato): 21 PASS, 1 FAIL, 22 sin ejecutar. Los menús
  de tarjeta C/D/E, Q, R y S pasan. El fallo está en T/V, que espera «La verificación ha
  expirado»; T/U y methodFormUrl esperan cerrar el modal a mano. Son expectativas obsoletas
  frente al 3DS vigente en HEAD: vencimiento indeterminado y cierre automático tras
  aprobar con SID. **HEAD limpio falla en el mismo punto** (21 PASS / 1 FAIL / 22 sin
  ejecutar). No se modificaron esas aserciones.
- **Hallazgo corregido (bloqueo «Comprobando»):** cerrar el modal de tarjetas con la
  comprobación #21 en vuelo la descarta (las unitarias exigen ese descarte) y la página
  quedaba en «Comprobando tus métodos de pago…» hasta recargar. Ahora el componente emite
  `closed` con `availabilityPending` y la página repite la lectura canónica
  (`precheckActivePaymentMethod`) solo si sigue sin resultado. Con el contrato anterior y
  suscripción vinculada no se repite, para no abrir sesiones de tarjetas automáticas.
  La E2E «cancelación definitiva → recontratar» vuelve a cerrar el modal sin esperar.
  Unitarias +2 (componente y página, cuatro combinaciones); frontend 1889/1889; `verify`
  PASS; E2E contrato actualizado Chromium y WebKit móvil 19 PASS / 1 SKIP.

## Entrada de tarjetas — 2026-11-19

Expiración con máscara `MM/AA`, pegado, edición y validación hasta el fin del
mes indicado. El número se agrupa visualmente y el CVC sigue enmascarado.
La entrada aplica longitudes de Visa, Mastercard y American Express. Los
prefijos sin identificación local conservan el rango anterior y la validación
de AlgoBack. El envío directo mantiene número sin separadores, expiración
`MM/AA` y CVC numérico. Los errores tienen una descripción accesible por campo.

`npm run verify` y 1950/1950 unitarias. Reejecución focal 93/93. Contrato
vigente 21/21 en Chromium y 21/21 en WebKit, con ACS simulado y CSP del
arnés. PostgreSQL Billing 101/101 por ejecución. La suite legacy conserva
el fallo T/V documentado. Sin cambios en transporte, sesión o lógica 3DS.
