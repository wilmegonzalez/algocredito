# Expediente del préstamo: reorganización visual —2026-11-07

**GO técnico local de presentación; no es GO productivo.** Solo frontend: sin cambios de cálculos, estados, permisos,
transiciones, desembolsos, backend, API, schema, versión ni Financial Core. Las rutas de `features/loans` figuran en el
inventario protegido por su contenido financiero; aquí solo cambia cómo se presenta lo que el backend ya decide.

## Qué estaba mal

Medido en el navegador con un préstamo activo con un pago y uno aprobado sin desembolsar (`e2e/loan-file`):

| Problema | Antes |
| --- | --- |
| «Registrar pago» tres veces | Cabecera, bloque de siguiente paso y acciones rápidas |
| Estado dos veces | Insignia del título y fila «Estado» del bloque de siguiente paso |
| Dos franjas de cifras | Resumen (saldo de cuotas) y otra franja con `balance`, cobrado, cuotas y un % propio: dos «saldo pendiente» distintos |
| Sin desembolsar | «Saldo pendiente RD$ 0.00», «Mora RD$ 0.00» en verde: parecía pagado |
| Traslado de sucursal | Formulario siempre abierto en la parte alta, también para quien solo consulta |
| «Ver amortización», «Contrato» | Enlazaban a `?vista=` de la misma ficha, que nadie leía: no hacían nada |
| Todo apilado | Pagos, línea de tiempo, cronograma, débitos, documentos y auditoría seguidos: 11 198 px de alto a 360 px |

## Organización nueva

1. **Cabecera**: número del préstamo, cliente, estado (una vez), favorito junto al título, fecha de desembolso o primera
   cuota planificada, sucursal administradora y enlace a la ficha del cliente (con `clients.view`). Botones de decisión
   según permiso y estado, como antes; «Registrar pago» es el principal de un préstamo vivo con saldo.
2. **Siguiente paso**: motivo, espera y siguiente paso. Su botón solo aparece si no está ya en la cabecera; si la acción
   está bloqueada, sigue explicando por qué.
3. **Franja de resumen**: saldo, próxima cuota, vencido, mora y avance (ahora con lo cobrado). Sin desembolsar enseña lo
   pactado: monto a desembolsar, total a cobrar con su interés, cuotas y frecuencia, primera cuota planificada.
4. **Acciones rápidas**: las mismas, sin «Registrar pago» repetido. «Ver amortización» y «Contrato» abren su pestaña.
5. **Pestañas** (patrón compartido `workspace-navigation` de la ficha de clientes, con teclado de lista de pestañas):

| Pestaña | Contenido | Condición |
| --- | --- | --- |
| Resumen | Requisitos para desembolsar (sin desembolsar) y condiciones pactadas | siempre |
| Pagos | Pagos del préstamo y débitos automáticos | débitos con `accounts.view` |
| Cronograma | Amortización | siempre |
| Documentos | Contratos, firmas y anexos | `loans.contracts.view` |
| Actividad | Línea de tiempo y auditoría del préstamo | auditoría con `loans.audit.view` |
| Administración | Sucursal de origen y administradora; «Transferir a otra sucursal» abre un diálogo | botón con `branches.loans.transfer` |

La pestaña viaja en `?vista=` (`pagos`, `amortizacion`, `contrato`, `actividad`, `administracion`; Resumen sin parámetro),
así un enlace abre la sección y las acciones rápidas existentes funcionan. Solo se monta la pestaña abierta.

## Decisiones

- **Pestañas y no paneles plegables**: el expediente tiene seis bloques largos e independientes; las pestañas dejan la
  identidad, el estado y las cifras siempre arriba. Se reutiliza el patrón de Clientes para no crear otro.
- **Una sola franja de cifras**: se conserva la que explica cada cifra (saldo sin mora, vencido y mora separados). La
  otra repetía conceptos con otra base de cálculo y un porcentaje calculado en el navegador.
- **Lo pactado antes de desembolsar**: son campos que el préstamo ya guarda (`principal`, `totalPayable`,
  `totalInterest`, `installmentCount`, `frequency`, `plannedFirstPaymentDate`); no se calcula dinero.
- **Traslado en diálogo**: misma validación (sucursal, motivo mínimo), misma confirmación y mismo servicio. El diálogo
  usa el foco y Escape de la directiva de diálogos accesibles; el botón que lo abre toma el foco al hacer clic, porque
  Safari no lo hace y el foco no volvía a su origen (fallo reproducido en WebKit).
- **Franja en flex**: la última fila se estira; en rejilla quedaba un hueco de fondo a 768 px. En un teléfono, dos cifras
  por fila y la principal a todo el ancho.
- **Requisitos con estado legible**: cada requisito dice «completo» o «pendiente» también a lectores de pantalla. La copia
  firmada se rotula «si la empresa la exige»: el backend la da por completa cuando no se exige.
- `app-workflow-status` gana `showStatus` (por defecto `true`): el resto de pantallas no cambia.

## Evidencia

Comparación de alto de página (Chromium; capturas en el directorio indicado por `LOAN_FILE_DIR`):

| Ancho | Activo antes | Activo después | Sin desembolsar antes | Después |
| --- | --- | --- | --- | --- |
| 360 | 11 198 | 1 687 | 5 508 | 2 181 |
| 768 | 4 257 | 1 250 | 3 837 | 1 639 |
| 1280 | 3 503 | 1 040 | 3 112 | 1 100 |
| 1440 | 3 503 | 1 025 | 3 099 | 1 051 |

A 1280 y 1440 px, las condiciones (y los requisitos, si falta desembolsar) quedan a la vista sin desplazarse.

Resultados sobre el código final: frontend verify:full 1689/1689 y build de producción; expediente (`e2e/loan-file`)
Chromium, WebKit y Firefox 6/6 en modo estricto; Préstamos (`loans-ui-local`) 40/40 en Chromium y WebKit; revisión visual
4/4; Cuentas (`accounts-ui-local`) Chromium 3/3 y WebKit 1/1. Fallos vistos y repetidos: WebKit 5/6 por el foco del
diálogo de traslado (corregido); Cuentas Chromium 2/3 una vez por un cuerpo de respuesta que Playwright no pudo leer
(«navigated away»), 3/3 al repetir sin cambios. Comandos en [TESTING](../../docs/TESTING.md#expediente-del-préstamo-reorganizado-2026-11-07).

## Cierre de calidad —2026-11-08

### Anexo elegido y no enviado

**Corrección del riesgo anunciado arriba.** Al comprobarlo, el archivo no se perdía al cambiar de pestaña: el archivo,
el título y el tipo ya vivían en la página y el botón «Adjuntar» los seguía usando. Pero nada lo decía al volver (el campo
de archivo nativo aparece vacío), y salir de la ficha o recargar lo descartaba sin avisar. Se conserva el estado (sin
cargas automáticas) y se hace visible y protegido:

- Bajo el formulario, «*archivo* · sin adjuntar todavía» (`role="status"`) y el botón **Quitar**; el selector pasa a
  decir «Cambiar archivo». Cancelar el selector del sistema ya no descarta lo elegido.
- Desde otra pestaña, «Documentos» dice «Anexo sin adjuntar» y lleva un punto de aviso.
- Salir de la ficha con un anexo pendiente usa la confirmación accesible existente (`unsavedChangesGuard`, «Tienes cambios
  sin guardar.», «Continuar editando» / «Salir sin guardar»), y recargar o cerrar la pestaña, el aviso del navegador.
  Cambiar de pestaña no pregunta: no se pierde nada.
- Subirlo, o quitarlo, deja de contar como pendiente.

La copia firmada del contrato no tiene estado pendiente: se envía al elegirla, tras su confirmación, como antes.

### ¿Se contradicen las cifras?

La ficha tenía dos saldos de fuentes distintas: `balance` del servidor (total pagadero menos lo pagado al calendario,
`loanBalanceSql`) y la suma de lo pendiente de las cuotas activas que agrega la franja. En las capturas diferían
(14,880 frente a 13,640). **Causa: la semilla E2E**, que insertaba un pago de 1,240 sin asignación ni cuota pagada; el
cobro real nunca deja ese estado.

- Prueba nueva `postgres-loan-overview-consistency.test.ts`, con cobros reales y rol runtime sin BYPASSRLS: ambas cifras
  coinciden recién desembolsado, tras una cuota completa, un cobro parcial y su anulación, abonos a capital
  `REDUCE_TERM` y `REDUCE_PAYMENT`, y una liquidación total (5/5). La prueba protegida de frecuencias ya exige
  «Σ cuotas = saldo» con mora y pagos parciales.
- La semilla aplica ahora el pago a la cuota 1 (asignación y cuota pagada); la E2E comprueba 13,640.00 y «1 / 12».
- Ninguna fórmula ni regla cambió. Desde el rediseño solo se presenta una de las dos cifras; `balance` se usa para
  decidir si se ofrece «Registrar pago».

### Resultados del cierre

Sobre el código final: frontend verify:full 1694/1694 (tipos, arquitectura y build de producción); expediente
(`e2e/loan-file`) 8/8 en Chromium, WebKit y Firefox, en modo estricto a 360/768/1280/1440 px; Préstamos 40/40 en Chromium
y WebKit; revisión visual 4/4; Cuentas Chromium 3/3 y WebKit 1/1; PostgreSQL de coherencia de saldos 5/5 con rol
runtime; backend `tsc` y arquitectura 5/5. Sin fallos en esta ejecución. Sin cambios de backend, API, RBAC, RLS, SQL,
migraciones, versión ni Financial Core.

**GO técnico local** del rediseño y su cierre de calidad. **No es GO productivo**: pendientes de dispositivo real, lector
de pantalla, Safari/Edge instalados y Windows.

## Riesgos y límites

- **Un clic más** para pagos, cronograma, documentos o auditoría. Mitigado con acciones rápidas, enlaces `?vista=` y la
  pestaña que se conserva al recargar o tras una acción.
- **Pestañas desmontadas**: el cronograma y los débitos se consultan al abrir su pestaña. El anexo pendiente no se pierde
  (ver arriba); el texto de una confirmación de salida es el genérico de la aplicación, no nombra el archivo.
- **Pruebas de navegador ajustadas a la estructura nueva, sin perder aserciones**: `access.e2e.ts` comprueba el cobro en
  la cabecera (una vez) en lugar de en las acciones rápidas; `accounts.e2e.ts` abre la pestaña Pagos antes de registrar
  el mandato; `visual-review` mide título y franja en lugar de la fila de favoritos retirada. La semilla E2E de Préstamos
  aplica su pago a la cuota 1.
- No probado: lectores de pantalla reales, Safari/Edge instalados, Windows y dispositivos físicos.
- Cuentas en Chromium tuvo un fallo intermitente de Playwright al leer un cuerpo de respuesta («navigated away»), ajeno a
  la ficha; pasó al repetir.
